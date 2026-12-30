//! Определитель «ru или en» для кусков, которые распознаёт GigaAM (Shade). GigaAM понимает только
//! русский: английскую речь она пишет кириллицей или теряет. Маленькая модель Whisper (только
//! кодировщик и вероятности языков, текст она не пишет) говорит, на каком из двух языков кусок,
//! чтобы после записи Shade могла предложить Whisper Turbo в режиме ru-en (описание PR).
//!
//! Цена и точность замерены на открытых записях FLEURS (`lang_guard_tests.rs`, описание PR).
//! Отказ: нет модели, не загрузилась, ошибка на куске: `None`, кусок считается неизвестным,
//! запись и текст GigaAM идут как раньше.

use super::ru_en::{detect_ctx, ru_en_probs, shrink_encoder, SAMPLE_RATE};
use std::path::Path;
use whisper_rs::{WhisperContext, WhisperContextParameters, WhisperState};

/// Модель определителя: имя в каталоге моделей Whisper (`ggml-<имя>.bin`, 75 МБ). Выбрана замером
/// (описание PR): у tiny точность не ниже, чем у base (99,5 % против 99,2 %), она дешевле и вдвое меньше.
pub const GUARD_MODEL: &str = "tiny";

/// Кусок короче этого не определяется: в нём одно-два слова, по ним язык не судят (пара
/// английских терминов в русской речи не должна считаться английским).
pub const MIN_GUARD_MS: usize = 1500;

/// Уверенность в английском, с которой кусок считается английским (доля `en` в сумме ru и en).
/// Подобрана замером: ниже неё русские куски с терминами, выше английские (описание PR).
pub const EN_CONFIDENT: f32 = 0.8;

pub struct LangGuard {
    state: WhisperState,
    ctx: usize,
}

/// Ответ определителя по куску.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GuardVerdict {
    Ru,
    En,
    /// Короткий кусок или сомнение: не считается ни туда, ни туда.
    Unsure,
}

impl LangGuard {
    pub fn load(path: &Path, use_gpu: bool) -> Result<Self, String> {
        let mut params = WhisperContextParameters::default();
        params.use_gpu = use_gpu;
        let ctx = WhisperContext::new_with_params(&path.to_string_lossy(), params).map_err(|e| format!("{e:?}"))?;
        let state = ctx.create_state().map_err(|e| format!("{e:?}"))?;
        Ok(Self { state, ctx: 0 })
    }

    /// Вероятности ru и en. `None`: кусок короче `MIN_GUARD_MS` или ошибка (в журнал).
    pub fn probs(&mut self, audio: &[f32]) -> Option<(f32, f32)> {
        if audio.len() < SAMPLE_RATE * MIN_GUARD_MS / 1000 {
            return None;
        }
        // Окно кодировщика под длину куска, ступенями по 128: сжатие стоит прохода, без ступеней
        // оно шло бы на каждый кусок
        let want = detect_ctx(&[0..audio.len()]).div_ceil(128) * 128;
        let want = want.min(1500);
        if want != self.ctx {
            self.ctx = if shrink_encoder(&mut self.state, want) { want } else { 1500 };
        }
        ru_en_probs(&mut self.state, audio)
    }

    pub fn verdict(&mut self, audio: &[f32]) -> GuardVerdict {
        match self.probs(audio) {
            Some((ru, en)) => verdict_of(ru, en),
            None => GuardVerdict::Unsure,
        }
    }
}

/// Ответ по вероятностям. Чистая функция: проверяется без модели.
pub fn verdict_of(ru: f32, en: f32) -> GuardVerdict {
    let sum = ru + en;
    if !(sum > 0.0) || !sum.is_finite() {
        return GuardVerdict::Unsure;
    }
    let share = en / sum;
    if share >= EN_CONFIDENT {
        GuardVerdict::En
    } else if share <= 1.0 - EN_CONFIDENT {
        GuardVerdict::Ru
    } else {
        GuardVerdict::Unsure
    }
}

// ─── Счёт английского за запись на GigaAM ───

/** Порог встречи: столько секунд уверенного английского... */
pub const EN_MIN_SECONDS: f32 = 20.0;
/** ...в стольких кусках... */
pub const EN_MIN_CHUNKS: u32 = 3;
/** ...и такая доля английского в речи, где язык определился. Почему такие: описание PR. */
pub const EN_MIN_SHARE: f32 = 0.03;

/** Что определитель услышал за запись. Отдаётся интерфейсу командой `lang_guard_english_heard`. */
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct EnglishTally {
    pub en_seconds: f32,
    pub ru_seconds: f32,
    pub unsure_seconds: f32,
    pub en_chunks: u32,
    pub judged_chunks: u32,
    /// Из `en_seconds` уже записано английскими словами (tinyasr_engine/english.rs): заново не нужно.
    pub written_seconds: f32,
    /// Определитель работал: модель была и загрузилась. Нет: английский не проверялся.
    pub guard_ready: bool,
    /// Порог пройден: английский услышан.
    pub heard: bool,
}

impl EnglishTally {
    pub fn add(&mut self, verdict: GuardVerdict, seconds: f32) {
        self.judged_chunks += 1;
        match verdict {
            GuardVerdict::En => {
                self.en_seconds += seconds;
                self.en_chunks += 1;
            }
            GuardVerdict::Ru => self.ru_seconds += seconds,
            GuardVerdict::Unsure => self.unsure_seconds += seconds,
        }
        self.heard = english_heard(self);
    }
}

/** Порог по всей встрече. Чистая функция: проверяется без модели. */
pub fn english_heard(t: &EnglishTally) -> bool {
    let decided = t.en_seconds + t.ru_seconds;
    t.en_seconds >= EN_MIN_SECONDS && t.en_chunks >= EN_MIN_CHUNKS && decided > 0.0 && t.en_seconds / decided >= EN_MIN_SHARE
}

static TALLY: std::sync::Mutex<Option<EnglishTally>> = std::sync::Mutex::new(None);
static GUARD: std::sync::Mutex<Option<LangGuard>> = std::sync::Mutex::new(None);
/** Модель не загрузилась: до перезапуска приложения не пробуем снова (журнал не засоряется). */
static GUARD_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/** Новая запись: счёт с нуля. */
pub fn reset_tally() {
    if let Ok(mut t) = TALLY.lock() {
        *t = Some(EnglishTally::default());
    }
}

/** Счёт последней записи. Записи на GigaAM не было: пустой, `guard_ready` false. */
pub fn tally() -> EnglishTally {
    TALLY.lock().ok().and_then(|t| t.clone()).unwrap_or_default()
}

/**
 * Файл модели скачан целиком: не меньше 90 % размера из каталога, то же правило, что у загрузчика
 * ядра (whisper_engine.rs). Загрузчик пишет прямо в итоговый файл: оборванная или зависшая загрузка
 * оставляет его недокачанным (живая проверка PR #77: 18 МБ из 75), и такой файл нельзя считать моделью.
 */
pub fn guard_file_complete(len: u64) -> bool {
    let min = crate::config::WHISPER_MODEL_CATALOG
        .iter()
        .find(|m| m.0 == GUARD_MODEL)
        .map(|m| ((m.2 as f64 * 0.9) as u64) * 1024 * 1024)
        .unwrap_or(1);
    len >= min
}

/** Недокачанную модель пишем в журнал один раз за запуск. */
static INCOMPLETE_LOGGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/**
 * Путь к модели определителя, если она скачана целиком. Недокачанная: `None`, как будто модели нет,
 * и определитель не отключается до перезапуска: докачается - заработает со следующего куска.
 */
fn guard_path() -> Option<std::path::PathBuf> {
    let path = super::commands::models_directory()?.join(format!("ggml-{GUARD_MODEL}.bin"));
    let len = std::fs::metadata(&path).ok()?.len();
    if !guard_file_complete(len) {
        if !INCOMPLETE_LOGGED.swap(true, std::sync::atomic::Ordering::Relaxed) {
            log::warn!("[shade] lang guard: {GUARD_MODEL} model is incomplete ({len} bytes), English is not checked until it is downloaded");
        }
        return None;
    }
    Some(path)
}

/**
 * Язык куска. `None`: модели нет или она не загрузилась, запись и текст идут как без неё.
 * Синхронно: зовётся из `spawn_blocking`. В счёт записи ответ добавляет `count`.
 */
pub fn judge(audio: &[f32]) -> Option<GuardVerdict> {
    if GUARD_FAILED.load(std::sync::atomic::Ordering::Relaxed) {
        return None;
    }
    let mut guard = GUARD.lock().ok()?;
    if guard.is_none() {
        let path = guard_path()?;
        match LangGuard::load(&path, true).or_else(|e| {
            log::warn!("[shade] lang guard: GPU load failed ({e}), trying CPU");
            LangGuard::load(&path, false)
        }) {
            Ok(g) => *guard = Some(g),
            Err(e) => {
                log::warn!("[shade] lang guard: model not loaded ({e}), English is not checked");
                GUARD_FAILED.store(true, std::sync::atomic::Ordering::Relaxed);
                return None;
            }
        }
    }
    guard.as_mut().map(|g| g.verdict(audio))
}

/** Кусок живой записи на GigaAM: в счёт «сколько услышано английского». */
pub fn count(verdict: GuardVerdict, seconds: f32) {
    if let Ok(mut t) = TALLY.lock() {
        let t = t.get_or_insert_with(EnglishTally::default);
        t.guard_ready = true;
        t.add(verdict, seconds);
    }
}

/** Английский кусок уже записан английскими словами. */
pub fn count_written(seconds: f32) {
    if let Ok(mut t) = TALLY.lock() {
        t.get_or_insert_with(EnglishTally::default).written_seconds += seconds;
    }
}

/** Запись закончилась: модель определителя больше не нужна. Счёт (`TALLY`) остаётся: интерфейс
    спрашивает о нём после остановки. Следующая запись загрузит модель снова в `judge`. */
pub fn release() {
    let freed = GUARD.lock().unwrap_or_else(|e| e.into_inner()).take().is_some();
    if freed {
        log::info!("[shade] lang guard: model unloaded");
    }
}

/** Счёт записи одной строкой журнала (после каждой записи на GigaAM, worker.rs). Без текста речи. */
pub fn tally_line(t: &EnglishTally) -> String {
    format!(
        "[shade] lang guard: en {:.1} s (written {:.1} s), ru {:.1} s, unsure {:.1} s, chunks en {} of {}, guard_ready {}, heard {}",
        t.en_seconds, t.written_seconds, t.ru_seconds, t.unsure_seconds, t.en_chunks, t.judged_chunks, t.guard_ready, t.heard
    )
}

/** Услышан ли английский в последней записи на GigaAM (интерфейс спрашивает после «Остановить»). */
#[tauri::command]
pub async fn lang_guard_english_heard() -> EnglishTally {
    tally()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Настоящая модель: `SHADE_GUARD_MODELS_DIR` (папка с `ggml-tiny.bin`), без неё пропуск.
    #[test]
    fn release_frees_the_model_and_keeps_the_tally() {
        let Ok(dir) = std::env::var("SHADE_GUARD_MODELS_DIR") else {
            assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_GUARD_MODELS_DIR is required");
            eprintln!("skipped: SHADE_GUARD_MODELS_DIR is not set");
            return;
        };
        let path = Path::new(&dir).join(format!("ggml-{GUARD_MODEL}.bin"));
        *GUARD.lock().unwrap() = Some(LangGuard::load(&path, true).unwrap());
        *TALLY.lock().unwrap() = Some(EnglishTally { en_seconds: 7.0, ..Default::default() });

        release();

        assert!(GUARD.lock().unwrap().is_none(), "the detector stays in memory after the recording");
        assert_eq!(tally().en_seconds, 7.0, "the interface asks for the tally after the stop");
    }

    fn tally_of(chunks: &[(GuardVerdict, f32)]) -> EnglishTally {
        let mut t = EnglishTally::default();
        for &(v, s) in chunks {
            t.add(v, s);
        }
        t
    }

    #[test]
    fn incomplete_model_file_is_not_a_model() {
        // Живая проверка PR #77: загрузка tiny зависла на 18 МБ, файл лежал под итоговым именем
        assert!(!guard_file_complete(18 * 1024 * 1024));
        assert!(!guard_file_complete(0));
        // Целиком (75 МБ) и на границе 90 % от 74 МБ каталога
        assert!(guard_file_complete(77_691_713));
        assert!(guard_file_complete(66 * 1024 * 1024));
        assert!(!guard_file_complete(66 * 1024 * 1024 - 1));
    }

    #[test]
    fn tally_is_one_log_line_even_when_english_is_not_heard() {
        let mut t = tally_of(&[(GuardVerdict::Ru, 6.0), (GuardVerdict::En, 4.5), (GuardVerdict::Unsure, 2.0)]);
        t.guard_ready = true;
        assert!(!t.heard);
        let line = tally_line(&t);
        assert_eq!(
            line,
            "[shade] lang guard: en 4.5 s (written 0.0 s), ru 6.0 s, unsure 2.0 s, chunks en 1 of 3, guard_ready true, heard false"
        );
        assert!(!line.contains('\n'));
        // Определителя не было (нет модели tiny): строка всё равно есть, по ней видно почему молчал
        assert!(tally_line(&EnglishTally::default()).contains("guard_ready false"));
    }

    #[test]
    fn verdict_needs_confidence_and_rejects_garbage() {
        assert_eq!(verdict_of(0.05, 0.9), GuardVerdict::En);
        assert_eq!(verdict_of(0.9, 0.05), GuardVerdict::Ru);
        assert_eq!(verdict_of(0.5, 0.5), GuardVerdict::Unsure);
        assert_eq!(verdict_of(0.3, 0.6), GuardVerdict::Unsure); // 0,67 < 0,8
        assert_eq!(verdict_of(0.0, 0.0), GuardVerdict::Unsure);
        assert_eq!(verdict_of(f32::NAN, 0.5), GuardVerdict::Unsure);
    }

    #[test]
    fn lesson_with_english_is_heard() {
        // Урок: половина реплик английские по 4 с
        let chunks: Vec<_> = (0..40).map(|i| (if i % 2 == 0 { GuardVerdict::En } else { GuardVerdict::Ru }, 4.0)).collect();
        assert!(tally_of(&chunks).heard);
    }

    #[test]
    fn russian_meeting_with_rare_mistakes_is_not_heard() {
        // Час русской речи, 600 кусков по 6 с; определитель ошибся на двух (0,3 % по замеру): 12 с, 0,3 %
        let mut chunks = vec![(GuardVerdict::Ru, 6.0); 598];
        chunks.push((GuardVerdict::En, 6.0));
        chunks.push((GuardVerdict::En, 6.0));
        let t = tally_of(&chunks);
        assert!(!t.heard, "{t:?}");
    }

    #[test]
    fn a_couple_of_english_words_are_not_heard() {
        // Пара терминов в русской фразе определитель считает русским (замер); даже если одна фраза
        // целиком английская, этого мало
        let mut chunks = vec![(GuardVerdict::Ru, 5.0); 30];
        chunks.push((GuardVerdict::En, 3.0));
        assert!(!tally_of(&chunks).heard);
    }

    #[test]
    fn short_meeting_needs_twenty_seconds_and_three_pieces() {
        // Две английские реплики по 8 с в короткой встрече: 16 с, мало
        let chunks = [(GuardVerdict::En, 8.0), (GuardVerdict::En, 8.0), (GuardVerdict::Ru, 5.0)];
        assert!(!tally_of(&chunks).heard);
        // Три по 8 с: 24 с, слышно
        let chunks = [(GuardVerdict::En, 8.0), (GuardVerdict::En, 8.0), (GuardVerdict::En, 8.0), (GuardVerdict::Ru, 5.0)];
        assert!(tally_of(&chunks).heard);
    }

    #[test]
    fn unsure_pieces_do_not_count_either_way() {
        let mut chunks = vec![(GuardVerdict::Unsure, 6.0); 100];
        chunks.extend([(GuardVerdict::En, 7.0); 3]);
        // Определилась только английская речь: 21 с, 100 %
        assert!(tally_of(&chunks).heard);
        assert!(!tally_of(&[(GuardVerdict::Unsure, 6.0); 100]).heard);
    }
}
