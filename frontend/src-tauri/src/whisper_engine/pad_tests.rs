//! Дополнение коротких кусков тишиной на шуме (Shade, риск из «Русского и английского»).
//! Куски 0,3-1,1 с: паузы записей FLEURS (Google, CC BY 4.0) с настоящим шумом микрофона и
//! комнаты, синтезированный шум, одно слово голосом macOS чистым и в шуме. Готовит их
//! `tests/fixtures/lang-guard/noise.py`, в репозиторий звук не кладётся.
//!
//! Манифест `SHADE_PAD_BENCH` (path, kind, set, sec), модель как в `ru_en_tests.rs`
//! (`SHADE_WHISPER_MODELS_DIR`, `SHADE_WHISPER_MODEL`). Без них тест пропускается.
//! «Выдуманная фраза»: текст после чистки ядра на куске без речи. Вывод: описание PR.

use super::lang_guard_tests::read_wav_file;
use super::whisper_engine::{vad_hears_speech, PAD_OVERRIDE};
use super::WhisperEngine;
use crate::audio::transcript_quality::{finalize_text, MeetingLang};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

/// Реплики, которые интерфейс скрывает целиком (часть `HALLUCINATIONS` в `lib/speech.ts`).
const HIDDEN_ON_SCREEN: &[&str] = &["you", "thank you", "thanks", "thank you so much", "thank you very much"];

fn shown(text: &str) -> bool {
    let t = text.trim().trim_end_matches(['.', '!', '?']).trim().to_lowercase();
    !t.is_empty() && !HIDDEN_ON_SCREEN.contains(&t.as_str())
}

#[derive(Default)]
struct Count {
    n: usize,
    stored: usize,
    shown: usize,
}

/// Распознать кусок с правилом дополнения `code` (как `PAD_OVERRIDE`) и почистить, как ядро.
async fn run(e: &WhisperEngine, meeting: &MeetingLang, lang: &str, code: u8, audio: Vec<f32>) -> String {
    PAD_OVERRIDE.store(code, Ordering::SeqCst);
    let (raw, _, _) = e.transcribe_audio_with_vocabulary(audio, Some(lang.into()), vec![]).await.unwrap_or_default();
    finalize_text(&raw, meeting, &[], None).text
}

#[tokio::test(flavor = "multi_thread")]
async fn pad_policy_on_short_noisy_pieces() {
    let (Ok(m), Ok(dir)) = (std::env::var("SHADE_PAD_BENCH"), std::env::var("SHADE_WHISPER_MODELS_DIR")) else {
        assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_PAD_BENCH and SHADE_WHISPER_MODELS_DIR are required");
        eprintln!("skip: SHADE_PAD_BENCH or SHADE_WHISPER_MODELS_DIR not set");
        return;
    };
    // Пауз FLEURS 509, берётся каждая N-я: замер иначе идёт час
    let step: usize = std::env::var("SHADE_PAD_PAUSE_STEP").ok().and_then(|s| s.parse().ok()).unwrap_or(2);
    let mut pause_i = 0;
    let items: Vec<(PathBuf, String, String)> = std::fs::read_to_string(&m)
        .expect("manifest")
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            if f.len() < 4 {
                return None;
            }
            if f[2] == "fleurs_pause" {
                pause_i += 1;
                if pause_i % step != 0 {
                    return None;
                }
            }
            Some((PathBuf::from(f[0]), f[1].to_string(), f[2].to_string()))
        })
        .collect();
    let name = std::env::var("SHADE_WHISPER_MODEL").unwrap_or_else(|_| "large-v3-turbo".into());
    let e = WhisperEngine::new_with_models_dir(Some(PathBuf::from(dir))).expect("engine");
    e.discover_models().await.expect("discover");
    e.load_model(&name).await.expect("load model");

    // VAD по каждому куску один раз: правило «если речь» берёт ответ «всегда» или «никогда»
    let speech: Vec<bool> = items.iter().map(|(p, _, _)| vad_hears_speech(&read_wav_file(p))).collect();
    for lang in ["ru", "en", "ru-en"] {
        let meeting = MeetingLang::from_pref(Some(lang));
        // (правило, набор) -> счёт
        let mut table: BTreeMap<(String, String), Count> = BTreeMap::new();
        let mut checked_short = 0;
        for (i, (path, kind, set)) in items.iter().enumerate() {
            let audio = read_wav_file(path);
            let short = audio.len() < 16_000; // whisper.cpp: короче секунды без дополнения текста нет
            let always = run(&e, &meeting, lang, 1, audio.clone()).await;
            let never = if short && checked_short >= 5 {
                String::new()
            } else {
                let text = run(&e, &meeting, lang, 2, audio.clone()).await;
                if short {
                    assert!(text.trim().is_empty(), "{}: shorter than 1 s without padding gave text «{text}»", path.display());
                    checked_short += 1;
                }
                text
            };
            let if_speech = if speech[i] { always.clone() } else { never.clone() };
            if kind == "noise" && !always.trim().is_empty() {
                eprintln!("[{lang}] {set}: «{}» (VAD: {})", always.trim(), if speech[i] { "речь" } else { "нет речи" });
            }
            for (policy, text) in [("всегда", &always), ("никогда", &never), ("если речь", &if_speech)] {
                let c = table.entry((policy.to_string(), format!("{kind}:{set}"))).or_default();
                c.n += 1;
                c.stored += (!text.trim().is_empty()) as usize;
                c.shown += shown(text) as usize;
            }
        }
        PAD_OVERRIDE.store(0, Ordering::SeqCst);
        println!("\n=== язык {lang}: кусков с текстом (сохранено / видно на экране)");
        let mut totals: BTreeMap<(String, String), Count> = BTreeMap::new();
        for ((policy, set), c) in &table {
            println!("{policy:10} {set:22} n={:3}  сохранено {:3}  видно {:3}", c.n, c.stored, c.shown);
            let kind = set.split(':').next().unwrap_or("").to_string();
            let t = totals.entry((policy.clone(), kind)).or_default();
            t.n += c.n;
            t.stored += c.stored;
            t.shown += c.shown;
        }
        for ((policy, kind), c) in &totals {
            println!("ИТОГО {policy:10} {kind:7} n={:3}  сохранено {:3}  видно {:3}", c.n, c.stored, c.shown);
        }
    }
}
