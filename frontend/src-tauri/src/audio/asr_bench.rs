//! Замер движков распознавания на одних и тех же кусках (Shade, вручную, 30.12.2026).
//!
//! Нарезка настоящая (`vad.rs`): `live` как во время записи (пауза 500 мс, `LiveLimits::DEFAULT`),
//! `batch` как при «Распознать заново» и импорте (пауза 2000 мс, куски до 25 с). Наружу только цифры:
//! звук и текст остаются в папке замера.
//!
//! Подготовка звука, запуск частями и подсчёт: `tests/fixtures/asr-bench/README.md`.

use std::io::Write;
use std::time::Instant;

use super::decoder::decode_audio_file;
use super::vad::{ContinuousVadProcessor, LiveLimits};
use crate::gigaam_engine::GigaamModel;

const SR: usize = 16_000;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

/// Куски речи: (начало мс, звук 16 кГц).
pub(crate) fn pieces(audio: &[f32], mode: &str) -> Vec<(f64, Vec<f32>)> {
    let mut vad = match mode {
        "live" => ContinuousVadProcessor::new(SR as u32, 500).unwrap().with_live_limits(LiveLimits::DEFAULT),
        "batch" => ContinuousVadProcessor::new(SR as u32, 2000).unwrap(),
        "whole" => return vec![(0.0, audio.to_vec())],
        other => panic!("unknown cut {other}"),
    };
    let mut out = Vec::new();
    for window in audio.chunks(800) {
        out.extend(vad.process_audio(window).unwrap());
    }
    out.extend(vad.flush().unwrap());
    out.into_iter().filter(|s| s.samples.len() >= 800).map(|s| (s.start_timestamp_ms, s.samples)).collect()
}

/// Строка на кусок: `движок, нарезка, набор, запись, номер, начало мс, длина с, мс распознавания, текст`.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_engines_on_same_pieces() {
    let manifest = std::fs::read_to_string(env("SHADE_ASR_MANIFEST").expect("SHADE_ASR_MANIFEST")).expect("manifest");
    let dir = env("SHADE_ASR_GIGAAM").expect("SHADE_ASR_GIGAAM: имя=папка");
    let (name, dir) = dir.split_once('=').expect("имя=папка");
    let modes = env("SHADE_ASR_MODES").unwrap_or_else(|| "live,batch".into());
    let shard = env("SHADE_ASR_SHARD").unwrap_or_else(|| "0/1".into());
    let (part, parts) = shard.split_once('/').expect("часть/всего");
    let (part, parts): (usize, usize) = (part.parse().unwrap(), parts.parse().unwrap());
    let mut out = std::fs::File::create(env("SHADE_ASR_OUT").expect("SHADE_ASR_OUT")).expect("out");

    let started = Instant::now();
    let mut model = GigaamModel::new(std::path::Path::new(dir)).expect("model");
    println!("{name}: загрузка {} мс", started.elapsed().as_millis());
    for (i, line) in manifest.lines().enumerate() {
        if i % parts != part {
            continue;
        }
        let mut c = line.split('\t');
        let (id, group, wav) = (c.next().unwrap(), c.next().unwrap(), c.next().unwrap());
        let audio = decode_audio_file(std::path::Path::new(wav)).expect("audio").to_whisper_format();
        for mode in modes.split(',') {
            for (n, (start, samples)) in pieces(&audio, mode).into_iter().enumerate() {
                let t = Instant::now();
                let text = model.transcribe(&samples).expect("transcribe");
                writeln!(
                    out,
                    "{name}\t{mode}\t{group}\t{id}\t{n}\t{start:.0}\t{:.2}\t{}\t{}",
                    samples.len() as f64 / SR as f64,
                    t.elapsed().as_millis(),
                    text.replace(['\t', '\n'], " ")
                )
                .unwrap();
            }
        }
    }
}

/// Что определитель «ru или en» (`lang_guard.rs`) слышит на тех же живых кусках. Строки как у
/// движков, вместо текста ответ: `en`, `ru`, `unsure`. Долю считает `share.py`.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_guard_on_same_pieces() {
    use crate::whisper_engine::lang_guard::{GuardVerdict, LangGuard};
    let manifest = std::fs::read_to_string(env("SHADE_ASR_MANIFEST").expect("SHADE_ASR_MANIFEST")).expect("manifest");
    let model = env("SHADE_ASR_GUARD").expect("SHADE_ASR_GUARD: ggml-tiny.bin");
    let mut guard = LangGuard::load(std::path::Path::new(&model), true).expect("guard");
    let mut out = std::fs::File::create(env("SHADE_ASR_OUT").expect("SHADE_ASR_OUT")).expect("out");
    for line in manifest.lines() {
        let c: Vec<&str> = line.split('\t').collect();
        let audio = decode_audio_file(std::path::Path::new(c[2])).expect("audio").to_whisper_format();
        for (n, (start, samples)) in pieces(&audio, "live").into_iter().enumerate() {
            let t = Instant::now();
            let verdict = match guard.verdict(&samples) {
                GuardVerdict::En => "en",
                GuardVerdict::Ru => "ru",
                GuardVerdict::Unsure => "unsure",
            };
            let (sec, ms) = (samples.len() as f64 / SR as f64, t.elapsed().as_millis());
            writeln!(out, "guard\tlive\t{}\t{}\t{n}\t{start:.0}\t{sec:.2}\t{ms}\t{verdict}", c[1], c[0]).unwrap();
        }
    }
}

/// Куда писать строки и какую часть записей брать: общее для замеров ниже.
fn each_piece(mut run: impl FnMut(&[f32]) -> Vec<(&'static str, u128, String)>) {
    let manifest = std::fs::read_to_string(env("SHADE_ASR_MANIFEST").expect("SHADE_ASR_MANIFEST")).expect("manifest");
    let groups = env("SHADE_ASR_GROUPS");
    let shard = env("SHADE_ASR_SHARD").unwrap_or_else(|| "0/1".into());
    let (part, parts) = shard.split_once('/').expect("часть/всего");
    let (part, parts): (usize, usize) = (part.parse().unwrap(), parts.parse().unwrap());
    let mut out = std::fs::File::create(env("SHADE_ASR_OUT").expect("SHADE_ASR_OUT")).expect("out");
    for (i, line) in manifest.lines().enumerate() {
        let c: Vec<&str> = line.split('\t').collect();
        if i % parts != part || groups.as_deref().is_some_and(|g| !g.split(',').any(|g| g == c[1])) {
            continue;
        }
        let audio = decode_audio_file(std::path::Path::new(c[2])).expect("audio").to_whisper_format();
        let mode = env("SHADE_ASR_MODES").unwrap_or_else(|| "live".into());
        for (n, (start, samples)) in pieces(&audio, &mode).into_iter().enumerate() {
            let sec = samples.len() as f64 / SR as f64;
            for (name, ms, text) in run(&samples) {
                writeln!(out, "{name}\t{mode}\t{}\t{}\t{n}\t{start:.0}\t{sec:.2}\t{ms}\t{}", c[1], c[0], text.replace(['\t', '\n'], " ")).unwrap();
            }
        }
    }
}

/// Смешанная речь на живых кусках: TinyASR на одном языке и «язык на каждую фразу». Кусок делится по
/// паузам (`ru_en::pause_parts`), язык части называет tinylid, соседние части с одним языком вместе.
/// `tiny+lid`: обе речи пишет TinyASR. `gigaam+lid`: русскую GigaAM, английскую TinyASR.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_mixed_on_same_pieces() {
    use crate::tinyasr_engine::{load_models, transcribe};
    use crate::whisper_engine::ru_en::pause_parts;
    let path = |name: &str| std::path::PathBuf::from(env(name).unwrap_or_else(|| panic!("{name}")));
    let tiny = load_models(&path("SHADE_ASR_TINY")).expect("TinyASR");
    let lid = tinyasr::lid::Model::from_file(path("SHADE_ASR_LID")).expect("tinylid");
    let mut gigaam = GigaamModel::new(&path("SHADE_ASR_GIGAAM_DIR")).expect("GigaAM");
    let sure: f32 = env("SHADE_ASR_SURE").map_or(0.5, |v| v.parse().unwrap());
    let english = |x: &[f32]| lid.detect(x, &["ru", "en"]).map_or(0.0, |(l, p)| if l == "en" { p } else { 1.0 - p });
    each_piece(|samples| {
        let mut rows = Vec::new();
        let mut timed = |name, f: &mut dyn FnMut() -> String| {
            let t = Instant::now();
            let text = f();
            rows.push((name, t.elapsed().as_millis(), text));
        };
        timed("tiny-ru", &mut || transcribe(&tiny, samples, "ru", &[]).unwrap());
        timed("tiny-en", &mut || transcribe(&tiny, samples, "en", &[]).unwrap());
        timed("lid", &mut || format!("{:.3}", english(samples)));
        let mut runs: Vec<(std::ops::Range<usize>, bool)> = Vec::new();
        timed("lid-parts", &mut || {
            let mut line = Vec::new();
            for part in pause_parts(samples) {
                let p = english(&samples[part.clone()]);
                line.push(format!("{:.1}s:{p:.2}", part.len() as f64 / SR as f64));
                match runs.last_mut() {
                    Some((range, en)) if *en == (p >= sure) => range.end = part.end,
                    _ => runs.push((part, p >= sure)),
                }
            }
            line.join(" ")
        });
        timed("tiny+lid", &mut || {
            let texts = runs.iter().map(|(r, en)| transcribe(&tiny, &samples[r.clone()], if *en { "en" } else { "ru" }, &[]).unwrap());
            texts.collect::<Vec<_>>().join(" ")
        });
        timed("gigaam+lid", &mut || {
            let mut texts = Vec::new();
            for (r, en) in &runs {
                let part = &samples[r.clone()];
                texts.push(if *en { transcribe(&tiny, part, "en", &[]).unwrap() } else { gigaam.transcribe(part).unwrap() });
            }
            texts.join(" ")
        });
        rows
    });
}

/// Whisper на тех же кусках, как во время записи. Язык `SHADE_ASR_WHISPER_LANG`, без него `ru-en`.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_whisper_on_same_pieces() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let engine = crate::whisper_engine::WhisperEngine::new_with_models_dir(Some(env("SHADE_ASR_WHISPER").expect("папка моделей").into())).unwrap();
    rt.block_on(async {
        engine.discover_models().await.unwrap();
        engine.load_model(&env("SHADE_ASR_WHISPER_MODEL").unwrap_or_else(|| "large-v3-turbo-q5_0".into())).await.expect("модель");
    });
    let lang = env("SHADE_ASR_WHISPER_LANG").unwrap_or_else(|| "ru-en".into());
    each_piece(|samples| {
        let t = Instant::now();
        let text = rt.block_on(engine.transcribe_audio_with_vocabulary(samples.to_vec(), Some(lang.clone()), Vec::new())).map(|r| r.0).unwrap_or_default();
        vec![("whisper", t.elapsed().as_millis(), text)]
    });
}

/// Parakeet на тех же кусках: язык она выбирает сама.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_parakeet_on_same_pieces() {
    use crate::parakeet_engine::{OnnxAsrModel, ParakeetModel};
    let mut model = <ParakeetModel as OnnxAsrModel>::load(std::path::Path::new(&env("SHADE_ASR_PARAKEET").expect("папка модели")), true).expect("Parakeet");
    each_piece(|samples| {
        let t = Instant::now();
        let text = OnnxAsrModel::transcribe(&mut model, samples.to_vec()).unwrap_or_default();
        vec![("parakeet", t.elapsed().as_millis(), text)]
    });
}

/// Русский пишет GigaAM, английские части TinyASR, язык называет определитель на Whisper tiny
/// (`tinyasr_engine/english.rs`). Нарезка `SHADE_ASR_MODES`: `live` или `batch`. Без
/// `SHADE_ASR_GIGAAM_DIR` русский тоже пишет TinyASR: так распознаёт карточка «Лёгкая».
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_english_parts_on_same_pieces() {
    use crate::tinyasr_engine::{english, load_models, transcribe};
    use crate::whisper_engine::lang_guard::LangGuard;
    let path = |name: &str| std::path::PathBuf::from(env(name).unwrap_or_else(|| panic!("{name}")));
    let tiny = load_models(&path("SHADE_ASR_TINY")).expect("TinyASR");
    let mut guard = LangGuard::load(&path("SHADE_ASR_GUARD"), true).expect("guard");
    let mut gigaam = env("SHADE_ASR_GIGAAM_DIR").map(|dir| GigaamModel::new(std::path::Path::new(&dir)).expect("GigaAM"));
    let mut russian = |part: &[f32]| match &mut gigaam {
        Some(gigaam) => gigaam.transcribe(part).unwrap(),
        None => transcribe(&tiny, part, "ru", &[]).unwrap(),
    };
    each_piece(|samples| {
        let t = Instant::now();
        let runs = english::runs(samples, |x| guard.verdict(x));
        let guard_ms = t.elapsed().as_millis();
        let plan = runs.iter().map(|(r, en)| format!("{}{:.1}", if *en { "en" } else { "ru" }, r.len() as f64 / SR as f64)).collect::<Vec<_>>().join(" ");
        let t = Instant::now();
        let text = runs.iter().map(|(r, en)| {
            let part = &samples[r.clone()];
            let text = if *en { transcribe(&tiny, part, "en", &[]).unwrap() } else { String::new() };
            if *en && english::is_speech(&text, part.len()) { text } else { russian(part) }
        });
        let text = text.collect::<Vec<_>>().join(" ");
        vec![("plan", guard_ms, plan), ("parts", t.elapsed().as_millis(), text)]
    });
}

/// «Частые слова»: TinyASR без них и с ними. `SHADE_ASR_WORDS`: файл, слово или фраза на строку.
/// `draft`: проход черновика (жадный), `text`: готовый кусок.
#[test]
#[ignore = "tests/fixtures/asr-bench/README.md"]
fn bench_words_on_same_pieces() {
    use crate::tinyasr_engine::{join_words, load_models, transcribe};
    let tiny = load_models(std::path::Path::new(&env("SHADE_ASR_TINY").expect("SHADE_ASR_TINY"))).expect("TinyASR");
    let words: Vec<String> = std::fs::read_to_string(env("SHADE_ASR_WORDS").expect("SHADE_ASR_WORDS")).unwrap().lines().map(str::to_string).collect();
    let draft = |samples: &[f32], words: &[String]| {
        let options = tinyasr::Options { beam: 1, low_cpu: true, ..Default::default() };
        let mut session = tinyasr::Session::new(&tiny, "ru", options).unwrap();
        session.set_context_phrases(&words.iter().map(String::as_str).collect::<Vec<_>>(), 0.0);
        let mut events = session.push(samples);
        events.extend(session.finish());
        let commits = events.into_iter().filter_map(|e| if let tinyasr::Event::Commit(w) = e { Some(w) } else { None });
        join_words(commits.flatten().map(|w| (w.text, w.join)))
    };
    each_piece(|samples| {
        let mut rows = Vec::new();
        for (text_name, draft_name, words) in [("text-plain", "draft-plain", &[][..]), ("text-words", "draft-words", &words[..])] {
            let t = Instant::now();
            rows.push((text_name, 0, transcribe(&tiny, samples, "ru", words).unwrap()));
            rows.last_mut().unwrap().1 = t.elapsed().as_millis();
            let t = Instant::now();
            rows.push((draft_name, 0, draft(samples, words)));
            rows.last_mut().unwrap().1 = t.elapsed().as_millis();
        }
        rows
    });
}
