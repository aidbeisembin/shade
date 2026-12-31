//! Черновик живого текста (docs/isolation.md, раздел 26). TinyASR слушает тот же звук 16 кГц, что и
//! детектор речи, и показывает слова сразу; основная модель позже заменяет их точным текстом.
//!
//! Правила, на которых всё держится:
//! - Черновик уходит только событием `transcript-draft`. `transcript-update` он не шлёт, поэтому не
//!   попадает в базу, папку записи, итоги, название, поиск, счётчики и восстановление после сбоя.
//! - Слово видно, пока его участок речи ждёт основную модель (кусок открыт или стоит в очереди).
//!   Значит, каждое слово черновика будет заменено или убрано, а услышанное вне речи не покажется.
//! - Черновик живёт в своём потоке и только читает. Не загрузился, упал, не успевает, Mac греется:
//!   он выключается до конца записи, запись и основная модель об этом не знают.

use log::{info, warn};
use serde::Serialize;
use std::collections::VecDeque;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const RATE: f64 = 16_000.0;
/// Сколько звука может ждать черновик, пока модель грузится. Больше: память дороже черновика.
const MAX_WAITING_S: f64 = 60.0;
/// Отставание от речи, которое ещё не считается: после загрузки модель догоняет начало записи.
const BEHIND_S: f64 = 2.0;
/// Кусков в очереди основной модели: столько означает, что она не успевает.
const MAIN_QUEUE: usize = 3;
/// Слово может начаться чуть раньше, чем детектор услышал речь.
const EDGE_S: f64 = 0.15;
/// Слова без речи вокруг держим столько: детектор подтверждает начало речи с опозданием.
const KEEP_S: f64 = 3.0;

/// Когда черновик выключается. Тесты берут сроки короче.
struct Limits<H> {
    /// Отставание дольше этого выключает черновик.
    behind_for: Duration,
    /// Как часто спрашивать у системы, не перегрелся ли Mac.
    heat_every: Duration,
    hot: H,
}

const LIMITS: Limits<fn() -> bool> =
    Limits { behind_for: Duration::from_secs(6), heat_every: Duration::from_secs(5), hot: overheated };

/// Слово черновика, время в секундах от начала записи.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DraftWord {
    pub text: String,
    pub start: f64,
    pub end: f64,
    /// Пишется слитно с прежним словом.
    pub join: bool,
    /// Начало куска речи, в котором слово: с ним же придёт точный текст (`audio_start_time`).
    pub piece: f64,
}

/// Событие `transcript-draft`: весь видимый черновик, прежний им заменяется. Пусто: убрать.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DraftUpdate {
    pub words: Vec<DraftWord>,
    /// До этого места основная модель закончила: слова раньше убраны ею, а не передуманы черновиком.
    pub until: f64,
}

enum Msg {
    /// Звук и начало речи, ещё не отданной основной модели (секунды).
    Audio(Vec<f32>, Option<f64>),
    /// Кусок ушёл основной модели.
    Sent(f64, f64),
    /// Основная модель закончила кусок, с текстом или без.
    Done(f64),
    /// На каком языке был последний точный текст.
    Speaks(&'static str),
}

/// Что получает модель черновика.
enum Feed<'a> {
    Audio(&'a [f32]),
    /// Дальше речь на другом языке: сказанное до этого дописать.
    Switch(&'static str),
}

#[derive(Default)]
struct Shared {
    off: AtomicBool,
    waiting: AtomicUsize,
}

/// Ручка черновика: одна у конвейера звука, одна у работника распознавания.
#[derive(Clone)]
pub struct Draft {
    tx: Sender<Msg>,
    shared: Arc<Shared>,
}

static CURRENT: Mutex<Option<Draft>> = Mutex::new(None);

/// Черновик начинающейся или идущей записи.
pub fn current() -> Option<Draft> {
    CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Конец записи (или она не началась): поток закончит, когда отпустят остальные ручки.
pub fn release() {
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

impl Draft {
    pub fn audio(&self, samples: Vec<f32>, open_from: Option<f64>) {
        if self.shared.off.load(Ordering::Relaxed) {
            return;
        }
        let waiting = self.shared.waiting.fetch_add(samples.len(), Ordering::Relaxed) + samples.len();
        if waiting as f64 > MAX_WAITING_S * RATE {
            self.shared.off.store(true, Ordering::Relaxed);
        }
        let _ = self.tx.send(Msg::Audio(samples, open_from));
    }

    pub fn sent(&self, start: f64, end: f64) {
        let _ = self.tx.send(Msg::Sent(start, end));
    }

    /// Точный текст куска: по нему черновик узнаёт, что заговорили на другом языке.
    pub fn exact(&self, text: &str) {
        if let Some(lang) = language_of(text) {
            let _ = self.tx.send(Msg::Speaks(lang));
        }
    }

    pub fn done(&self, start: f64) {
        let _ = self.tx.send(Msg::Done(start));
    }
}

/// Язык черновика: модель распознаёт ровно один. `None`: черновика нет (язык встреч не русский и
/// не английский). GigaAM понимает только русский, что бы ни стояло в настройке языка.
pub fn draft_language(gigaam: bool, preference: Option<&str>) -> Option<&'static str> {
    match preference {
        _ if gigaam => Some("ru"),
        Some("ru") | Some("ru-en") => Some("ru"),
        Some("en") => Some("en"),
        _ => None,
    }
}

/// Может ли язык черновика меняться по ходу записи: встреча на двух языках или GigaAM, на которой
/// английские куски пишет TinyASR.
pub fn language_follows(gigaam: bool, preference: Option<&str>) -> bool {
    gigaam || preference == Some("ru-en")
}

/// Язык точного текста. `None`: коротко или вперемешку, черновик остаётся на прежнем языке.
fn language_of(text: &str) -> Option<&'static str> {
    let words: Vec<bool> = text
        .split_whitespace()
        .filter_map(|w| w.chars().find(|c| c.is_alphabetic()))
        .map(|c| c.is_ascii())
        .collect();
    let latin = words.iter().filter(|w| **w).count();
    match (words.len(), latin * 5) {
        (0..=2, _) => None,
        (n, latin) if latin >= n * 4 => Some("en"),
        (n, latin) if latin <= n => Some("ru"),
        _ => None,
    }
}

/// Поднимает черновик записи. Модели нет: тихо ничего, запись идёт как раньше.
pub fn start(model_dir: PathBuf, lang: &'static str, follows: bool, emit: impl Fn(DraftUpdate) + Send + 'static) {
    let load = move || {
        let started = Instant::now();
        let models = crate::tinyasr_engine::shared_models(&model_dir)?;
        info!("Draft: model loaded in {} ms, language {}", started.elapsed().as_millis(), lang);
        Ok(models)
    };
    let draft = spawn(load, move |models, body| {
        // Жадный разбор и экономный режим: черновик всё равно заменит основная модель
        // «Частые слова» сюда не передаём: жадный разбор их не учитывает (замер в docs/case/metrics.md)
        let open = |lang| {
            let options = tinyasr::Options { beam: 1, low_cpu: true, ..Default::default() };
            tinyasr::Session::new(models, lang, options)
        };
        let (mut session, mut from, mut fed) = (open(lang)?, 0.0, 0usize);
        body(&mut |feed| match feed {
            Feed::Audio(samples) => {
                fed += samples.len();
                session.push(samples).into_iter().map(|e| later(e, from)).collect()
            }
            Feed::Switch(lang) => {
                let rest = session.finish().into_iter().map(|e| later(e, from)).collect();
                match open(lang) {
                    Ok(next) => (session, from) = (next, fed as f32 / RATE as f32),
                    Err(e) => warn!("Draft: stays in the old language, {}", e),
                }
                rest
            }
        });
        Ok(())
    }, lang, follows, LIMITS, emit);
    *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(draft);
}

/// Время слов нового прохода считается от его начала, а нужно от начала записи.
fn later(event: tinyasr::Event, from: f32) -> tinyasr::Event {
    use tinyasr::Event::*;
    let shift = |mut words: Vec<tinyasr::Word>| {
        words.iter_mut().for_each(|w| (w.start, w.end) = (w.start + from, w.end + from));
        words
    };
    match event {
        Commit(words) => Commit(shift(words)),
        Partial { open, tail } => Partial { open: shift(open), tail: shift(tail) },
        other => other,
    }
}

/// Черновик записи, если для неё он возможен: язык подходит и модель скачана.
pub async fn start_for_recording<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use super::transcription::engine::{live_engine_kind, EngineKind};
    release();
    let preference = crate::get_language_preference_internal();
    let russian = match live_engine_kind() {
        Some(EngineKind::Gigaam) => true,
        Some(EngineKind::Tinyasr) => preference.as_deref() == Some("ru"),
        _ => false,
    };
    let Some(lang) = draft_language(russian, preference.as_deref()) else {
        info!("Draft: off, meeting language {:?}", preference);
        return;
    };
    let Some(dir) = crate::tinyasr_engine::downloaded_dir().await else {
        info!("Draft: off, model is not downloaded");
        return;
    };
    let app = app.clone();
    let follows = language_follows(russian, preference.as_deref());
    start(dir, lang, follows, move |update| {
        let _ = tauri::Emitter::emit(&app, "transcript-draft", &update);
    });
}

type Push<'a> = &'a mut dyn FnMut(Feed) -> Vec<tinyasr::Event>;

/// Поток черновика. `load` и `with_session` подменяются в тестах.
fn spawn<M: 'static>(
    load: impl FnOnce() -> Result<M, String> + Send + 'static,
    with_session: impl FnOnce(&M, &mut dyn FnMut(Push)) -> Result<(), String> + Send + 'static,
    lang: &'static str,
    follows: bool,
    limits: Limits<impl Fn() -> bool + Send + 'static>,
    emit: impl Fn(DraftUpdate) + Send + 'static,
) -> Draft {
    let (tx, rx) = channel();
    let shared = Arc::new(Shared::default());
    let draft = Draft { tx, shared: shared.clone() };
    let thread = std::thread::Builder::new().name("shade-draft".into()).spawn(move || {
        let run = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
            let models = load()?;
            let mut end = Ok(());
            with_session(&models, &mut |push| end = listen(&rx, &shared, push, (lang, follows), &limits, &emit))?;
            end
        }));
        shared.off.store(true, Ordering::Relaxed);
        match run {
            Ok(Ok(())) => info!("Draft: finished with the recording"),
            Ok(Err(reason)) => warn!("Draft: off until the end of the recording, {}", reason),
            Err(_) => warn!("Draft: off until the end of the recording, the model crashed"),
        }
        emit(DraftUpdate { words: Vec::new(), until: 0.0 });
    });
    if let Err(e) = thread {
        warn!("Draft: off, no thread: {}", e);
    }
    draft
}

fn listen(
    rx: &Receiver<Msg>,
    shared: &Shared,
    push: Push,
    (mut lang, follows): (&'static str, bool),
    limits: &Limits<impl Fn() -> bool>,
    emit: &impl Fn(DraftUpdate),
) -> Result<(), String> {
    let mut view = View::default();
    let mut shown = Vec::new();
    let mut behind_since: Option<Instant> = None;
    let mut heat_checked = Instant::now();
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Audio(samples, open_from) => {
                view.now += samples.len() as f64 / RATE;
                view.open_from = open_from;
                for event in push(Feed::Audio(&samples)) {
                    view.apply(event);
                }
                shared.waiting.fetch_sub(samples.len(), Ordering::Relaxed);
            }
            Msg::Sent(start, end) => view.queued.push_back((start, end)),
            Msg::Done(start) => view.done(start),
            Msg::Speaks(next) if follows && next != lang => {
                info!("Draft: language {} -> {}", lang, next);
                lang = next;
                for event in push(Feed::Switch(next)) {
                    view.apply(event);
                }
                // Недописанное прежним проходом новый уже не поправит
                let rest = std::mem::take(&mut view.partial);
                view.committed.extend(rest);
            }
            Msg::Speaks(_) => {}
        }
        view.forget();
        let words = view.words();
        if words != shown {
            shown = words.clone();
            emit(DraftUpdate { words, until: view.done_until });
        }

        if shared.off.load(Ordering::Relaxed) {
            return Err("too much audio is waiting".into());
        }
        let waiting = shared.waiting.load(Ordering::Relaxed) as f64 / RATE;
        let behind = waiting > BEHIND_S || view.queued.len() >= MAIN_QUEUE;
        if !behind {
            behind_since = None;
        } else if behind_since.get_or_insert_with(Instant::now).elapsed() > limits.behind_for {
            return Err(format!("this Mac is too slow: draft is {:.1} s behind, main model has {} pieces waiting", waiting, view.queued.len()));
        }
        if heat_checked.elapsed() > limits.heat_every {
            heat_checked = Instant::now();
            if (limits.hot)() {
                return Err("this Mac is too hot".into());
            }
        }
    }
    Ok(())
}

/// Что из услышанного показывать.
#[derive(Default)]
struct View {
    committed: Vec<DraftWord>,
    partial: Vec<DraftWord>,
    /// Куски у основной модели, по порядку.
    queued: VecDeque<(f64, f64)>,
    open_from: Option<f64>,
    /// До этого места точный текст уже есть.
    done_until: f64,
    now: f64,
}

impl View {
    fn apply(&mut self, event: tinyasr::Event) {
        let words = |ws: Vec<tinyasr::Word>| {
            ws.into_iter().map(|w| DraftWord { text: w.text, start: w.start as f64, end: w.end as f64, join: w.join, piece: 0.0 })
        };
        match event {
            tinyasr::Event::Commit(ws) => {
                self.committed.extend(words(ws));
                self.partial.clear();
            }
            tinyasr::Event::Partial { open, tail } => self.partial = words(open).chain(words(tail)).collect(),
            tinyasr::Event::Replace(_) | tinyasr::Event::Eou { .. } => {}
        }
    }

    fn done(&mut self, start: f64) {
        // Куски идут по одному и по порядку, поэтому всё раньше этого тоже закончено
        while let Some(&(s, end)) = self.queued.front() {
            if s > start + 1e-6 {
                break;
            }
            self.queued.pop_front();
            self.done_until = self.done_until.max(end);
        }
    }

    /// Кусок, который ждёт основную модель и в который попадает слово. `None`: слово не показывать.
    fn piece_of(&self, w: &DraftWord) -> Option<f64> {
        let mid = (w.start + w.end) / 2.0;
        if mid < self.done_until {
            return None;
        }
        let queued = self.queued.iter().find(|&&(start, end)| mid >= start - EDGE_S && mid < end).map(|q| q.0);
        queued.or(self.open_from.filter(|from| mid >= from - EDGE_S))
    }

    fn words(&self) -> Vec<DraftWord> {
        let all = self.committed.iter().chain(&self.partial);
        all.filter(|w| !is_obscene(&w.text))
            .filter_map(|w| self.piece_of(w).map(|piece| DraftWord { piece, ..w.clone() }))
            .collect()
    }

    /// Память не растёт с длиной записи: слова, которые уже не покажутся, уходят.
    fn forget(&mut self) {
        let mut keep_from = self.now - KEEP_S;
        for from in self.queued.front().map(|q| q.0).into_iter().chain(self.open_from) {
            keep_from = keep_from.min(from - EDGE_S);
        }
        self.committed.retain(|w| w.end >= keep_from);
    }
}

/// Ругательство в черновике придерживается: по первым звукам модель слышит его там, где его нет
/// («как наше ухо»), а экран на созвоне видят другие. Сказано на самом деле: оно придёт с точным
/// текстом через несколько секунд. Лишнее срабатывание стоит столько же, поэтому список грубый.
fn is_obscene(word: &str) -> bool {
    let word: String = word.to_lowercase().replace('ё', "е").chars().filter(|c| c.is_alphabetic()).collect();
    if word.contains("пизд") || word.contains("fuck") || word.contains("cunt") {
        return true;
    }
    const PREFIXES: &[&str] = &["", "на", "по", "о", "ни", "до", "за", "у", "вы", "от", "отъ", "въ", "съ", "разъ", "про", "долбо"];
    const ROOTS: &[&str] = &["хуй", "хуе", "хуя", "хую", "хуи", "ебан", "ебат", "ебал", "ебл", "ебн", "ебу", "еби", "ебе", "бляд", "блят"];
    word == "бля"
        || (!word.starts_with("ебитд")
            && PREFIXES.iter().any(|p| word.strip_prefix(p).is_some_and(|rest| ROOTS.iter().any(|r| rest.starts_with(r)))))
}

/// Система просит снизить нагрузку: «серьёзный» или «критический» нагрев.
#[cfg(target_os = "macos")]
fn overheated() -> bool {
    // 0 норма, 1 тепло, 2 серьёзно, 3 критично
    use cidre::ns::{ProcessInfo, ProcessInfoThermalState as State}; // уже в зависимостях
    matches!(ProcessInfo::current().thermal_state(), State::Serious | State::Critical)
}

#[cfg(not(target_os = "macos"))]
fn overheated() -> bool {
    false
}

#[cfg(test)]
#[path = "draft_tests.rs"]
mod tests;
