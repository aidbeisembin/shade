//! Команды и события GigaAM для интерфейса. Новые имена, существующие команды не меняются.
//!
//! События хода загрузки повторяют формат Parakeet (`parakeet-model-download-*`) с приставкой
//! `gigaam-`: `gigaam-model-download-progress` (modelName, progress, downloaded_mb, total_mb,
//! speed_mbps, status: downloading | completed | cancelled), `gigaam-model-download-complete`,
//! `gigaam-model-download-error` (modelName, error).

use super::{GigaamEngine, GIGAAM_MODEL_NAME};
use crate::parakeet_engine::parakeet_engine::{is_download_cancelled, CancelDownloadOutcome};
use crate::parakeet_engine::{DownloadProgress, ModelInfo, ModelStatus};
use std::sync::{Arc, Mutex};
use tauri::{command, AppHandle, Emitter, Runtime};

pub static GIGAAM_ENGINE: Mutex<Option<Arc<GigaamEngine>>> = Mutex::new(None);

/// Движок, если уже создан.
pub fn engine() -> Option<Arc<GigaamEngine>> {
    GIGAAM_ENGINE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().cloned()
}

/// Создаёт движок (папка `models/gigaam` рядом с моделями Parakeet). Повторный вызов ничего не делает.
#[command]
pub async fn gigaam_init() -> Result<(), String> {
    let mut guard = GIGAAM_ENGINE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_some() {
        return Ok(());
    }
    let models_dir = crate::parakeet_engine::commands::get_models_directory();
    let engine = GigaamEngine::new_with_models_dir(models_dir)
        .map_err(|e| format!("Failed to initialize GigaAM engine: {}", e))?;
    *guard = Some(Arc::new(engine));
    Ok(())
}

async fn initialized() -> Result<Arc<GigaamEngine>, String> {
    gigaam_init().await?;
    engine().ok_or_else(|| "GigaAM engine not initialized".to_string())
}

#[command]
pub async fn gigaam_get_available_models() -> Result<Vec<ModelInfo>, String> {
    initialized()
        .await?
        .discover_models()
        .await
        .map_err(|e| format!("Failed to discover GigaAM models: {}", e))
}

/// Можно ли начинать запись при выбранной GigaAM (таблица команд интерфейса,
/// `lib/transcription-model-readiness.ts`). Да, если GigaAM скачана, и да, если её нет, но
/// скачана TinyASR (язык встреч русский или английский), Whisper или Parakeet: запись тогда идёт на нём, о замене говорит событие
/// `transcription-engine-fallback` (audio/transcription/engine.rs). Нет: ни одной модели,
/// интерфейс ведёт к загрузке.
#[command]
pub async fn gigaam_has_available_models() -> Result<bool, String> {
    let models = gigaam_get_available_models().await?;
    let language = crate::get_language_preference_internal();
    let gigaam = crate::tinyasr_engine::light::can_replace(language.as_deref()).await || models.iter().any(|m| matches!(m.status, ModelStatus::Available));
    Ok(recording_possible(gigaam, || async {
        let _ = crate::whisper_engine::commands::whisper_init().await;
        crate::whisper_engine::commands::whisper_is_downloaded().await.unwrap_or(false)
    }, || async {
        let _ = crate::parakeet_engine::commands::parakeet_init().await;
        crate::parakeet_engine::commands::parakeet_has_available_models().await.unwrap_or(false)
    })
    .await)
}

/// Запасные движки проверяются, только если GigaAM нет.
pub async fn recording_possible<W, P, WF, PF>(gigaam: bool, whisper: W, parakeet: P) -> bool
where
    W: FnOnce() -> WF,
    P: FnOnce() -> PF,
    WF: std::future::Future<Output = bool>,
    PF: std::future::Future<Output = bool>,
{
    gigaam || whisper().await || parakeet().await
}

/// Почему GigaAM не готова. `kind()` уходит в интерфейс (тексты по нему в strings.ts),
/// `Display` в журнал и в подробности ошибки.
#[derive(Debug, Clone, PartialEq)]
pub enum GigaamNotReady {
    NotDownloaded,
    Downloading,
    Damaged,
    LoadFailed(String),
}

impl GigaamNotReady {
    pub fn kind(&self) -> &'static str {
        match self {
            GigaamNotReady::NotDownloaded => "missing",
            GigaamNotReady::Downloading => "downloading",
            GigaamNotReady::Damaged => "damaged",
            GigaamNotReady::LoadFailed(_) => "load_failed",
        }
    }

    /// Состояние модели на диске в причину; `None`: модель скачана и цела.
    pub fn from_status(status: &ModelStatus) -> Option<Self> {
        match status {
            ModelStatus::Available => None,
            ModelStatus::Missing => Some(GigaamNotReady::NotDownloaded),
            ModelStatus::Downloading { .. } => Some(GigaamNotReady::Downloading),
            ModelStatus::Corrupted { .. } => Some(GigaamNotReady::Damaged),
            ModelStatus::Error(error) => Some(GigaamNotReady::LoadFailed(error.clone())),
        }
    }
}

impl std::fmt::Display for GigaamNotReady {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GigaamNotReady::NotDownloaded => write!(f, "GigaAM model is not downloaded."),
            GigaamNotReady::Downloading => write!(f, "GigaAM model is still downloading."),
            GigaamNotReady::Damaged => write!(f, "GigaAM model files are damaged, download the model again."),
            GigaamNotReady::LoadFailed(error) => write!(f, "GigaAM model could not be loaded: {}.", error),
        }
    }
}

/// Проверка перед записью и пакетной задачей: модель скачана, цела и загружена в память.
/// Ошибка называет причину; на какой движок перейти, решает вызывающий.
pub async fn gigaam_validate_model_ready() -> Result<String, GigaamNotReady> {
    let engine = initialized().await.map_err(GigaamNotReady::LoadFailed)?;
    if engine.is_model_loaded().await {
        if let Some(current) = engine.get_current_model().await {
            return Ok(current);
        }
    }
    let models = engine
        .discover_models()
        .await
        .map_err(|e| GigaamNotReady::LoadFailed(format!("model discovery failed: {}", e)))?;
    let model = models
        .iter()
        .find(|m| m.name == GIGAAM_MODEL_NAME)
        .ok_or(GigaamNotReady::NotDownloaded)?;
    if let Some(problem) = GigaamNotReady::from_status(&model.status) {
        return Err(problem);
    }
    engine
        .load_model(GIGAAM_MODEL_NAME)
        .await
        .map_err(|e| GigaamNotReady::LoadFailed(e.to_string()))?;
    Ok(GIGAAM_MODEL_NAME.to_string())
}

#[command]
pub async fn gigaam_download_model<R: Runtime>(
    app_handle: AppHandle<R>,
    model_name: String,
) -> Result<(), String> {
    let engine = initialized().await?;

    let app_for_progress = app_handle.clone();
    let name_for_progress = model_name.clone();
    let progress_callback = Box::new(move |progress: DownloadProgress| {
        let _ = app_for_progress.emit(
            "gigaam-model-download-progress",
            serde_json::json!({
                "modelName": name_for_progress,
                "progress": progress.percent,
                "downloaded_bytes": progress.downloaded_bytes,
                "total_bytes": progress.total_bytes,
                "downloaded_mb": progress.downloaded_mb,
                "total_mb": progress.total_mb,
                "speed_mbps": progress.speed_mbps,
                "status": if progress.percent == 100 { "completed" } else { "downloading" }
            }),
        );
    });

    if let Err(e) = engine.discover_models().await {
        log::warn!("Failed to discover GigaAM models before download: {}", e);
    }

    match engine.download_model_detailed(&model_name, Some(progress_callback)).await {
        Ok(()) => {
            let _ = app_handle.emit(
                "gigaam-model-download-complete",
                serde_json::json!({ "modelName": model_name }),
            );
            log::info!("GigaAM model download complete: {}", model_name);
            Ok(())
        }
        Err(error) if is_download_cancelled(&error) => {
            let _ = app_handle.emit(
                "gigaam-model-download-progress",
                serde_json::json!({ "modelName": model_name, "progress": 0, "status": "cancelled" }),
            );
            log::info!("GigaAM download cancelled: {}", model_name);
            Ok(())
        }
        Err(error) => {
            let _ = app_handle.emit(
                "gigaam-model-download-error",
                serde_json::json!({ "modelName": model_name, "error": error.to_string() }),
            );
            Err(format!("Failed to download GigaAM model: {}", error))
        }
    }
}

#[command]
pub async fn gigaam_cancel_download(model_name: String) -> Result<CancelDownloadOutcome, String> {
    initialized()
        .await?
        .cancel_download(&model_name)
        .await
        .map_err(|error| format!("Failed to cancel GigaAM download: {}", error))
}

/// Удаляет повреждённую модель, чтобы скачать заново. Файлы модели не данные человека: это
/// копия с Hugging Face, корзина для них не нужна.
#[command]
pub async fn gigaam_delete_corrupted_model(model_name: String) -> Result<String, String> {
    let engine = initialized().await?;
    if let Err(e) = engine.discover_models().await {
        log::warn!("Failed to discover GigaAM models before delete: {}", e);
    }
    engine
        .delete_model(&model_name)
        .await
        .map_err(|e| format!("Failed to delete GigaAM model: {}", e))
}
