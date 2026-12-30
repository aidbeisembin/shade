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
