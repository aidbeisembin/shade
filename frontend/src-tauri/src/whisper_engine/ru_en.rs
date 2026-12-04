//! «Русский и английский» (Shade): язык куска речи только из `ru` и `en`.
//!
//! Whisper получает один язык на кусок. Если язык меняется посередине (учитель говорит
//! по-русски, потом читает английскую фразу), меньшую часть он не переводит, а выбрасывает
//! целиком (замер на полной Turbo, описание PR); так же ведёт себя и «Определять сам». Поэтому
//! кусок делится по паузам между фразами, язык выбирается для каждой части по вероятностям
//! языков Whisper (`whisper_lang_auto_detect`), соседние части с одним языком распознаются
//! вместе. Кусок без пауз или с одним языком распознаётся целиком, как раньше.
//!
//! Цена: определение языка это проход кодировщика на каждую часть, по окну длины части, а не 30 с
//! (`shrink_encoder`): около 0,16 с на часть против 1,2 с полным окном (M4, Turbo). Узкое окно на
//! коротких русских кусках живой встречи тянет к английскому, поэтому кандидат в английский
//! перепроверяется полным окном (`detect_two_step`, PR Б). Частей не больше `MAX_PARTS`.
//! Замер: `ru_en_tests::ru_en_detection_cost`, `ru_en_bench.rs`, описания PR #76 и PR Б.

use crate::audio::transcript_quality::choose_ru_en;
use std::ops::Range;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperState};

pub const SAMPLE_RATE: usize = 16_000;
/// Пауза внутри куска, по которой он делится: между фразами 0,2 с и больше (смена языка в
/// синтезе 220-240 мс), внутри слова (смычка перед «п», «т», «к») 50-90 мс (замер в `audio/vad.rs`).
pub const MIN_PAUSE_MS: usize = 200;
/// Часть короче не отделяется: язык одного слога Whisper угадывает плохо.
pub const MIN_PART_MS: usize = 1_000;
/// Не больше частей на кусок: каждая стоит проход кодировщика.
pub const MAX_PARTS: usize = 4;
const FRAME_MS: usize = 20;
/// Кадр тише этой доли громкости речи куска (90-й перцентиль кадров) считается паузой.
const QUIET_SHARE: f32 = 0.1;
/// Тише этого весь кусок: делить нечего.
const SILENT_RMS: f32 = 1e-4;

/// Части куска между паузами. Без пауз, тишина или слишком короткий кусок: одна часть.
/// Паузы по краям куска не делят. Режется посередине паузы, сначала по самым длинным.
pub fn pause_parts(samples: &[f32]) -> Vec<Range<usize>> {
    let whole = vec![0..samples.len()];
    let frame = SAMPLE_RATE * FRAME_MS / 1000;
    let n = samples.len() / frame;
    if n == 0 {
        return whole;
    }
    let rms: Vec<f32> = (0..n)
        .map(|i| {
            let s = &samples[i * frame..(i + 1) * frame];
            (s.iter().map(|x| x * x).sum::<f32>() / frame as f32).sqrt()
        })
        .collect();
    let mut sorted = rms.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let loud = sorted[(n * 9 / 10).min(n - 1)];
    if !(loud > SILENT_RMS) {
        return whole;
    }
    let quiet = loud * QUIET_SHARE;
    let mut pauses: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    while i < n {
        if rms[i] < quiet {
            let start = i;
            while i < n && rms[i] < quiet {
                i += 1;
            }
            let len = i - start;
            if start > 0 && i < n && len * FRAME_MS >= MIN_PAUSE_MS {
                pauses.push((start, len));
            }
        } else {
            i += 1;
        }
    }
    pauses.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let min_part = SAMPLE_RATE * MIN_PART_MS / 1000;
    let mut cuts: Vec<usize> = Vec::new();
    for (start, len) in pauses {
        if cuts.len() + 1 >= MAX_PARTS {
            break;
        }
        let mut next = cuts.clone();
        next.push((start + len / 2) * frame);
        next.sort_unstable();
        let mut edges = vec![0];
        edges.extend(&next);
        edges.push(samples.len());
        if edges.windows(2).all(|w| w[1] - w[0] >= min_part) {
            cuts = next;
        }
    }
    let mut edges = vec![0];
    edges.extend(cuts);
    edges.push(samples.len());
    edges.windows(2).map(|w| w[0]..w[1]).collect()
}

/// Вероятности `ru` и `en` среди всех языков для части (один проход кодировщика).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PartSignal {
    pub p_ru: f32,
    pub p_en: f32,
}

/// Сигналы части. `None`: не удалось, причина в журнал.
pub fn ru_en_signal(state: &mut WhisperState, audio: &[f32]) -> Option<PartSignal> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(4);
    match state.pcm_to_mel(audio, threads).and_then(|_| state.lang_detect(0, threads)) {
        Ok((_, probs)) => {
            let prob = |code: &str| {
                whisper_rs::get_lang_id(code)
                    .and_then(|id| probs.get(id as usize).copied())
                    .unwrap_or(0.0)
            };
            Some(PartSignal { p_ru: prob("ru"), p_en: prob("en") })
        }
        Err(e) => {
            log::warn!("[shade] ru-en: language detection failed ({:?})", e);
            None
        }
    }
}

/// Вероятности `ru` и `en` для звука (один проход кодировщика Whisper). `None`: не удалось,
/// причина в журнал.
pub fn ru_en_probs(state: &mut WhisperState, audio: &[f32]) -> Option<(f32, f32)> {
    ru_en_signal(state, audio).map(|s| (s.p_ru, s.p_en))
}

/// Язык части по одному состоянию (окно, какое у состояния). Не удалось: `ru` (при сомнении русский).
/// Для прямого `ru-en` в `transcribe_once_full` (свежее состояние, полное окно).
pub fn detect_ru_en(state: &mut WhisperState, audio: &[f32]) -> (&'static str, Option<PartSignal>) {
    let signal = ru_en_signal(state, audio);
    let lang = match signal {
        Some(s) => choose_ru_en(s.p_ru, s.p_en, false, audio.len() * 1000 / SAMPLE_RATE),
        None => "ru",
    };
    (lang, signal)
}

fn share_en(s: PartSignal) -> f32 {
    let sum = s.p_ru + s.p_en;
    if sum > 0.0 && sum.is_finite() {
        s.p_en / sum
    } else {
        0.0
    }
}

/// Язык части в два шага (PR Б). Сначала окно по длине части (дёшево, 0,16 с): русскую часть оно не
/// делает английской (замер: 0 из 50 русских кусков встречи 04.12 при любом окне). Кандидат в
/// английский перепроверяется полным окном 30 с (1,2 с на Turbo): узкое окно на коротких русских
/// кусках тянет к английскому (85 кандидатов из 115 против 32 при полном окне). Решает полное окно,
/// запас и длина части (`choose_ru_en`). Полное окно не открылось: решает первое (как до PR Б, с запасом).
/// `english_around`: свежая опора английского (урок), запас не нужен (`choose_ru_en`).
fn detect_two_step(short: &mut WhisperState, full: &mut Option<WhisperState>, make_full: &dyn Fn() -> Option<WhisperState>, audio: &[f32], english_around: bool) -> (&'static str, Option<PartSignal>) {
    let first = ru_en_signal(short, audio);
    let Some(first_signal) = first else { return ("ru", None) };
    // Прежние правила (замер «до») и свежая опора английского (урок): больший из двух по узкому окну
    if crate::audio::transcript_quality::ru_en_rules_before() || english_around {
        return (crate::audio::transcript_quality::pick_ru_en(first_signal.p_ru, first_signal.p_en), first);
    }
    if share_en(first_signal) < crate::audio::transcript_quality::EN_PICK_SHARE {
        return ("ru", first);
    }
    if full.is_none() {
        *full = make_full();
    }
    let signal = match full.as_mut() {
        Some(st) => ru_en_signal(st, audio).or(first),
        None => first,
    };
    let s = signal.unwrap_or(first_signal);
    (choose_ru_en(s.p_ru, s.p_en, false, audio.len() * 1000 / SAMPLE_RATE), Some(s))
}

/// Окно кодировщика для определения языка: длина самой длинной части с запасом, не меньше
/// `MIN_DETECT_CTX` и не больше полного окна (1500 = 30 с, 50 на секунду).
pub const MIN_DETECT_CTX: usize = 256;
pub fn detect_ctx(parts: &[Range<usize>]) -> usize {
    let longest = parts.iter().map(|r| r.len()).max().unwrap_or(0);
    (longest / 320 + 64).clamp(MIN_DETECT_CTX, 1500)
}

/// Кодировщик Whisper при определении языка считает всё окно 30 с, даже для части в 2 с (почти
/// всё время определения). whisper.cpp берёт размер окна из прошлого распознавания на этом же
/// состоянии (`audio_ctx`), отдельной настройки нет. Поэтому один холостой проход по секунде
/// тишины с нужным `audio_ctx`; на распознавание текста это состояние не идёт. Не вышло: окно
/// полное, как раньше (медленнее, но верно).
pub(crate) fn shrink_encoder(state: &mut WhisperState, ctx: usize) -> bool {
    let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    p.set_language(Some("en"));
    p.set_audio_ctx(ctx as i32);
    p.set_no_timestamps(true);
    p.set_single_segment(true);
    p.set_no_context(true);
    p.set_max_tokens(1);
    p.set_print_special(false);
    p.set_print_progress(false);
    p.set_print_realtime(false);
    p.set_print_timestamps(false);
    // Короче секунды whisper.cpp выходит раньше, чем запоминает окно
    let silence = vec![0.0f32; SAMPLE_RATE + SAMPLE_RATE / 10];
    match state.full(p, &silence) {
        Ok(_) => true,
        Err(e) => {
            log::warn!("[shade] ru-en: encoder window not shrunk ({:?}), full window", e);
            false
        }
    }
}

/// Отрезок куска с одним языком (соседние части с одним языком уже вместе) и что о нём сказал
/// Whisper (у склеенных частей наибольшие вероятности из частей; только для журнала и замеров).
#[derive(Debug, Clone, PartialEq)]
pub struct PlanRun {
    pub range: Range<usize>,
    pub lang: &'static str,
    /// `None`: определить не удалось хотя бы для одной части (при сомнении текст не отбрасывается).
    pub signal: Option<PartSignal>,
}

/// Склейка соседних частей с одним языком вместе с сигналами.
pub fn group_runs(parts: &[Range<usize>], picks: &[(&'static str, Option<PartSignal>)]) -> Vec<PlanRun> {
    let mut out: Vec<PlanRun> = Vec::new();
    for (r, &(lang, signal)) in parts.iter().zip(picks) {
        match out.last_mut() {
            Some(last) if last.lang == lang => {
                last.range.end = r.end;
                last.signal = match (last.signal, signal) {
                    (Some(a), Some(b)) => Some(PartSignal { p_ru: a.p_ru.max(b.p_ru), p_en: a.p_en.max(b.p_en) }),
                    _ => None,
                };
            }
            _ => out.push(PlanRun { range: r.clone(), lang, signal }),
        }
    }
    out
}

/// План куска: части с языком, соседние с одним языком уже вместе. Кусок без пауз: язык всего
/// куска (один проход, как у «Определять сам»). С паузами: язык каждой части (проход на часть).
/// Язык всего куска здесь не помогает: Whisper судит по началу, кусок «русский, потом английская
/// фраза» он считает русским с вероятностью 0,995 (замер, описание PR).
pub fn plan(ctx: &WhisperContext, audio: &[f32], english_around: bool) -> Result<Vec<PlanRun>, whisper_rs::WhisperError> {
    let parts = pause_parts(audio);
    let mut short = ctx.create_state()?;
    shrink_encoder(&mut short, detect_ctx(&parts));
    // Состояние с полным окном создаётся, только если есть кандидат в английский
    let mut full: Option<WhisperState> = None;
    let make_full = || match ctx.create_state() {
        Ok(st) => Some(st),
        Err(e) => {
            log::warn!("[shade] ru-en: full-window state not created ({:?}), short window decides", e);
            None
        }
    };
    let picks: Vec<(&'static str, Option<PartSignal>)> =
        parts.iter().map(|r| detect_two_step(&mut short, &mut full, &make_full, &audio[r.clone()], english_around)).collect();
    log::info!(
        "[shade] ru-en: piece {:.1}s, parts {:?}",
        audio.len() as f32 / SAMPLE_RATE as f32,
        picks.iter().map(|(l, _)| *l).collect::<Vec<_>>()
    );
    Ok(group_runs(&parts, &picks))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: usize = SAMPLE_RATE;

    /// Синтезированная «речь»: тон с огибающей слогов (громкость 0,3), паузы нулями.
    fn speech(ms: usize) -> Vec<f32> {
        let n = SR * ms / 1000;
        (0..n)
            .map(|i| {
                let t = i as f32 / SR as f32;
                let syllable = 0.6 + 0.4 * (t * 2.0 * std::f32::consts::PI * 4.0).sin().abs();
                0.3 * syllable * (t * 2.0 * std::f32::consts::PI * 180.0).sin()
            })
            .collect()
    }

    fn pause(ms: usize) -> Vec<f32> {
        vec![0.0; SR * ms / 1000]
    }

    fn join(parts: &[Vec<f32>]) -> Vec<f32> {
        parts.concat()
    }

    fn secs(r: &Range<usize>) -> (f32, f32) {
        (r.start as f32 / SR as f32, r.end as f32 / SR as f32)
    }

    #[test]
    fn piece_without_pauses_is_one_part() {
        let a = speech(5_000);
        assert_eq!(pause_parts(&a), vec![0..a.len()]);
    }

    #[test]
    fn pause_between_phrases_splits_in_its_middle() {
        let a = join(&[speech(3_000), pause(400), speech(2_000)]);
        let p = pause_parts(&a);
        assert_eq!(p.len(), 2, "{:?}", p.iter().map(secs).collect::<Vec<_>>());
        let cut = p[0].end as f32 / SR as f32;
        assert!((3.0..3.4).contains(&cut), "cut at {cut}");
        assert_eq!(p[1].end, a.len());
    }

    #[test]
    fn short_gap_inside_a_word_does_not_split() {
        let a = join(&[speech(2_000), pause(120), speech(2_000)]);
        assert_eq!(pause_parts(&a).len(), 1);
    }

    #[test]
    fn edge_silence_does_not_split_and_silence_is_one_part() {
        let a = join(&[pause(800), speech(3_000), pause(800)]);
        assert_eq!(pause_parts(&a).len(), 1);
        let s = pause(3_000);
        assert_eq!(pause_parts(&s), vec![0..s.len()]);
        assert_eq!(pause_parts(&[]), vec![0..0]);
    }

    #[test]
    fn one_word_piece_is_not_split() {
        // «Да.  Нет.»: части короче секунды не отделяются
        let a = join(&[speech(500), pause(400), speech(500)]);
        assert_eq!(pause_parts(&a).len(), 1);
    }

    #[test]
    fn many_pauses_give_at_most_max_parts_longest_first() {
        let mut v = Vec::new();
        for i in 0..10 {
            v.push(speech(1_500));
            v.push(pause(if i == 4 { 900 } else { 350 }));
        }
        v.push(speech(1_500));
        let a = join(&v);
        let p = pause_parts(&a);
        assert_eq!(p.len(), MAX_PARTS);
        // Самая длинная пауза (после пятой фразы, около 9,1 с) среди разрезов
        assert!(p.iter().any(|r| (9.0..9.6).contains(&(r.end as f32 / SR as f32))), "{:?}", p.iter().map(secs).collect::<Vec<_>>());
        // Части подряд, без дыр
        assert_eq!(p[0].start, 0);
        assert!(p.windows(2).all(|w| w[0].end == w[1].start));
        assert_eq!(p.last().unwrap().end, a.len());
    }

    #[test]
    fn detection_window_follows_the_longest_part() {
        assert_eq!(detect_ctx(&[0..SR]), MIN_DETECT_CTX);
        assert_eq!(detect_ctx(&[0..SR, SR..SR * 9]), SR * 8 / 320 + 64);
        assert_eq!(detect_ctx(&[0..SR * 40]), 1500);
        assert_eq!(detect_ctx(&[]), MIN_DETECT_CTX);
    }

    #[test]
    fn piece_shorter_than_a_second_is_padded_with_silence() {
        use crate::whisper_engine::whisper_engine::{pad_short_piece, pad_with, PadPolicy, MIN_PIECE_SAMPLES};
        let word = speech(600);
        let padded = pad_with(word.clone(), PadPolicy::Always);
        assert_eq!(padded.len(), MIN_PIECE_SAMPLES);
        assert_eq!(&padded[..word.len()], &word[..]);
        assert!(padded[word.len()..].iter().all(|&x| x == 0.0));
        assert_eq!(pad_with(word.clone(), PadPolicy::Never), word);
        let long = speech(3_000);
        assert_eq!(pad_short_piece(long.clone()), long);
        assert!(pad_short_piece(Vec::new()).is_empty());
    }

    #[test]
    fn short_piece_without_speech_is_not_padded() {
        // Замер на шуме (pad_tests.rs): дополненная пауза даёт выдуманные фразы, поэтому только «если речь»
        use crate::whisper_engine::whisper_engine::{pad_short_piece, PadPolicy, PAD_POLICY};
        assert_eq!(PAD_POLICY, PadPolicy::IfSpeech);
        let quiet = vec![0.0f32; SR * 600 / 1000];
        assert_eq!(pad_short_piece(quiet.clone()), quiet);
    }

    #[test]
    fn same_language_neighbours_are_recognized_together() {
        let parts = vec![0..10, 10..20, 20..30, 30..40];
        let sig = |_: f32| Some(PartSignal { p_ru: 0.5, p_en: 0.4 });
        let langs = |l: [&'static str; 4]| l.iter().map(|&x| (x, sig(0.1))).collect::<Vec<_>>();
        let ranges = |runs: Vec<PlanRun>| runs.into_iter().map(|r| (r.range, r.lang)).collect::<Vec<_>>();
        assert_eq!(ranges(group_runs(&parts, &langs(["ru", "ru", "en", "ru"]))), vec![(0..20, "ru"), (20..30, "en"), (30..40, "ru")]);
        assert_eq!(ranges(group_runs(&parts, &langs(["en", "en", "en", "en"]))), vec![(0..40, "en")]);
        assert!(group_runs(&[], &[]).is_empty());
    }

    // Склеенные части: неизвестный сигнал делает неизвестным
    #[test]
    fn grouped_runs_with_unknown_signal_stay_unknown() {
        let parts = vec![0..10, 10..20];
        let a = Some(PartSignal { p_ru: 0.9, p_en: 0.05 });
        let b = Some(PartSignal { p_ru: 0.8, p_en: 0.1 });
        let runs = group_runs(&parts, &[("ru", a), ("ru", b)]);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].signal, Some(PartSignal { p_ru: 0.9, p_en: 0.1 }));
        let runs = group_runs(&parts, &[("ru", a), ("ru", None)]);
        assert_eq!(runs[0].signal, None);
    }
}
