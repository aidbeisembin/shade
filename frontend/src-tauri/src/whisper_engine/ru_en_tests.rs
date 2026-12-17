//! «Русский и английский» на настоящей модели Whisper (Shade). Звук синтезирован
//! (`tests/fixtures/ru-en/make.sh`: голоса macOS, тишина, шум), в репозиторий не кладётся.
//!
//! Модель берётся из `SHADE_WHISPER_MODELS_DIR` (папка с `ggml-<имя>.bin`) и
//! `SHADE_WHISPER_MODEL` (имя, по умолчанию `large-v3-turbo`). Без них тест пропускается;
//! `SHADE_REQUIRE_WHISPER=1` делает пропуск ошибкой. Звук: `SHADE_RU_EN_FIXTURES`, по умолчанию
//! `target/ru-en-fixtures`. Запуск и вывод: описание PR.

use super::WhisperEngine;
use crate::audio::transcript_quality::{finalize_text, MeetingLang, RU_EN};
use std::path::PathBuf;
use std::time::Instant;

fn fixtures() -> PathBuf {
    std::env::var("SHADE_RU_EN_FIXTURES")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/ru-en-fixtures"))
}

/// WAV 16 кГц, моно, 16 бит (как пишет make.sh): отсчёты блока `data`.
fn read_wav(name: &str) -> Vec<f32> {
    let bytes = std::fs::read(fixtures().join(format!("{name}.wav"))).expect("fixture (tests/fixtures/ru-en/make.sh)");
    let mut pos = 12;
    while pos + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + size).min(bytes.len())];
        if &bytes[pos..pos + 4] == b"fmt " {
            let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            assert_eq!((body[2], rate, body[14]), (1, 16_000, 16), "{name}: 16 kHz mono 16 bit");
        }
        if &bytes[pos..pos + 4] == b"data" {
            return body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        }
        pos += 8 + size + (size & 1);
    }
    panic!("{name}: no data chunk");
}

async fn engine() -> Option<WhisperEngine> {
    let dir = match std::env::var("SHADE_WHISPER_MODELS_DIR") {
        Ok(d) => PathBuf::from(d),
        Err(_) => {
            assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_WHISPER_MODELS_DIR is required");
            eprintln!("skip: SHADE_WHISPER_MODELS_DIR not set");
            return None;
        }
    };
    if !fixtures().join("ru_pure.wav").exists() {
        assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "run tests/fixtures/ru-en/make.sh first");
        eprintln!("skip: no fixtures, run tests/fixtures/ru-en/make.sh");
        return None;
    }
    let name = std::env::var("SHADE_WHISPER_MODEL").unwrap_or_else(|_| "large-v3-turbo".into());
    let e = WhisperEngine::new_with_models_dir(Some(dir)).expect("engine");
    e.discover_models().await.expect("discover");
    e.load_model(&name).await.expect("load model");
    Some(e)
}

/// Реплики, которые интерфейс скрывает целиком (часть `HALLUCINATIONS` в `lib/speech.ts`).
const HIDDEN_ON_SCREEN: &[&str] = &["you", "thank you", "thanks", "thank you so much", "thank you very much"];

fn vocab(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| w.to_string()).collect()
}

fn cyrillic(text: &str) -> usize {
    text.chars().filter(|c| ('\u{0400}'..='\u{04FF}').contains(c)).count()
}

fn latin(text: &str) -> usize {
    text.chars().filter(|c| c.is_ascii_alphabetic()).count()
}

/// Распознать кусок как живая запись в «Русском и английском»: движок, потом чистка.
async fn ru_en(e: &WhisperEngine, name: &str, dict: &[String]) -> (String, String, String, u128) {
    let audio = read_wav(name);
    // Языки частей куска подряд: «ru», «en», «ru+en»
    let lang = e.ru_en_plan(&audio).await.expect("plan").iter().map(|(_, l)| *l).collect::<Vec<_>>().join("+");
    let t = Instant::now();
    let (raw, _, _) = e.transcribe_audio_with_vocabulary(audio, Some(RU_EN.into()), dict.to_vec()).await.expect("transcribe");
    let ms = t.elapsed().as_millis();
    let fin = finalize_text(&raw, &MeetingLang::RuEn, dict, None);
    eprintln!("{name}: lang={lang} {ms} ms\n  raw:   {raw}\n  shown: {}", fin.text);
    (raw, fin.text, lang, ms)
}

#[tokio::test(flavor = "multi_thread")]
async fn ru_en_pieces_on_real_model() {
    let Some(e) = engine().await else { return };
    let none: Vec<String> = Vec::new();

    // Чисто русский кусок: ru, кириллица
    let (_, text, lang, _) = ru_en(&e, "ru_pure", &none).await;
    assert_eq!(lang, "ru");
    assert!(cyrillic(&text) > 20 && latin(&text) == 0, "{text}");

    // Чисто английский кусок: en, латиница, не перевод на русский
    let (_, text, lang, _) = ru_en(&e, "en_pure", &none).await;
    assert_eq!(lang, "en");
    assert!(latin(&text) > 20 && cyrillic(&text) == 0, "{text}");

    // Смена языка посреди куска (пауза между фразами): каждая часть своим языком, обе в тексте.
    // С одним языком на кусок (и в «Определять сам») меньшая часть пропадала целиком
    let (_, text, lang, _) = ru_en(&e, "switch_ru_major", &none).await;
    assert_eq!(lang, "ru+en");
    assert!(text.contains("внимательно") && text.contains("living here"), "{text}");
    let (_, text, lang, _) = ru_en(&e, "switch_en_major", &none).await;
    assert_eq!(lang, "en+ru");
    assert!(text.to_lowercase().contains("repeat after me") && text.contains("перевести"), "{text}");

    // Кусок в одно слово: язык угадан, слово осталось
    let (_, text, lang, _) = ru_en(&e, "ru_word", &none).await;
    assert_eq!(lang, "ru");
    assert!(text.to_lowercase().contains("привет"), "{text}");
    // Одно английское слово идёт с `ru` (PR Б: речи меньше секунды, одно слово английским не
    // остаётся), Whisper и с `ru` пишет его латиницей: слово на месте
    let (_, text, _, _) = ru_en(&e, "en_word", &none).await;
    assert!(text.to_lowercase().contains("hello"), "{text}");

    // Тишина и шум: ни польского, ни португальского, ни выдуманной фразы. Whisper на тишине
    // пишет «you»: с PR Б в `ru-en` такая реплика до базы не доходит (`part_fate`, VAD не слышит
    // речи); на всякий случай она и при показе скрывается целиком (`frontend/src/shade/lib/speech.ts`)
    for name in ["silence", "noise"] {
        let (_, text, _, _) = ru_en(&e, name, &none).await;
        let n = text.to_lowercase().replace(|c: char| !c.is_alphabetic() && c != ' ', "");
        assert!(text.is_empty() || HIDDEN_ON_SCREEN.contains(&n.trim()), "{name}: {text}");
    }

    // Словарь с латиницей и кириллицей: оба термина в своём куске
    let dict = vocab(&["Present Perfect", "Ольга Сергеевна"]);
    let (_, text, lang, _) = ru_en(&e, "en_dict", &dict).await;
    assert_eq!(lang, "en");
    assert!(text.contains("Present Perfect"), "{text}");
    let (_, text, lang, _) = ru_en(&e, "ru_dict", &dict).await;
    assert_eq!(lang, "ru");
    assert!(text.contains("Ольга Сергеевна"), "{text}");
}

/// Цена выбора языка: тот же кусок с готовым `ru` и с `ru-en` (лишний проход кодировщика).
#[tokio::test(flavor = "multi_thread")]
async fn ru_en_detection_cost() {
    let Some(e) = engine().await else { return };
    let mut fixed_ms = 0u128;
    let mut auto_ms = 0u128;
    let mut ru_en_ms = 0u128;
    let mut detect_ms = 0u128;
    let mut seconds = 0f32;
    // Прогрев: первая загрузка ядер Metal не в счёт
    let _ = e.transcribe_audio_with_prompt(read_wav("ru_word"), Some("ru".into()), None).await;
    for name in ["ru_pure", "en_pure", "switch_ru_major", "switch_en_major", "ru_dict", "en_dict"] {
        let audio = read_wav(name);
        seconds += audio.len() as f32 / 16000.0;
        let lang = if name.starts_with("en") || name == "switch_en_major" { "en" } else { "ru" };
        let t = Instant::now();
        e.transcribe_audio_with_prompt(audio.clone(), Some(lang.into()), None).await.unwrap();
        fixed_ms += t.elapsed().as_millis();
        let t = Instant::now();
        e.transcribe_audio_with_prompt(audio.clone(), Some("auto".into()), None).await.unwrap();
        auto_ms += t.elapsed().as_millis();
        let t = Instant::now();
        e.ru_en_plan(&audio).await.unwrap();
        detect_ms += t.elapsed().as_millis();
        let t = Instant::now();
        e.transcribe_audio_with_prompt(audio, Some(RU_EN.into()), None).await.unwrap();
        ru_en_ms += t.elapsed().as_millis();
    }
    eprintln!(
        "cost: {seconds:.1} s of speech; fixed language {fixed_ms} ms; auto {auto_ms} ms; ru-en {ru_en_ms} ms ({:+.0} % to fixed, {:+.0} % to auto); detection alone {detect_ms} ms",
        (ru_en_ms as f64 / fixed_ms as f64 - 1.0) * 100.0,
        (ru_en_ms as f64 / auto_ms as f64 - 1.0) * 100.0
    );
}



