//! Команды и события TinyASR для интерфейса: те же, что у GigaAM, с приставкой `tinyasr-`
//! (`tinyasr-model-download-progress`, `-complete`, `-error`).

use super::TinyasrEngine;
use crate::parakeet_engine::parakeet_engine::{is_download_cancelled, CancelDownloadOutcome};
use crate::parakeet_engine::{DownloadProgress, ModelInfo, ModelStatus};
use std::sync::{Arc, Mutex};
use tauri::{command, AppHandle, Emitter, Runtime};

pub static TINYASR_ENGINE: Mutex<Option<Arc<TinyasrEngine>>> = Mutex::new(None);

/// Движок, если уже создан.
pub fn engine() -> Option<Arc<TinyasrEngine>> {
    TINYASR_ENGINE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().cloned()
}

/// Создаёт движок (папка `models/tinyasr`). Повторный вызов ничего не делает.
#[command]
pub async fn tinyasr_init() -> Result<(), String> {
    let mut guard = TINYASR_ENGINE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_some() {
        return Ok(());
    }
    let models_dir = crate::parakeet_engine::commands::get_models_directory();
    let engine = TinyasrEngine::new_with_models_dir(models_dir)
        .map_err(|e| format!("Failed to initialize TinyASR engine: {}", e))?;
    *guard = Some(Arc::new(engine));
    Ok(())
}

async fn initialized() -> Result<Arc<TinyasrEngine>, String> {
    tinyasr_init().await?;
    engine().ok_or_else(|| "TinyASR engine not initialized".to_string())
}

#[command]
pub async fn tinyasr_get_available_models() -> Result<Vec<ModelInfo>, String> {
    initialized()
        .await?
        .discover_models()
        .await
        .map_err(|e| format!("Failed to discover TinyASR models: {}", e))
}

/// Скачана ли модель целиком.
#[command]
pub async fn tinyasr_has_available_models() -> Result<bool, String> {
    Ok(tinyasr_get_available_models().await?.iter().any(|m| matches!(m.status, ModelStatus::Available)))
}

#[command]
pub async fn tinyasr_download_model<R: Runtime>(
    app_handle: AppHandle<R>,
    model_name: String,
) -> Result<(), String> {
    let engine = initialized().await?;

    let app_for_progress = app_handle.clone();
    let name_for_progress = model_name.clone();
    let progress_callback = Box::new(move |progress: DownloadProgress| {
        let _ = app_for_progress.emit(
            "tinyasr-model-download-progress",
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
        log::warn!("Failed to discover TinyASR models before download: {}", e);
    }

    match engine.download_model_detailed(&model_name, Some(progress_callback)).await {
        Ok(()) => {
            let _ = app_handle.emit(
                "tinyasr-model-download-complete",
                serde_json::json!({ "modelName": model_name }),
            );
            log::info!("TinyASR model download complete: {}", model_name);
            Ok(())
        }
        Err(error) if is_download_cancelled(&error) => {
            let _ = app_handle.emit(
                "tinyasr-model-download-progress",
                serde_json::json!({ "modelName": model_name, "progress": 0, "status": "cancelled" }),
            );
            log::info!("TinyASR download cancelled: {}", model_name);
            Ok(())
        }
        Err(error) => {
            let _ = app_handle.emit(
                "tinyasr-model-download-error",
                serde_json::json!({ "modelName": model_name, "error": error.to_string() }),
            );
            Err(format!("Failed to download TinyASR model: {}", error))
        }
    }
}

#[command]
pub async fn tinyasr_cancel_download(model_name: String) -> Result<CancelDownloadOutcome, String> {
    initialized()
        .await?
        .cancel_download(&model_name)
        .await
        .map_err(|error| format!("Failed to cancel TinyASR download: {}", error))
}

/// Удаляет повреждённую модель, чтобы скачать заново. Файлы модели не данные человека: это
/// копия из открытого источника, корзина для них не нужна.
#[command]
pub async fn tinyasr_delete_corrupted_model(model_name: String) -> Result<String, String> {
    let engine = initialized().await?;
    if let Err(e) = engine.discover_models().await {
        log::warn!("Failed to discover TinyASR models before delete: {}", e);
    }
    engine
        .delete_model(&model_name)
        .await
        .map_err(|e| format!("Failed to delete TinyASR model: {}", e))
}
