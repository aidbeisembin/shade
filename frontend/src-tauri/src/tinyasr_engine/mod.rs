//! TinyASR (32 МБ, русский, английский, украинский): черновик живого текста во время записи
//! (`audio/draft.rs`), английские фразы на GigaAM (`english.rs`) и основная модель (`light.rs`).
//!
//! Библиотека на чистом Rust лежит в `vendor/tinyasr`. Загрузчик, проверка SHA-256 и обзор файлов
//! общие с Parakeet и GigaAM (`parakeet_engine::OnnxEngine`), файлы на диске остаются сжатыми, как
//! скачаны: так сумма проверяется по тому же файлу, а распаковка занимает доли секунды.
//!
//! Язык на проход ровно один, модель его не выбирает (`audio/draft.rs`).

pub mod commands;
pub mod english;
pub mod light;

use crate::parakeet_engine::parakeet_engine::{ArtifactSpec, ModelSpec};
use crate::parakeet_engine::{OnnxAsrModel, OnnxEngine, QuantizationType};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

/// Имя модели в каталоге и папка с её файлами.
pub const TINYASR_MODEL_NAME: &str = "tinyasr-en-ru-uk";

const ASR_FILE: &str = "en-ru-uk.tzf.gz";
const VAD_FILE: &str = "silero_vad.onnx.gz";
/// Распакованная модель не больше этого: защита от испорченного архива.
const UNPACKED_LIMIT: u64 = 256 * 1024 * 1024;

const TINYASR_ARTIFACTS: &[ArtifactSpec] = &[
    ArtifactSpec {
        filename: ASR_FILE,
        exact_bytes: 33_400_935,
        sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
    },
    ArtifactSpec {
        filename: VAD_FILE,
        exact_bytes: 1_936_861,
        sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
    },
];

const TINYASR_MODEL_SPECS: &[ModelSpec] = &[ModelSpec {
    name: TINYASR_MODEL_NAME,
    size_mb: 34,
    quantization: QuantizationType::Int8,
    speed: "Live text while you speak",
    description: "TinyASR: Russian, English and Ukrainian, int4",
    // Оба адреса закреплены на коммите, файлы в них одинаковые (сверено 30.12.2026).
    // Лицензия Apache 2.0 (THIRD_PARTY_NOTICES.md).
    source_base_url: "https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models",
    mirror_base_url: Some(
        "https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models",
    ),
    artifacts: TINYASR_ARTIFACTS,
}];

/// Модель в памяти. Только для чтения, одной хватает на несколько проходов.
pub struct TinyasrModel(tinyasr::Models);

fn unpack(path: &Path) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(std::io::BufReader::new(file))
        .take(UNPACKED_LIMIT)
        .read_to_end(&mut out)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(out)
}

/// Загрузка с диска. Ошибка словами: чего нет или что повреждено.
pub fn load_models(model_dir: &Path) -> Result<tinyasr::Models, String> {
    let (asr, vad) = (unpack(&model_dir.join(ASR_FILE))?, unpack(&model_dir.join(VAD_FILE))?);
    tinyasr::Models::load(tinyasr::Files { asr: &asr, vad: &vad }).map_err(str::to_string)
}

/// Загруженная модель, пока она кому-то нужна: черновик и английские куски берут одну и ту же.
static LOADED: Mutex<Weak<tinyasr::Models>> = Mutex::new(Weak::new());

pub fn shared_models(model_dir: &Path) -> Result<Arc<tinyasr::Models>, String> {
    let mut loaded = LOADED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(models) = loaded.upgrade() {
        return Ok(models);
    }
    let models = Arc::new(load_models(model_dir)?);
    *loaded = Arc::downgrade(&models);
    Ok(models)
}

/// Папка скачанной и целой модели. `None`: её нет, всё идёт как без TinyASR.
pub async fn downloaded_dir() -> Option<PathBuf> {
    let models = commands::tinyasr_get_available_models().await.map_err(|e| log::warn!("TinyASR: {}", e)).ok()?;
    models.into_iter().find(|m| matches!(m.status, crate::parakeet_engine::ModelStatus::Available)).map(|m| m.path)
}

impl OnnxAsrModel for TinyasrModel {
    const LABEL: &'static str = "TinyASR";
    const SUBDIR: &'static str = "tinyasr";

    fn catalog() -> &'static [ModelSpec] {
        TINYASR_MODEL_SPECS
    }

    fn load(model_dir: &Path, _quantized: bool) -> Result<Self, String> {
        load_models(model_dir).map(TinyasrModel)
    }

    fn transcribe(&mut self, samples: Vec<f32>) -> Result<String, String> {
        transcribe(&self.0, &samples, "ru", &[])
    }
}

/// Готовый кусок речи целиком, на одном языке. `words`: «Частые слова», к ним модель склоняется.
pub fn transcribe(models: &tinyasr::Models, samples: &[f32], lang: &str, words: &[String]) -> Result<String, String> {
    let mut pass = tinyasr::Transcription::new(models, lang, tinyasr::DEFAULT_BEAM)?;
    let phrases: Vec<&str> = words.iter().map(String::as_str).collect();
    pass.set_context_phrases(&phrases, 0.0);
    pass.push(samples);
    pass.finish();
    Ok(join_words(pass.flatten().map(|w| (w.text, w.join))))
}

/// Слова в строку; `join`: пишется слитно с прежним.
pub fn join_words(words: impl Iterator<Item = (String, bool)>) -> String {
    let mut out = String::new();
    for (text, join) in words {
        if !out.is_empty() && !join {
            out.push(' ');
        }
        out.push_str(&text);
    }
    out
}

pub type TinyasrEngine = OnnxEngine<TinyasrModel>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_sources_are_pinned_and_checksummed() {
        let spec = &TINYASR_MODEL_SPECS[0];
        assert!(spec.source_base_url.contains("/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/"));
        assert!(spec.mirror_base_url.unwrap().contains("/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/"));
        for a in spec.artifacts {
            assert!(a.sha256.len() == 64 && a.sha256.chars().all(|c| c.is_ascii_hexdigit()), "{}", a.filename);
        }
    }

    #[test]
    fn broken_files_are_an_error_not_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load_models(dir.path()).is_err(), "файлов нет");
        std::fs::write(dir.path().join(ASR_FILE), b"not gzip").unwrap();
        std::fs::write(dir.path().join(VAD_FILE), b"not gzip").unwrap();
        assert!(load_models(dir.path()).is_err(), "не архив");
        for f in [ASR_FILE, VAD_FILE] {
            let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            std::io::Write::write_all(&mut gz, &[7u8; 4096]).unwrap();
            std::fs::write(dir.path().join(f), gz.finish().unwrap()).unwrap();
        }
        assert!(load_models(dir.path()).is_err(), "архив цел, внутри не модель");
    }

    #[test]
    fn words_are_joined_with_spaces() {
        let words = [("Привет", false), (",", true), ("мир", false)].map(|(t, j)| (t.to_string(), j));
        assert_eq!(join_words(words.into_iter()), "Привет, мир");
    }
}
