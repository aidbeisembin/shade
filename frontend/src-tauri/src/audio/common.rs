use crate::api::TranscriptSegment;
use crate::audio::transcription::engine::EngineKind;
use anyhow::Result;
use log::{debug, info};
use once_cell::sync::Lazy;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};
use uuid::Uuid;

static ENGINE_LIFECYCLE_LOCK: Lazy<Arc<AsyncMutex<()>>> =
    Lazy::new(|| Arc::new(AsyncMutex::new(())));

pub(crate) async fn acquire_engine_lifecycle_lock() -> OwnedMutexGuard<()> {
    ENGINE_LIFECYCLE_LOCK.clone().lock_owned().await
}

/// Unload the transcription engine after a batch job (import or retranscription).
/// Skips unloading if a live recording is currently in progress, since recording
/// uses the same global engine instances.
pub(crate) async fn unload_engine_after_batch(kind: EngineKind) {
    let _engine_lifecycle_guard = acquire_engine_lifecycle_lock().await;

    if crate::audio::recording_commands::is_recording().await {
        log::info!("Skipping model unload after batch: recording in progress");
        return;
    }
    unload_engine(kind).await;
    // Определитель языка поднимали английские куски (tinyasr_engine/english.rs)
    if matches!(kind, EngineKind::Gigaam | EngineKind::Tinyasr) {
        crate::whisper_engine::lang_guard::release();
    }
}

/// Выгружает модель движка из памяти (Whisper, Parakeet, GigaAM одинаково): после записи и
/// после пакетной задачи модель распознавания не держится рядом с моделью итогов.
pub(crate) async fn unload_engine(kind: EngineKind) {
    let unloaded = match kind {
        EngineKind::Parakeet => {
            let engine = crate::parakeet_engine::commands::PARAKEET_ENGINE
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .cloned();
            match engine {
                Some(e) => e.unload_model().await,
                None => false,
            }
        }
        EngineKind::Gigaam => match crate::gigaam_engine::commands::engine() {
            Some(e) => e.unload_model().await,
            None => false,
        },
        EngineKind::Tinyasr => crate::tinyasr_engine::light::unload(),
        EngineKind::Whisper => {
            let engine = crate::whisper_engine::commands::WHISPER_ENGINE
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                .cloned();
            match engine {
                Some(e) => e.unload_model().await,
                None => false,
            }
        }
    };
    log::info!("{:?} model unload: {}", kind, if unloaded { "done" } else { "nothing was loaded" });
}

/// Модель нужна кому-то ещё: идёт запись (второй старт отклонён) или пакетная задача,
/// которая выгрузит модель сама.
fn model_is_in_use(recording: bool, batch: bool) -> bool {
    recording || batch
}

/// Старт записи не удался: модель могла уже загрузиться (она грузится одновременно со звуком),
/// и до следующей записи её никто не выгрузит. Замок движка: новый старт либо уже закончился
/// (тогда идёт запись и модель не трогаем), либо начнётся после выгрузки и загрузит её снова.
pub(crate) async fn unload_after_failed_start() {
    use crate::audio::transcription::engine::{clear_live_engine_kind, live_engine_kind};
    let _engine_lifecycle_guard = acquire_engine_lifecycle_lock().await;

    let recording = crate::audio::recording_commands::is_recording().await;
    let batch = crate::audio::import::is_import_in_progress()
        || crate::audio::retranscription::is_retranscription_in_progress();
    if model_is_in_use(recording, batch) {
        log::info!("Failed start: model kept (recording: {recording}, batch: {batch})");
        return;
    }
    let Some(kind) = live_engine_kind() else { return };
    unload_engine(kind).await;
    clear_live_engine_kind();
}

/// Модель, чей русский текст дополняют английские фразы: GigaAM или «Лёгкая». `None`: другой движок.
pub(crate) async fn main_for_batch(kind: EngineKind) -> Result<Option<crate::tinyasr_engine::english::Main>> {
    use crate::tinyasr_engine::english::Main;
    Ok(match kind {
        EngineKind::Gigaam => Some(Main::Gigaam(get_or_init_gigaam_for_batch().await?)),
        EngineKind::Tinyasr => Some(Main::Tinyasr(crate::tinyasr_engine::light::for_batch().await?)),
        _ => None,
    })
}

/// GigaAM для «Распознать заново» и импорта: скачана, цела, загружена. Иначе ошибка с причиной,
/// и пакетная задача ничего не меняет (прежний текст остаётся).
/// Не скачана или повреждена: `model-missing:<имя>` (как у Whisper), окно «Распознать заново»
/// предлагает скачать. Прежний текст встречи при этом не трогается.
pub(crate) async fn get_or_init_gigaam_for_batch() -> Result<Arc<crate::gigaam_engine::GigaamEngine>> {
    use crate::gigaam_engine::commands::GigaamNotReady;
    crate::gigaam_engine::commands::gigaam_validate_model_ready()
        .await
        .map_err(|e| match e {
            GigaamNotReady::NotDownloaded | GigaamNotReady::Damaged | GigaamNotReady::Downloading => anyhow::anyhow!(
                "{}{} ({})",
                crate::audio::retranscription::MODEL_MISSING_PREFIX,
                crate::gigaam_engine::GIGAAM_MODEL_NAME,
                e
            ),
            other => anyhow::anyhow!("{}", other),
        })?;
    crate::gigaam_engine::commands::engine().ok_or_else(|| anyhow::anyhow!("GigaAM engine not initialized"))
}

/// Create transcript segments from transcription results.
/// Each tuple is (text, start_ms, end_ms) from VAD timestamps.
pub(crate) fn create_transcript_segments(transcripts: &[(String, f64, f64)]) -> Vec<TranscriptSegment> {
    transcripts
        .iter()
        .map(|(text, start_ms, end_ms)| {
            let start_seconds = start_ms / 1000.0;
            let end_seconds = end_ms / 1000.0;
            let duration = end_seconds - start_seconds;

            TranscriptSegment {
                id: format!("transcript-{}", Uuid::new_v4()),
                text: text.trim().to_string(),
                timestamp: chrono::Utc::now().to_rfc3339(),
                audio_start_time: Some(start_seconds),
                audio_end_time: Some(end_seconds),
                duration: Some(duration),
            }
        })
        .collect()
}

/// Write transcripts.json to a meeting folder (atomic write with temp file)
pub(crate) fn write_transcripts_json(folder: &Path, segments: &[TranscriptSegment]) -> Result<()> {
    let transcript_path = folder.join("transcripts.json");
    let temp_path = folder.join(".transcripts.json.tmp");

    let json = serde_json::json!({
        "version": "1.0",
        "last_updated": chrono::Utc::now().to_rfc3339(),
        "total_segments": segments.len(),
        "segments": segments.iter().enumerate().map(|(i, s)| {
            serde_json::json!({
                "id": s.id,
                "text": s.text,
                "timestamp": s.timestamp,
                "audio_start_time": s.audio_start_time,
                "audio_end_time": s.audio_end_time,
                "duration": s.duration,
                "sequence_id": i
            })
        }).collect::<Vec<_>>()
    });

    let json_string = serde_json::to_string_pretty(&json)?;
    std::fs::write(&temp_path, &json_string)?;
    std::fs::rename(&temp_path, &transcript_path)?;

    info!(
        "Wrote transcripts.json with {} segments to {}",
        segments.len(),
        transcript_path.display()
    );
    Ok(())
}

/// Split a long speech segment at the lowest-energy (silence) point near the target size.
///
/// Scans for 100ms windows with minimal RMS energy within +/-3 seconds of each target
/// split point. If no clear silence is found, falls back to a 1-second overlap split
/// to avoid cutting words at boundaries.
pub(crate) fn split_segment_at_silence(
    segment: &crate::audio::vad::SpeechSegment,
    max_samples: usize,
) -> Vec<crate::audio::vad::SpeechSegment> {
    const SAMPLE_RATE: usize = 16000;
    // 100ms window for energy measurement (1600 samples at 16kHz)
    const ENERGY_WINDOW: usize = SAMPLE_RATE / 10;
    // Search +/-3 seconds around the target split point
    const SEARCH_RADIUS: usize = SAMPLE_RATE * 3;
    // RMS threshold below which we consider a window "silent"
    const SILENCE_RMS_THRESHOLD: f32 = 0.02;
    // Overlap to use when no silence boundary is found (1 second)
    const FALLBACK_OVERLAP: usize = SAMPLE_RATE;

    let total = segment.samples.len();
    if total <= max_samples {
        return vec![segment.clone()];
    }

    let ms_per_sample = (segment.end_timestamp_ms - segment.start_timestamp_ms)
        / segment.samples.len() as f64;
    let mut result = Vec::new();
    let mut pos = 0usize;

    while pos < total {
        let remaining = total - pos;
        if remaining <= max_samples {
            // Last chunk - take everything remaining
            let chunk_samples = segment.samples[pos..].to_vec();
            let chunk_start_ms = segment.start_timestamp_ms + (pos as f64 * ms_per_sample);
            let chunk_end_ms = segment.end_timestamp_ms;
            result.push(crate::audio::vad::SpeechSegment {
                samples: chunk_samples,
                start_timestamp_ms: chunk_start_ms,
                end_timestamp_ms: chunk_end_ms,
                confidence: segment.confidence,
            });
            break;
        }

        // Target split point
        let target = pos + max_samples;

        // Search window: [target - SEARCH_RADIUS, target + SEARCH_RADIUS]
        let search_start = target.saturating_sub(SEARCH_RADIUS).max(pos + SAMPLE_RATE);
        let search_end = (target + SEARCH_RADIUS).min(total.saturating_sub(ENERGY_WINDOW));

        // Find the lowest-energy 100ms window in the search range
        let mut best_split = target.min(total); // fallback: exact target
        let mut best_rms = f32::MAX;

        if search_start + ENERGY_WINDOW <= search_end {
            let mut idx = search_start;
            while idx + ENERGY_WINDOW <= search_end {
                let window = &segment.samples[idx..idx + ENERGY_WINDOW];
                let rms = (window.iter().map(|s| s * s).sum::<f32>() / ENERGY_WINDOW as f32).sqrt();
                if rms < best_rms {
                    best_rms = rms;
                    best_split = idx + ENERGY_WINDOW / 2; // split at center of quiet window
                }
                // Step by 10ms (160 samples) for efficiency
                idx += SAMPLE_RATE / 100;
            }
        }

        let split_at = best_split;
        if best_rms <= SILENCE_RMS_THRESHOLD {
            debug!(
                "Splitting at silence boundary: sample {} (RMS={:.4})",
                split_at, best_rms
            );
        } else {
            debug!(
                "No silence found near target (best RMS={:.4}), splitting with overlap at sample {}",
                best_rms, split_at
            );
        }

        // Determine the actual end of this chunk (with overlap if no silence)
        let chunk_end = if best_rms > SILENCE_RMS_THRESHOLD {
            (split_at + FALLBACK_OVERLAP).min(total)
        } else {
            split_at
        };

        let chunk_samples = segment.samples[pos..chunk_end].to_vec();
        let chunk_start_ms = segment.start_timestamp_ms + (pos as f64 * ms_per_sample);
        let chunk_end_ms = segment.start_timestamp_ms + (chunk_end as f64 * ms_per_sample);

        result.push(crate::audio::vad::SpeechSegment {
            samples: chunk_samples,
            start_timestamp_ms: chunk_start_ms,
            end_timestamp_ms: chunk_end_ms,
            confidence: segment.confidence,
        });

        // Advance position to where the current chunk actually ends
        // to avoid transcribing the overlap region twice
        pos = chunk_end;
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_engine_lifecycle_lock_serializes_acquirers() {
        let guard = acquire_engine_lifecycle_lock().await;
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (acquired_tx, mut acquired_rx) = tokio::sync::oneshot::channel();
        let waiter = tokio::spawn(async {
            started_tx.send(()).unwrap();
            let _guard = acquire_engine_lifecycle_lock().await;
            acquired_tx.send(()).unwrap();
        });

        started_rx.await.unwrap();
        assert!(acquired_rx.try_recv().is_err());
        drop(guard);

        acquired_rx.await.unwrap();
        waiter.await.unwrap();
    }

    #[test]
    fn failed_start_keeps_a_model_someone_else_uses() {
        assert!(!model_is_in_use(false, false), "nobody uses it: unload");
        assert!(model_is_in_use(true, false), "refused because a recording is running");
        assert!(model_is_in_use(false, true), "import or retranscription is running");
        assert!(model_is_in_use(true, true));
    }

    /// Настоящая модель: `SHADE_GUARD_MODELS_DIR` (папка с `ggml-tiny.bin`), без неё пропуск.
    #[tokio::test]
    async fn failed_start_unloads_the_loaded_model() {
        use crate::audio::transcription::engine::{live_engine_kind, set_live_engine_kind};
        use crate::whisper_engine::{commands::WHISPER_ENGINE, WhisperEngine};
        let Ok(dir) = std::env::var("SHADE_GUARD_MODELS_DIR") else {
            assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_GUARD_MODELS_DIR is required");
            eprintln!("skipped: SHADE_GUARD_MODELS_DIR is not set");
            return;
        };
        let engine = Arc::new(WhisperEngine::new_with_models_dir(Some(dir.into())).unwrap());
        engine.discover_models().await.unwrap();
        engine.load_model("tiny").await.unwrap();
        *WHISPER_ENGINE.lock().unwrap() = Some(engine.clone());
        set_live_engine_kind(Some(EngineKind::Whisper));

        unload_after_failed_start().await;

        assert!(!engine.is_model_loaded().await, "the model stays in memory after a failed start");
        assert_eq!(live_engine_kind(), None);
        *WHISPER_ENGINE.lock().unwrap() = None;
    }
}
