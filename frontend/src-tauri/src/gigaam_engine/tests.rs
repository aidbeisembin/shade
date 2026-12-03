//! Тесты GigaAM: каталог, отказ модели, сверка текста с эталоном onnx-asr.
//!
//! Сверка с эталоном и длинный кусок требуют настоящую модель (226 МБ): папка в
//! `SHADE_GIGAAM_MODEL_DIR`. Без неё эти два теста пропускаются с сообщением, а при
//! `SHADE_REQUIRE_GIGAAM=1` (CI) падают. Записи: отрывки басен LibriVox (общественное
//! достояние, THIRD_PARTY_NOTICES.md), эталон: `tests/fixtures/gigaam/reference.py`.

use super::model::{self, GigaamModel, MAX_CHUNK_SAMPLES, SAMPLE_RATE};
use super::{GigaamEngine, GIGAAM_MODEL_NAME};
use crate::parakeet_engine::{ModelStatus, OnnxAsrModel};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/gigaam")
}

/// WAV PCM 16 бит моно 16 кГц (только то, что лежит в фикстурах).
fn read_wav(path: &Path) -> Vec<f32> {
    let bytes = std::fs::read(path).expect("read wav");
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let mut pos = 12;
    let mut format_ok = false;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + size).min(bytes.len())];
        if id == b"fmt " {
            let format = u16::from_le_bytes([body[0], body[1]]);
            let channels = u16::from_le_bytes([body[2], body[3]]);
            let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            let bits = u16::from_le_bytes([body[14], body[15]]);
            assert_eq!((format, channels, rate, bits), (1, 1, 16_000, 16), "fixture format");
            format_ok = true;
        } else if id == b"data" {
            assert!(format_ok);
            return body
                .chunks_exact(2)
                .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0)
                .collect();
        }
        pos += 8 + size + (size & 1);
    }
    panic!("no data chunk in {}", path.display());
}

fn reference() -> Vec<(String, String)> {
    let raw = std::fs::read_to_string(fixtures().join("reference.json")).expect("reference.json");
    let json: serde_json::Value = serde_json::from_str(&raw).expect("reference json");
    let mut out: Vec<(String, String)> = json["texts"]
        .as_object()
        .expect("texts")
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
        .collect();
    out.sort();
    out
}

/// Папка настоящей модели или `None` (тест пропускается, в CI падает).
fn model_dir() -> Option<PathBuf> {
    match std::env::var("SHADE_GIGAAM_MODEL_DIR") {
        Ok(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
        _ => {
            if std::env::var("SHADE_REQUIRE_GIGAAM").as_deref() == Ok("1") {
                panic!("SHADE_REQUIRE_GIGAAM=1, but SHADE_GIGAAM_MODEL_DIR is not set");
            }
            eprintln!("SHADE_GIGAAM_MODEL_DIR is not set: GigaAM reference check skipped");
            None
        }
    }
}

#[test]
fn catalog_is_pinned_hugging_face_with_all_files_and_checksums() {
    let specs = <GigaamModel as OnnxAsrModel>::catalog();
    assert_eq!(specs.len(), 1);
    let spec = &specs[0];
    assert_eq!(spec.name, GIGAAM_MODEL_NAME);
    let prefix = "https://huggingface.co/istupakov/gigaam-v3-onnx/resolve/";
    assert!(spec.source_base_url.starts_with(prefix));
    let commit = &spec.source_base_url[prefix.len()..];
    assert_eq!(commit.len(), 40, "source must be pinned to a commit, not a branch");
    assert!(commit.chars().all(|c| c.is_ascii_hexdigit()));
    let names: Vec<&str> = spec.artifacts.iter().map(|a| a.filename).collect();
    for needed in [model::ENCODER_FILE, model::DECODER_FILE, model::JOINT_FILE, model::VOCAB_FILE, model::CONFIG_FILE] {
        assert!(names.contains(&needed), "{needed} is in the catalog");
    }
    for artifact in spec.artifacts {
        assert_eq!(artifact.sha256.len(), 64);
        assert!(artifact.exact_bytes > 0);
    }
    // 225 МБ в тексте интерфейса: сумма файлов не уходит от неё далеко
    let total: u64 = spec.artifacts.iter().map(|a| a.exact_bytes).sum();
    assert!((220_000_000..232_000_000).contains(&total), "{total}");
}

#[tokio::test]
async fn missing_model_is_reported_missing_and_not_loaded() {
    let temp = tempfile::tempdir().unwrap();
    let engine = GigaamEngine::new_with_models_dir(Some(temp.path().to_path_buf())).unwrap();
    let models = engine.discover_models().await.unwrap();
    assert!(matches!(models[0].status, ModelStatus::Missing));
    let error = engine.load_model(GIGAAM_MODEL_NAME).await.unwrap_err().to_string();
    assert!(error.contains("not downloaded"), "{error}");
    assert!(!engine.is_model_loaded().await);
    // Без модели распознавание отвечает ошибкой, а не пустым текстом
    assert!(engine.transcribe_audio(vec![0.0; 16_000]).await.is_err());
}

#[tokio::test]
async fn damaged_file_is_corrupted_and_not_loaded() {
    let temp = tempfile::tempdir().unwrap();
    let engine = GigaamEngine::new_with_models_dir(Some(temp.path().to_path_buf())).unwrap();
    let dir = temp.path().join("gigaam").join(GIGAAM_MODEL_NAME);
    std::fs::create_dir_all(&dir).unwrap();
    for artifact in <GigaamModel as OnnxAsrModel>::catalog()[0].artifacts {
        // Обрыв загрузки: файл на байт короче
        let file = std::fs::File::create(dir.join(artifact.filename)).unwrap();
        file.set_len(artifact.exact_bytes - 1).unwrap();
    }
    let models = engine.discover_models().await.unwrap();
    assert!(matches!(models[0].status, ModelStatus::Corrupted { .. }), "{:?}", models[0].status);
    let error = engine.load_model(GIGAAM_MODEL_NAME).await.unwrap_err().to_string();
    assert!(error.contains("corrupted"), "{error}");
    assert!(!engine.is_model_loaded().await);
}

#[tokio::test]
async fn core_failure_on_load_is_an_explicit_error_and_nothing_stays_loaded() {
    // Размеры верные (файлы-пустышки), содержимое не модель: ядро отказывается загружать.
    let temp = tempfile::tempdir().unwrap();
    let engine = GigaamEngine::new_with_models_dir(Some(temp.path().to_path_buf())).unwrap();
    let dir = temp.path().join("gigaam").join(GIGAAM_MODEL_NAME);
    std::fs::create_dir_all(&dir).unwrap();
    for artifact in <GigaamModel as OnnxAsrModel>::catalog()[0].artifacts {
        let file = std::fs::File::create(dir.join(artifact.filename)).unwrap();
        file.set_len(artifact.exact_bytes).unwrap();
    }
    let models = engine.discover_models().await.unwrap();
    assert!(matches!(models[0].status, ModelStatus::Available));
    let error = engine.load_model(GIGAAM_MODEL_NAME).await.unwrap_err().to_string();
    assert!(error.contains("Failed to load"), "{error}");
    assert!(!engine.is_model_loaded().await);
    assert!(engine.get_current_model().await.is_none());
}

#[test]
fn matches_onnx_asr_reference_on_open_recordings() {
    let Some(dir) = model_dir() else { return };
    let mut model = GigaamModel::new(&dir).expect("load GigaAM model");
    let mut mismatches = Vec::new();
    for (file, expected) in reference() {
        let samples = read_wav(&fixtures().join(&file));
        let text = model.transcribe(&samples).expect("transcribe");
        if text != expected {
            mismatches.push(format!("{file}:\n  engine:    {text}\n  onnx-asr:  {expected}"));
        } else {
            eprintln!("{file}: {text}");
        }
    }
    assert!(mismatches.is_empty(), "GigaAM differs from onnx-asr:\n{}", mismatches.join("\n"));
}

#[test]
fn piece_longer_than_25_seconds_is_split_not_failed() {
    let Some(dir) = model_dir() else { return };
    let mut model = GigaamModel::new(&dir).expect("load GigaAM model");
    // Все отрывки подряд: 26 с речи без длинной паузы
    let mut audio = Vec::new();
    for (file, _) in reference() {
        audio.extend(read_wav(&fixtures().join(&file)));
    }
    assert!(audio.len() > MAX_CHUNK_SAMPLES, "{} s", audio.len() / SAMPLE_RATE);
    let text = model.transcribe(&audio).expect("long piece must not fail");
    eprintln!("26 s: {text}");
    // Начало и конец на месте: ни один край не потерян при разрезе
    assert!(text.starts_with("Журавль"), "{text}");
    assert!(text.contains("достать"), "{text}");
}

#[tokio::test]
async fn recording_is_possible_on_gigaam_or_any_fallback_engine() {
    use super::commands::recording_possible;
    use std::cell::Cell;
    // GigaAM скачана: запасные движки не проверяются
    let asked = Cell::new(false);
    assert!(recording_possible(true, || async { asked.set(true); false }, || async { false }).await);
    assert!(!asked.get());
    // GigaAM нет: запись идёт на Whisper или Parakeet
    assert!(recording_possible(false, || async { true }, || async { false }).await);
    assert!(recording_possible(false, || async { false }, || async { true }).await);
    // Ни одной модели: записывать нечем, интерфейс ведёт к загрузке
    assert!(!recording_possible(false, || async { false }, || async { false }).await);
}

/// CI: скачать закреплённую модель штатным загрузчиком ядра (размеры, SHA-256, докачка) в
/// `SHADE_GIGAAM_MODELS_ROOT`; уже скачанная (кэш CI) не качается заново. Вручную не нужен.
#[tokio::test]
#[ignore]
async fn fetch_pinned_model_for_ci() {
    let root = std::env::var("SHADE_GIGAAM_MODELS_ROOT").expect("SHADE_GIGAAM_MODELS_ROOT");
    let engine = GigaamEngine::new_with_models_dir(Some(PathBuf::from(root))).unwrap();
    let models = engine.discover_models().await.unwrap();
    if matches!(models[0].status, ModelStatus::Available) {
        eprintln!("GigaAM model is already downloaded");
        return;
    }
    engine.download_model_detailed(GIGAAM_MODEL_NAME, None).await.expect("download GigaAM model");
    let models = engine.discover_models().await.unwrap();
    assert!(matches!(models[0].status, ModelStatus::Available), "{:?}", models[0].status);
}
