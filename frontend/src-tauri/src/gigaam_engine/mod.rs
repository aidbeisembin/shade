//! GigaAM v3 e2e RNNT: русское распознавание с пунктуацией и заглавными буквами.
//!
//! Движок тот же, что у Parakeet (`parakeet_engine::OnnxEngine`): загрузчик с докачкой и
//! проверкой SHA-256, обзор файлов, одна модель в памяти, загрузка и выгрузка по очереди.
//! Здесь только своя модель (`model.rs`: признаки, кодировщик, жадное RNN-T), каталог с
//! закреплённым источником и команды для интерфейса (`commands.rs`).
//!
//! Модель только для русского: язык не принимает, английские термины пишет хуже Whisper
//! (замер 29.11.2026, docs/case/decisions.md). Выбор движка по языку встреч: интерфейс.

pub mod commands;
pub mod model;

use crate::parakeet_engine::parakeet_engine::{ArtifactSpec, ModelSpec};
use crate::parakeet_engine::{OnnxAsrModel, OnnxEngine, QuantizationType};
pub use model::{GigaamError, GigaamModel};
use std::path::Path;

/// Имя модели в каталоге и в настройке движка (`transcript_settings.model`).
pub const GIGAAM_MODEL_NAME: &str = "gigaam-v3-e2e-rnnt";
/// Значение `transcript_settings.provider` для GigaAM.
pub const GIGAAM_PROVIDER: &str = "gigaam";

const GIGAAM_V3_E2E_RNNT_ARTIFACTS: &[ArtifactSpec] = &[
    ArtifactSpec {
        filename: model::ENCODER_FILE,
        exact_bytes: 224_570_477,
        sha256: "4e0e076a6076cd110277e529b8ac8f32cd5297f7fbebad5341ae8ddb7d00817b",
    },
    ArtifactSpec {
        filename: model::DECODER_FILE,
        exact_bytes: 1_159_170,
        sha256: "89014e134865615b91e037157e46e389b1271e6072460efc010ea08e61e23146",
    },
    ArtifactSpec {
        filename: model::JOINT_FILE,
        exact_bytes: 687_791,
        sha256: "ade116563dbf66e503b0994efab6b5861412743e52bf31c39fc3fffa3783d5d1",
    },
    ArtifactSpec {
        filename: model::VOCAB_FILE,
        exact_bytes: 13_354,
        sha256: "39abae20e692998290c574e606f11a9edef2902a1995463fcff63d1490cf22b7",
    },
    ArtifactSpec {
        filename: model::CONFIG_FILE,
        exact_bytes: 1_041,
        sha256: "d23270a1f327e365ebc4554b7ceee69ac12898e21092c18085151516aa58f91b",
    },
];

const GIGAAM_MODEL_SPECS: &[ModelSpec] = &[ModelSpec {
    name: GIGAAM_MODEL_NAME,
    size_mb: 226,
    quantization: QuantizationType::Int8,
    speed: "Fast, Russian only",
    description: "GigaAM v3 e2e RNNT: Russian with punctuation, int8",
    // ONNX-конвертация GigaAM v3 (тот же автор, что у файлов Parakeet), закреплённая на коммите.
    // Лицензия модели MIT (THIRD_PARTY_NOTICES.md).
    source_base_url: "https://huggingface.co/istupakov/gigaam-v3-onnx/resolve/322c3b29492673eb7d0b434bfa9dfb8653e34d02",
    mirror_base_url: None,
    artifacts: GIGAAM_V3_E2E_RNNT_ARTIFACTS,
}];

impl OnnxAsrModel for GigaamModel {
    const LABEL: &'static str = "GigaAM";
    const SUBDIR: &'static str = "gigaam";

    fn catalog() -> &'static [ModelSpec] {
        GIGAAM_MODEL_SPECS
    }

    fn load(model_dir: &Path, _quantized: bool) -> Result<Self, String> {
        GigaamModel::new(model_dir).map_err(|error| error.to_string())
    }

    fn transcribe(&mut self, samples: Vec<f32>) -> Result<String, String> {
        GigaamModel::transcribe(self, &samples).map_err(|error| error.to_string())
    }
}

/// Движок GigaAM: общий движок ONNX с моделью GigaAM.
pub type GigaamEngine = OnnxEngine<GigaamModel>;

#[cfg(test)]
mod tests;
