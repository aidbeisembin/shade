//! Английский на русской модели (docs/isolation.md, раздел 27). GigaAM понимает только русский: на
//! английской речи она ошибается в 78 % слов. Определитель языка (`lang_guard.rs`) и так слушает
//! каждый её кусок; где он уверен в английском, кусок переписывает TinyASR.
//!
//! Русский текст важнее: замена идёт, только если согласны двое. Определитель уверен, и TinyASR
//! услышала связную английскую речь. Любая неудача (нет модели, сбой, пусто) оставляет текст GigaAM.

use crate::gigaam_engine::GigaamEngine;
use crate::whisper_engine::lang_guard::{self, GuardVerdict};
use crate::whisper_engine::ru_en::pause_parts;
use std::ops::Range;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

const RATE: usize = 16_000;
/// Слов в секунду, с которых английский текст считается речью. В живой речи их 2-3; на русской речи
/// TinyASR с языком `en` почти всегда даёт меньше одного (замер в docs/case/metrics.md).
const MIN_WORDS_PER_S: f32 = 1.0;

/// Английская часть короче считается неясной: на русской речи определитель ошибается как раз на
/// одном-двух словах.
const SHORT: usize = RATE * 5 / 2;
/// Кусок длиннее всегда проверяется по частям.
const LONG: usize = 10 * RATE;

/// Части куска по языкам: `true` английская. Кусок делится по паузам, короткая или неясная часть
/// идёт с соседней. Английского нет: одна часть, и всё идёт как раньше.
pub fn runs(samples: &[f32], mut verdict: impl FnMut(&[f32]) -> GuardVerdict) -> Vec<(Range<usize>, bool)> {
    let whole = verdict(samples);
    let all = |english| vec![(0..samples.len(), english)];
    // Кусок импорта и «Распознать заново» бывает до 25 с: уверенное «русский» про него ещё не значит,
    // что английской фразы внутри нет. Живой кусок короче, ему хватает одного вопроса
    if whole == GuardVerdict::Ru && samples.len() <= LONG {
        return all(false);
    }
    let parts = pause_parts(samples);
    if parts.len() < 2 {
        return all(whole == GuardVerdict::En);
    }
    let heard: Vec<_> = parts.into_iter().map(|r| (verdict(&samples[r.clone()]), r)).collect();
    let mut out: Vec<(Range<usize>, bool)> = Vec::new();
    let mut before = 0; // начало неясных частей, которые ждут соседа справа
    for (v, r) in heard {
        let english = match v {
            GuardVerdict::En if r.len() >= SHORT => true,
            GuardVerdict::Ru => false,
            _ => {
                if let Some(last) = out.last_mut() {
                    last.0.end = r.end;
                    before = r.end;
                }
                continue;
            }
        };
        match out.last_mut() {
            Some(last) if last.1 == english => last.0.end = r.end,
            _ => out.push((before..r.end, english)),
        }
        before = r.end;
    }
    if out.is_empty() {
        return all(whole == GuardVerdict::En);
    }
    out
}

/// Похоже ли это на связную английскую речь такой длины.
pub fn is_speech(text: &str, samples: usize) -> bool {
    let words = text.split_whitespace().filter(|w| w.chars().any(|c| c.is_ascii_alphabetic())).count();
    words as f32 >= MIN_WORDS_PER_S * samples as f32 / RATE as f32
}

/// Помощник по английскому на время записи или пакетной задачи. Модель грузится на первом
/// английском куске и уходит из памяти вместе с помощником.
pub struct English {
    dir: PathBuf,
    models: OnceLock<Result<Arc<tinyasr::Models>, String>>,
}

/// Кто пишет русский текст: GigaAM или сама TinyASR (карточка «Лёгкая» и замена, `light.rs`).
#[derive(Clone)]
pub enum Main {
    Gigaam(Arc<GigaamEngine>),
    Tinyasr(Arc<tinyasr::Models>),
}

impl Main {
    pub fn label(&self) -> &'static str {
        match self {
            Main::Gigaam(_) => "GigaAM",
            Main::Tinyasr(_) => "TinyASR",
        }
    }

    async fn write(&self, samples: Vec<f32>, lang: &'static str, words: &[String]) -> anyhow::Result<String> {
        match self {
            Main::Gigaam(gigaam) => gigaam.transcribe_audio(samples).await,
            Main::Tinyasr(models) => {
                let (models, words) = (models.clone(), words.to_vec());
                let text = tokio::task::spawn_blocking(move || super::transcribe(&models, &samples, lang, &words)).await?;
                text.map_err(|e| anyhow::anyhow!(e))
            }
        }
    }
}

/// Текст куска.
pub struct Heard {
    pub text: String,
    /// В тексте есть английские фразы от TinyASR: чистка по языку встречи их не выбрасывает.
    pub english: bool,
    /// Язык куска целиком для счёта записи; `None`: определителя нет.
    pub verdict: Option<GuardVerdict>,
}

impl English {
    /// `None`: TinyASR не скачана.
    pub async fn new() -> Option<Arc<Self>> {
        let dir = super::downloaded_dir().await?;
        Some(Arc::new(Self { dir, models: OnceLock::new() }))
    }

    fn models(&self) -> Option<&Arc<tinyasr::Models>> {
        let models = self.models.get_or_init(|| super::shared_models(&self.dir));
        if let Err(e) = models {
            log::warn!("English pieces stay with GigaAM: {}", e);
        }
        models.as_ref().ok()
    }

    /// Английские части куска их словами, остальные `None`. Пусто: весь кусок остаётся GigaAM.
    fn rewrite(&self, samples: &[f32], words: &[String], judge: impl FnMut(&[f32]) -> GuardVerdict) -> Vec<(Range<usize>, Option<String>)> {
        let runs = runs(samples, judge);
        if !runs.iter().any(|r| r.1) {
            return Vec::new();
        }
        let Some(models) = self.models() else { return Vec::new() };
        accept(runs, |r| super::transcribe(models, &samples[r], "en", words))
    }
}

/// Берёт английский текст только там, где это связная речь; русские части рядом сливаются.
fn accept(runs: Vec<(Range<usize>, bool)>, mut english: impl FnMut(Range<usize>) -> Result<String, String>) -> Vec<(Range<usize>, Option<String>)> {
    let mut out: Vec<(Range<usize>, Option<String>)> = Vec::new();
    for (range, is_english) in runs {
        let text = is_english.then(|| english(range.clone()).unwrap_or_default()).filter(|t| is_speech(t, range.len()));
        match (out.last_mut(), text) {
            (Some((last, None)), None) => last.end = range.end,
            (_, text) => out.push((range, text)),
        }
    }
    if out.iter().all(|r| r.1.is_none()) {
        out.clear();
    }
    out
}

/// Кусок речи. Русский пишет `main`, на GigaAM ровно как раньше; её ошибка: ошибка куска.
/// `lang`: язык встреч. Английская встреча на TinyASR идёт сразу по-английски, без определителя.
pub async fn transcribe(main: &Main, english: Option<&Arc<English>>, lang: Option<&str>, samples: Vec<f32>, words: Vec<String>) -> anyhow::Result<Heard> {
    if matches!(main, Main::Tinyasr(_)) && lang == Some("en") {
        return Ok(Heard { text: main.write(samples, "en", &words).await?, english: false, verdict: None });
    }
    let spoken = words.clone();
    let samples = Arc::new(samples);
    let (audio, helper) = (samples.clone(), english.cloned());
    // Сбой определителя или TinyASR остаётся в этой задаче: кусок тогда целиком пишет GigaAM
    let (verdict, parts) = tokio::task::spawn_blocking(move || {
        let mut whole = None;
        let Some(helper) = helper else { return (lang_guard::judge(&audio), Vec::new()) };
        let parts = helper.rewrite(&audio, &words, |x| {
            let verdict = lang_guard::judge(x);
            whole.get_or_insert(verdict);
            verdict.unwrap_or(GuardVerdict::Unsure)
        });
        (whole.flatten(), parts)
    })
    .await
    .unwrap_or_default();
    if parts.is_empty() {
        let samples = Arc::try_unwrap(samples).unwrap_or_else(|s| s.to_vec());
        return Ok(Heard { text: main.write(samples, "ru", &spoken).await?, english: false, verdict });
    }
    let mut texts = Vec::new();
    for (range, text) in parts {
        texts.push(match text {
            Some(text) => text,
            None => main.write(samples[range].to_vec(), "ru", &spoken).await?,
        });
    }
    let texts: Vec<_> = texts.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).collect();
    Ok(Heard { text: texts.join(" "), english: true, verdict })
}

#[cfg(test)]
mod tests {
    use super::*;
    use GuardVerdict::{En, Ru, Unsure};

    /// Три громкие части по 3 с с паузами 0,4 с.
    fn three() -> Vec<f32> {
        let loud = |hz: f32| (0..RATE * 3).map(move |i| (i as f32 * hz / RATE as f32 * 6.28).sin() * 0.3);
        let gap = || std::iter::repeat(0.0).take(RATE * 2 / 5);
        loud(200.0).chain(gap()).chain(loud(210.0)).chain(gap()).chain(loud(220.0)).collect()
    }

    fn plan(verdicts: &[GuardVerdict]) -> Vec<bool> {
        let samples = three();
        let mut next = verdicts.iter().copied();
        let runs = runs(&samples, |_| next.next().expect("лишний вопрос определителю"));
        assert_eq!(runs.first().unwrap().0.start, 0);
        assert_eq!(runs.last().unwrap().0.end, samples.len(), "звук не теряется");
        assert!(runs.windows(2).all(|w| w[0].0.end == w[1].0.start), "части без дыр");
        runs.into_iter().map(|r| r.1).collect()
    }

    /// Русский кусок: один вопрос определителю, как раньше, и целиком к GigaAM.
    #[test]
    fn russian_piece_is_not_split() {
        assert_eq!(plan(&[Ru]), [false]);
    }

    /// Кусок импорта на 25 с определитель зовёт русским, а внутри английская фраза.
    #[test]
    fn long_piece_is_checked_by_parts() {
        let long: Vec<f32> = three().into_iter().chain(vec![0.0; RATE / 2]).chain(three()).collect();
        let mut asked = 0;
        let runs = runs(&long, |x| {
            asked += 1;
            if x.len() < RATE * 5 && asked == 3 { En } else { Ru }
        });
        assert!(asked > 2 && runs.iter().any(|r| r.1), "{runs:?}");
    }

    /// Пара слов, похожих на английские, русскую фразу не рвёт.
    #[test]
    fn short_english_part_is_not_trusted() {
        let mut samples = three();
        samples.truncate(RATE * 5); // 3 с, пауза, 1,6 с
        let mut next = [Unsure, Ru, En].into_iter();
        assert_eq!(runs(&samples, |_| next.next().unwrap()), [(0..RATE * 5, false)]);
    }

    #[test]
    fn languages_are_split_at_pauses() {
        assert_eq!(plan(&[Unsure, Ru, En, En]), [false, true]);
        assert_eq!(plan(&[En, En, Ru, En]), [true, false, true]);
        assert_eq!(plan(&[En, En, En, En]), [true]);
    }

    /// Неясная часть идёт с соседней, а если неясно всё, решает кусок целиком.
    #[test]
    fn unclear_part_follows_its_neighbour() {
        assert_eq!(plan(&[Unsure, Unsure, En, Ru]), [true, false]);
        assert_eq!(plan(&[Unsure, Ru, Unsure, En]), [false, true]);
        assert_eq!(plan(&[Unsure, Unsure, Unsure, Unsure]), [false]);
        assert_eq!(plan(&[En, Unsure, Unsure, Unsure]), [true]);
    }

    /// Определитель ошибся на русской речи, TinyASR связного английского не слышит: текст GigaAM цел.
    #[test]
    fn false_english_leaves_the_piece_to_gigaam() {
        let two_s = 0..RATE * 2;
        for text in ["", "...", "yeah", "да вот так оно"] {
            assert!(accept(vec![(two_s.clone(), true)], |_| Ok(text.into())).is_empty(), "{text:?}");
        }
        assert!(accept(vec![(two_s.clone(), true)], |_| Err("сбой".into())).is_empty());
        let good = accept(vec![(two_s.clone(), true)], |_| Ok("this is a real phrase".into()));
        assert_eq!(good, [(two_s, Some("this is a real phrase".into()))]);
    }

    #[test]
    fn rejected_part_joins_russian_around_it() {
        let s = RATE * 2;
        let runs = vec![(0..s, false), (s..2 * s, true), (2 * s..3 * s, false), (3 * s..4 * s, true)];
        let got = accept(runs, |r| Ok(if r.start == s { "uh".into() } else { "we ship it on Friday".into() }));
        assert_eq!(got, [(0..3 * s, None), (3 * s..4 * s, Some("we ship it on Friday".into()))]);
    }
}
