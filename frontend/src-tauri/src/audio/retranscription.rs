// Retranscription module - allows re-processing stored audio with different settings

use crate::audio::decoder::decode_audio_file;
use crate::audio::vad::get_speech_chunks_with_progress;
use super::common::{create_transcript_segments, split_segment_at_silence, write_transcripts_json};
use super::constants::AUDIO_EXTENSIONS;
use crate::audio::transcript_quality::{finalize_text, MeetingLang};
use crate::config::{DEFAULT_WHISPER_MODEL, DEFAULT_PARAKEET_MODEL};
use crate::parakeet_engine::ParakeetEngine;
use crate::state::AppState;
use crate::whisper_engine::WhisperEngine;
use anyhow::{anyhow, Result};
use log::{debug, error, info, warn};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Global flag to track if retranscription is in progress
static RETRANSCRIPTION_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

/// Global flag to signal cancellation
static RETRANSCRIPTION_CANCELLED: AtomicBool = AtomicBool::new(false);

/// RAII guard for RETRANSCRIPTION_IN_PROGRESS flag
/// Ensures flag is cleared even if retranscription panics or returns early
struct RetranscriptionGuard;

impl RetranscriptionGuard {
    /// Create guard and set flag atomically
    fn acquire() -> Result<Self, String> {
        if RETRANSCRIPTION_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("Retranscription already in progress".to_string());
        }
        Ok(RetranscriptionGuard)
    }
}

impl Drop for RetranscriptionGuard {
    fn drop(&mut self) {
        RETRANSCRIPTION_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

/// VAD redemption time in milliseconds - bridges natural pauses in speech
/// Batch processing needs longer redemption (2000ms) than the live pipeline
/// (500ms) because the entire file is processed at once by VAD with no
/// latency requirement, and short redemption fragments speech at every
/// natural sentence/topic pause (500ms-2s)
const VAD_REDEMPTION_TIME_MS: u32 = 2000;

/// Начало текста ошибки, когда нужная модель не скачана: `model-missing:<имя модели>`.
/// Интерфейс по этому коду показывает «Скачать модель», а не английский текст ядра.
pub const MODEL_MISSING_PREFIX: &str = "model-missing:";

/// Progress update emitted during retranscription
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RetranscriptionProgress {
    pub meeting_id: String,
    pub stage: String, // "decoding", "transcribing", "saving"
    pub progress_percentage: u32,
    pub message: String,
}

/// Result of retranscription
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RetranscriptionResult {
    pub meeting_id: String,
    pub segments_count: usize,
    pub duration_seconds: f64,
    pub language: Option<String>,
}

/// Error during retranscription
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RetranscriptionError {
    pub meeting_id: String,
    pub error: String,
}

/// Остановили ли распознавание (проверяется между этапами, до записи в базу).
fn ensure_not_cancelled() -> Result<()> {
    check_cancel(RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst))
}

fn check_cancel(cancelled: bool) -> Result<()> {
    if cancelled {
        return Err(anyhow!("Retranscription cancelled"));
    }
    Ok(())
}

/// Check if retranscription is currently in progress
pub fn is_retranscription_in_progress() -> bool {
    RETRANSCRIPTION_IN_PROGRESS.load(Ordering::SeqCst)
}

/// Cancel ongoing retranscription
pub fn cancel_retranscription() {
    RETRANSCRIPTION_CANCELLED.store(true, Ordering::SeqCst);
}

/// Start retranscription of a meeting's audio
pub async fn start_retranscription<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
    meeting_folder_path: String,
    language: Option<String>,
    model: Option<String>,
    provider: Option<String>,
) -> Result<RetranscriptionResult> {
    // Acquire guard - ensures flag is cleared even on panic/early return
    let _guard = RetranscriptionGuard::acquire().map_err(|e| anyhow!(e))?;

    // Reset cancellation flag
    RETRANSCRIPTION_CANCELLED.store(false, Ordering::SeqCst);

    let engine_kind = crate::audio::transcription::engine::EngineKind::from_provider(provider.as_deref().unwrap_or(""));
    let result = run_retranscription(app.clone(), meeting_id.clone(), meeting_folder_path, language, model, provider).await;

    // Unload the engine after the batch job (success, failure, or cancellation)
    super::common::unload_engine_after_batch(engine_kind).await;

    // Guard will automatically clear flag on drop
    // No need for manual: RETRANSCRIPTION_IN_PROGRESS.store(false, Ordering::SeqCst);

    match &result {
        Ok(res) => {
            let _ = app.emit(
                "retranscription-complete",
                serde_json::json!({
                    "meeting_id": res.meeting_id,
                    "segments_count": res.segments_count,
                    "duration_seconds": res.duration_seconds,
                    "language": res.language
                }),
            );
        }
        Err(e) => {
            let _ = app.emit(
                "retranscription-error",
                RetranscriptionError {
                    meeting_id: meeting_id.clone(),
                    error: e.to_string(),
                },
            );
        }
    }

    result
}

/// Find audio file in meeting folder
/// Tries common names first, then scans for any file with an audio extension
fn find_audio_file(folder: &Path) -> Result<PathBuf> {
    let candidates = [
        "audio.mp4", "audio.m4a", "audio.wav", "audio.mp3",
        "audio.flac", "audio.ogg", "recording.mp4",
        "audio.mkv", "audio.webm", "audio.wma",
    ];

    for name in candidates {
        let path = folder.join(name);
        if path.exists() {
            return Ok(path);
        }
    }

    // Fallback: scan folder for any file with an audio extension
    if let Ok(entries) = std::fs::read_dir(folder) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Some(ext) = path.extension() {
                let ext = ext.to_string_lossy().to_lowercase();
                if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
                    return Ok(path);
                }
            }
        }
    }

    Err(anyhow!("No audio file found in: {}", folder.display()))
}

/// Internal function to run retranscription
async fn run_retranscription<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
    meeting_folder_path: String,
    language: Option<String>,
    model: Option<String>,
    provider: Option<String>,
) -> Result<RetranscriptionResult> {
    let folder_path = PathBuf::from(&meeting_folder_path);
    let audio_path = find_audio_file(&folder_path)?;

    // Determine which provider to use (default to whisper)
    let engine_kind = crate::audio::transcription::engine::EngineKind::from_provider(provider.as_deref().unwrap_or(""));
    let use_parakeet = engine_kind == crate::audio::transcription::engine::EngineKind::Parakeet;
    let use_gigaam = engine_kind == crate::audio::transcription::engine::EngineKind::Gigaam;

    info!(
        "Starting retranscription for meeting {} with language {:?}, model {:?}, provider {:?}",
        meeting_id, language, model, provider
    );

    // Emit progress: decoding
    emit_progress(&app, &meeting_id, "decoding", 5, "Decoding audio file...");

    // Check for cancellation
    if RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst) {
        return Err(anyhow!("Retranscription cancelled"));
    }

    // Decode the audio file (CPU-intensive, run in blocking task)
    let path_for_decode = audio_path.clone();
    let decoded = tokio::task::spawn_blocking(move || {
        decode_audio_file(&path_for_decode)
    })
    .await
    .map_err(|e| anyhow!("Decode task panicked: {}", e))??;
    let duration_seconds = decoded.duration_seconds;

    info!(
        "Decoded audio: {:.2}s, {}Hz, {} channels",
        duration_seconds, decoded.sample_rate, decoded.channels
    );

    emit_progress(&app, &meeting_id, "decoding", 15, "Converting audio format...");

    // Check for cancellation
    if RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst) {
        return Err(anyhow!("Retranscription cancelled"));
    }

    // Convert to 16kHz mono format (CPU-intensive, run in blocking task)
    let audio_samples = tokio::task::spawn_blocking(move || {
        decoded.to_whisper_format()
    })
    .await
    .map_err(|e| anyhow!("Resample task panicked: {}", e))?;
    info!("Converted to 16kHz mono format: {} samples", audio_samples.len());

    emit_progress(&app, &meeting_id, "vad", 20, "Detecting speech segments...");

    // Check for cancellation
    if RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst) {
        return Err(anyhow!("Retranscription cancelled"));
    }

    // Use VAD to find natural speech boundaries (same approach as live transcription)
    // IMPORTANT: Run VAD in a blocking task to avoid blocking the async runtime
    // For large files (35+ minutes), VAD processing can take several minutes
    let app_for_vad = app.clone();
    let meeting_id_for_vad = meeting_id.clone();

    let speech_segments = tokio::task::spawn_blocking(move || {
        get_speech_chunks_with_progress(
            &audio_samples,
            VAD_REDEMPTION_TIME_MS,
            |vad_progress, segments_found| {
                // Map VAD progress (0-100) to overall progress (20-25)
                let overall_progress = 20 + (vad_progress as f32 * 0.05) as u32;
                emit_progress(
                    &app_for_vad,
                    &meeting_id_for_vad,
                    "vad",
                    overall_progress,
                    &format!("Detecting speech segments... {}% ({} found)", vad_progress, segments_found),
                );

                // Return false to cancel if cancellation requested
                !RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst)
            },
        )
    })
    .await
    .map_err(|e| anyhow!("VAD task panicked: {}", e))?
    .map_err(|e| anyhow!("VAD processing failed: {}", e))?;

    let total_segments = speech_segments.len();
    info!("VAD detected {} speech segments (redemption_time={}ms)", total_segments, VAD_REDEMPTION_TIME_MS);

    // Diagnostic: log segment duration distribution
    if !speech_segments.is_empty() {
        let durations_ms: Vec<f64> = speech_segments.iter()
            .map(|s| s.end_timestamp_ms - s.start_timestamp_ms)
            .collect();
        let total_speech_ms: f64 = durations_ms.iter().sum();
        let avg_duration = total_speech_ms / durations_ms.len() as f64;
        let min_duration = durations_ms.iter().cloned().fold(f64::INFINITY, f64::min);
        let max_duration = durations_ms.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        info!(
            "VAD segment stats: avg={:.0}ms, min={:.0}ms, max={:.0}ms, total_speech={:.1}s/{:.1}s ({:.0}%)",
            avg_duration, min_duration, max_duration,
            total_speech_ms / 1000.0, duration_seconds,
            (total_speech_ms / 1000.0 / duration_seconds) * 100.0
        );
        // Log first 10 segments for detailed inspection
        for (i, seg) in speech_segments.iter().take(10).enumerate() {
            let dur = seg.end_timestamp_ms - seg.start_timestamp_ms;
            debug!("  Segment {}: {:.0}ms-{:.0}ms ({:.0}ms, {} samples)",
                i, seg.start_timestamp_ms, seg.end_timestamp_ms, dur, seg.samples.len());
        }
        if total_segments > 10 {
            debug!("  ... and {} more segments", total_segments - 10);
        }
    }

    if total_segments == 0 {
        warn!("No speech detected in audio");
        return Err(anyhow!("No speech detected in audio file"));
    }

    // Язык встречи и словарь (Shade): язык из вызова, иначе из настройки на сейчас
    let language_pref: Option<String> = language.clone().or_else(crate::get_language_setting_now);
    let meeting_lang = MeetingLang::from_pref(language_pref.as_deref());
    // Whisper получает значение настройки как есть (`ru`, `en`, `auto`, `auto-translate`, код языка);
    // `ru-en` движок разбирает сам и строит подсказку «Частых слов» под язык куска
    let whisper_language = language_pref.clone();
    let vocabulary = crate::get_vocabulary_setting_now();
    info!(
        "Retranscription: language {:?}, vocabulary terms {}, provider {}",
        whisper_language,
        vocabulary.len(),
        engine_kind.provider()
    );

    emit_progress(&app, &meeting_id, "transcribing", 25, "Loading transcription engine...");

    // Initialize the appropriate engine once (not per-segment)
    let whisper_engine = if !use_parakeet && !use_gigaam {
        Some(get_or_init_whisper(&app, model.as_deref()).await?)
    } else {
        None
    };
    let gigaam_engine = if use_gigaam {
        Some(super::common::get_or_init_gigaam_for_batch().await?)
    } else {
        None
    };
    let english = if use_gigaam { crate::tinyasr_engine::english::English::new().await } else { None };
    let parakeet_engine = if use_parakeet {
        Some(get_or_init_parakeet(&app, model.as_deref()).await?)
    } else {
        None
    };

    // Split very long segments at silence boundaries for better transcription quality.
    // Hard cuts at arbitrary sample positions lose words at boundaries. Instead, scan
    // for the lowest-energy window near the target split point and cut there.
    const MAX_SEGMENT_SAMPLES: usize = 25 * 16000; // 25 seconds at 16kHz

    let mut processable_segments: Vec<crate::audio::vad::SpeechSegment> = Vec::new();
    for segment in &speech_segments {
        if segment.samples.len() > MAX_SEGMENT_SAMPLES {
            debug!(
                "Splitting large segment ({:.0}ms, {} samples) at silence boundaries",
                segment.end_timestamp_ms - segment.start_timestamp_ms,
                segment.samples.len()
            );

            let sub_segments = split_segment_at_silence(segment, MAX_SEGMENT_SAMPLES);
            debug!("Split into {} sub-segments", sub_segments.len());
            processable_segments.extend(sub_segments);
        } else {
            processable_segments.push(segment.clone());
        }
    }

    let processable_count = processable_segments.len();
    info!("Processing {} segments (after splitting)", processable_count);

    // Process each speech segment with progress updates
    let mut all_transcripts: Vec<(String, f64, f64)> = Vec::new(); // (text, start_ms, end_ms)
    let mut total_confidence = 0.0f32;
    let mut dropped_by_filter = 0usize;

    for (i, segment) in processable_segments.iter().enumerate() {
        // Check for cancellation before each segment
        if RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst) {
            return Err(anyhow!("Retranscription cancelled"));
        }

        // Calculate progress (25% to 80% range for transcription)
        let progress = 25 + ((i as f32 / processable_count as f32) * 55.0) as u32;
        let segment_duration_sec = (segment.end_timestamp_ms - segment.start_timestamp_ms) / 1000.0;
        emit_progress(
            &app,
            &meeting_id,
            "transcribing",
            progress,
            &format!(
                "Transcribing segment {} of {} ({:.1}s)...",
                i + 1,
                processable_count,
                segment_duration_sec
            ),
        );

        // Skip very short segments (< 100ms of audio = 1600 samples at 16kHz)
        if segment.samples.len() < 1600 {
            debug!("Skipping short segment {} with {} samples", i, segment.samples.len());
            continue;
        }

        // Transcribe this segment
        let mut has_english = false;
        let (text, conf) = if let Some(engine) = gigaam_engine.as_ref() {
            // Английские фразы на русской модели пишет TinyASR, как и во время записи
            let heard = crate::tinyasr_engine::english::transcribe(engine, english.as_ref(), segment.samples.clone(), vocabulary.clone())
                .await
                .map_err(|e| anyhow!("GigaAM transcription failed on segment {}: {}", i, e))?;
            has_english = heard.english;
            (heard.text, 0.9f32)
        } else if use_parakeet {
            let engine = parakeet_engine.as_ref().unwrap();
            let text = engine
                .transcribe_audio(segment.samples.clone())
                .await
                .map_err(|e| anyhow!("Parakeet transcription failed on segment {}: {}", i, e))?;
            (text, 0.9f32)
        } else {
            let engine = whisper_engine.as_ref().unwrap();
            let (text, conf, _) = engine
                .transcribe_audio_with_vocabulary(segment.samples.clone(), whisper_language.clone(), vocabulary.clone())
                .await
                .map_err(|e| anyhow!("Whisper transcription failed on segment {}: {}", i, e))?;
            (text, conf)
        };

        // Чистка (Shade): метки <unk>, язык вне языка встречи, галлюцинации, слова словаря.
        // Отброшенное в текст встречи не попадает, в журнал идёт причина без текста.
        let text = {
            let fin = finalize_text(&text, &meeting_lang.clone().hearing(has_english), &vocabulary, None);
            if fin.dropped {
                dropped_by_filter += 1;
            }
            fin.text
        };

        // Skip empty transcripts
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            debug!(
                "Segment {}/{}: {:.1}s, conf={:.2}, text='{}'",
                i + 1, processable_count, segment_duration_sec, conf,
                if trimmed.len() > 80 { let mut end = 80; while !trimmed.is_char_boundary(end) { end -= 1; } &trimmed[..end] } else { trimmed }
            );
            all_transcripts.push((text, segment.start_timestamp_ms, segment.end_timestamp_ms));
            total_confidence += conf;
        } else {
            debug!("Segment {}/{}: {:.1}s — empty transcription", i + 1, processable_count, segment_duration_sec);
        }
    }

    let transcribed_count = all_transcripts.len();
    let avg_confidence = if transcribed_count > 0 {
        total_confidence / transcribed_count as f32
    } else {
        0.0
    };

    info!(
        "Transcription complete: {} segments transcribed out of {}, avg confidence: {:.2}",
        transcribed_count, processable_count, avg_confidence
    );

    // Остановили: до записи в базу ничего не изменено
    ensure_not_cancelled()?;

    // При сомнении данные сохраняются: если нового текста нет, прежний остаётся нетронутым
    if all_transcripts.is_empty() {
        warn!("Retranscription produced no text ({} left out by the filter), old transcript kept", dropped_by_filter);
        return Err(anyhow!("No text recognized, old transcript kept"));
    }
    info!("Retranscription: {} segments left out of the text by the language/quality filter", dropped_by_filter);

    emit_progress(&app, &meeting_id, "saving", 80, "Saving transcripts...");

    // Create transcript segments with proper timestamps from VAD
    let segments = create_transcript_segments(&all_transcripts);

    // Save to database
    let app_state = app
        .try_state::<AppState>()
        .ok_or_else(|| anyhow!("App state not available"))?;

    // Копия прежнего текста рядом с записью: после успеха старый текст в базе заменён, а на диске остаётся
    keep_previous_transcript(&folder_path)?;

    // Одна транзакция: прежний текст исчезает только вместе с тем, как новый записан целиком
    replace_transcripts(app_state.db_manager.pool(), &meeting_id, &segments).await?;

    info!(
        "Updated {} transcripts for meeting {} in transaction",
        segments.len(),
        meeting_id
    );

    // Write updated transcripts.json and metadata.json to the meeting folder
    emit_progress(&app, &meeting_id, "saving", 90, "Writing transcript files...");

    if let Err(e) = write_transcripts_json(&folder_path, &segments) {
        warn!("Failed to write transcripts.json: {}", e);
    }

    // Find audio filename for metadata
    let audio_filename = audio_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("audio.mp4")
        .to_string();

    if let Err(e) = write_retranscription_metadata(
        &folder_path,
        &meeting_id,
        duration_seconds,
        &audio_filename,
    ) {
        warn!("Failed to update metadata.json: {}", e);
    }

    emit_progress(&app, &meeting_id, "complete", 100, "Retranscription complete");

    Ok(RetranscriptionResult {
        meeting_id,
        segments_count: segments.len(),
        duration_seconds,
        language,
    })
}

/// Имя копии прежнего текста в папке встречи (одна, последняя).
pub const PREVIOUS_TRANSCRIPT_FILE: &str = "transcripts.previous.json";

/// Перед заменой текста откладывает `transcripts.json` как `transcripts.previous.json`.
/// Файла нет (старые встречи): ничего не делает. Не удалось скопировать: ошибка, текст не заменяется.
pub(crate) fn keep_previous_transcript(folder: &Path) -> Result<()> {
    let current = folder.join("transcripts.json");
    if !current.exists() {
        return Ok(());
    }
    std::fs::copy(&current, folder.join(PREVIOUS_TRANSCRIPT_FILE))
        .map(|_| ())
        .map_err(|e| anyhow!("Could not keep a copy of the previous transcript: {}", e))
}

/// Заменяет текст встречи новым одной транзакцией. Любая ошибка посередине (диск, база, дубль
/// id) откатывает всё: прежние реплики остаются как были. Пустой новый текст не принимается.
pub(crate) async fn replace_transcripts(
    pool: &sqlx::SqlitePool,
    meeting_id: &str,
    segments: &[crate::api::TranscriptSegment],
) -> Result<()> {
    if segments.is_empty() {
        return Err(anyhow!("No text recognized, old transcript kept"));
    }
    let mut conn = pool.acquire().await.map_err(|e| anyhow!("DB error: {}", e))?;
    let mut tx = sqlx::Connection::begin(&mut *conn)
        .await
        .map_err(|e| anyhow!("Failed to start transaction: {}", e))?;

    sqlx::query("DELETE FROM transcripts WHERE meeting_id = ?")
        .bind(meeting_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| anyhow!("Failed to delete existing transcripts: {}", e))?;

    for segment in segments {
        sqlx::query(
            "INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time, audio_end_time, duration)
             VALUES (?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(&segment.id)
        .bind(meeting_id)
        .bind(&segment.text)
        .bind(&segment.timestamp)
        .bind(segment.audio_start_time)
        .bind(segment.audio_end_time)
        .bind(segment.duration)
        .execute(&mut *tx)
        .await
        .map_err(|e| anyhow!("Failed to insert transcript: {}", e))?;
    }

    tx.commit().await
        .map_err(|e| anyhow!("Failed to commit transaction: {}", e))?;
    Ok(())
}

/// Shade: реплики из файла текста встречи. Файлы двух видов: запись (`recording_saver.rs`, время
/// `display_time`) и «Распознать заново» (`common.rs`, `timestamp`); нужны текст и время.
pub(crate) fn parse_transcript_file(bytes: &[u8]) -> Result<Vec<crate::api::TranscriptSegment>> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|e| anyhow!("Previous transcript is damaged: {}", e))?;
    let list = value
        .get("segments")
        .and_then(|s| s.as_array())
        .ok_or_else(|| anyhow!("Previous transcript has no segments"))?;
    let now = chrono::Utc::now().to_rfc3339();
    let segments: Vec<_> = list
        .iter()
        .filter_map(|s| {
            let text = s.get("text")?.as_str()?.to_string();
            let id = s
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("transcript-{}", uuid::Uuid::new_v4()));
            let timestamp = s
                .get("timestamp")
                .or_else(|| s.get("display_time"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| now.clone());
            let num = |k: &str| s.get(k).and_then(|v| v.as_f64());
            Some(crate::api::TranscriptSegment {
                id,
                text,
                timestamp,
                audio_start_time: num("audio_start_time"),
                audio_end_time: num("audio_end_time"),
                duration: num("duration"),
            })
        })
        .collect();
    if segments.is_empty() {
        return Err(anyhow!("Previous transcript is empty"));
    }
    Ok(segments)
}

/// Shade: «Вернуть» после «Распознать заново» без человека (английский на GigaAM услышан).
/// Прежний текст из `transcripts.previous.json` заменяет текущий одной транзакцией; текущий файл
/// встаёт на место прежнего, ничего не теряется. Нет файла, он пуст или испорчен, ошибка базы:
/// текст встречи не меняется.
pub(crate) async fn restore_previous_transcript(pool: &sqlx::SqlitePool, meeting_id: &str, folder: &Path) -> Result<usize> {
    let previous_path = folder.join(PREVIOUS_TRANSCRIPT_FILE);
    let previous = std::fs::read(&previous_path).map_err(|e| anyhow!("No previous transcript: {}", e))?;
    let segments = parse_transcript_file(&previous)?;
    let current = std::fs::read(folder.join("transcripts.json")).ok();
    replace_transcripts(pool, meeting_id, &segments).await?;
    if let Err(e) = write_transcripts_json(folder, &segments) {
        warn!("Restore: failed to write transcripts.json: {}", e);
    }
    if let Some(current) = current {
        if let Err(e) = std::fs::write(&previous_path, current) {
            warn!("Restore: failed to keep the replaced transcript: {}", e);
        }
    }
    info!("Restored previous transcript for meeting {} ({} segments)", meeting_id, segments.len());
    Ok(segments.len())
}

/// Shade: вернуть прежний текст встречи (карточка «Услышан английский», «Вернуть»).
#[tauri::command]
pub async fn restore_previous_transcript_command<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
    meeting_folder_path: String,
) -> Result<usize, String> {
    if RETRANSCRIPTION_IN_PROGRESS.load(Ordering::SeqCst) {
        return Err("Retranscription already in progress".to_string());
    }
    let state = app.try_state::<AppState>().ok_or_else(|| "App state not available".to_string())?;
    restore_previous_transcript(state.db_manager.pool(), &meeting_id, Path::new(&meeting_folder_path))
        .await
        .map_err(|e| e.to_string())
}

/// Emit progress event
fn emit_progress<R: Runtime>(
    app: &AppHandle<R>,
    meeting_id: &str,
    stage: &str,
    progress: u32,
    message: &str,
) {
    let _ = app.emit(
        "retranscription-progress",
        RetranscriptionProgress {
            meeting_id: meeting_id.to_string(),
            stage: stage.to_string(),
            progress_percentage: progress,
            message: message.to_string(),
        },
    );
}

/// Get or initialize the Whisper engine, auto-loading the model if needed
/// If `requested_model` is provided, ensures that specific model is loaded
async fn get_or_init_whisper<R: Runtime>(
    app: &AppHandle<R>,
    requested_model: Option<&str>,
) -> Result<Arc<WhisperEngine>> {
    use crate::whisper_engine::commands::WHISPER_ENGINE;

    let engine = {
        let guard = WHISPER_ENGINE.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().cloned()
    };

    match engine {
        Some(e) => {
            // Determine which model to use
            let target_model = match requested_model {
                Some(model) => model.to_string(),
                None => get_configured_whisper_model(app).await?,
            };

            // Check if the correct model is already loaded
            let current_model = e.get_current_model().await;
            let needs_load = match &current_model {
                Some(loaded) => loaded != &target_model,
                None => true,
            };

            if needs_load {
                info!(
                    "Loading Whisper model '{}' (current: {:?})",
                    target_model, current_model
                );

                // Discover available models first (populates the internal cache)
                info!("Discovering available Whisper models...");
                match e.discover_models().await {
                    Ok(models) => {
                        // Модель не скачана: понятная причина с кодом, интерфейс предложит скачать
                        let present = models
                            .iter()
                            .find(|m| m.name == target_model)
                            .map(|m| matches!(m.status, crate::whisper_engine::whisper_engine::ModelStatus::Available))
                            .unwrap_or(false);
                        if !present {
                            return Err(anyhow!("{}{}", MODEL_MISSING_PREFIX, target_model));
                        }
                    }
                    Err(discover_err) => {
                        warn!("Error during model discovery (continuing anyway): {}", discover_err);
                    }
                }

                match e.load_model(&target_model).await {
                    Ok(_) => {
                        info!("Whisper model '{}' loaded successfully", target_model);
                        Ok(e)
                    }
                    Err(load_err) => {
                        error!("Failed to load Whisper model '{}': {}", target_model, load_err);
                        Err(anyhow!("Failed to load Whisper model '{}': {}", target_model, load_err))
                    }
                }
            } else {
                info!("Whisper model '{}' already loaded", target_model);
                Ok(e)
            }
        }
        None => Err(anyhow!("Whisper engine not initialized")),
    }
}

/// Get the configured Whisper model name from the database
async fn get_configured_whisper_model<R: Runtime>(app: &AppHandle<R>) -> Result<String> {
    debug!("Getting configured Whisper model from database...");

    let app_state = app
        .try_state::<AppState>()
        .ok_or_else(|| {
            error!("App state not available");
            anyhow!("App state not available")
        })?;

    debug!("Querying transcript_settings table...");

    // Query the transcript settings from the database - get both provider and model
    let result: Option<(String, String)> = sqlx::query_as(
        "SELECT provider, model FROM transcript_settings WHERE id = '1'"
    )
    .fetch_optional(app_state.db_manager.pool())
    .await
    .map_err(|e| {
        error!("Failed to query transcript config: {}", e);
        anyhow!("Failed to query transcript config: {}", e)
    })?;

    match result {
        Some((provider, model)) => {
            info!("Found transcript config: provider={}, model={}", provider, model);

            // Check if provider is Whisper-based
            if provider == "localWhisper" || provider == "whisper" {
                Ok(model)
            } else {
                error!("Retranscription requires Whisper provider, but configured provider is: {}", provider);
                Err(anyhow!("Retranscription requires Whisper. Current provider '{}' does not support retranscription with language selection.", provider))
            }
        },
        None => {
            // Default to configured Whisper model if no config exists
            warn!("No transcript config found, using default model '{}'", DEFAULT_WHISPER_MODEL);
            Ok(DEFAULT_WHISPER_MODEL.to_string())
        }
    }
}

/// Get or initialize the Parakeet engine, auto-loading the model if needed
async fn get_or_init_parakeet<R: Runtime>(
    app: &AppHandle<R>,
    requested_model: Option<&str>,
) -> Result<Arc<ParakeetEngine>> {
    use crate::parakeet_engine::commands::PARAKEET_ENGINE;

    let engine = {
        let guard = PARAKEET_ENGINE.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().cloned()
    };

    match engine {
        Some(e) => {
            // Determine which model to use
            let target_model = match requested_model {
                Some(model) => model.to_string(),
                None => get_configured_parakeet_model(app).await?,
            };

            // Check if the correct model is already loaded
            let current_model = e.get_current_model().await;
            let needs_load = match &current_model {
                Some(loaded) => loaded != &target_model,
                None => true,
            };

            if needs_load {
                info!(
                    "Loading Parakeet model '{}' (current: {:?})",
                    target_model, current_model
                );

                // Discover available models first
                info!("Discovering available Parakeet models...");
                if let Err(discover_err) = e.discover_models().await {
                    warn!("Error during Parakeet model discovery (continuing anyway): {}", discover_err);
                }

                match e.load_model(&target_model).await {
                    Ok(_) => {
                        info!("Parakeet model '{}' loaded successfully", target_model);
                        Ok(e)
                    }
                    Err(load_err) => {
                        error!("Failed to load Parakeet model '{}': {}", target_model, load_err);
                        Err(anyhow!("Failed to load Parakeet model '{}': {}", target_model, load_err))
                    }
                }
            } else {
                info!("Parakeet model '{}' already loaded", target_model);
                Ok(e)
            }
        }
        None => Err(anyhow!("Parakeet engine not initialized")),
    }
}

/// Get the configured Parakeet model name from the database
async fn get_configured_parakeet_model<R: Runtime>(app: &AppHandle<R>) -> Result<String> {
    debug!("Getting configured Parakeet model from database...");

    let app_state = app
        .try_state::<AppState>()
        .ok_or_else(|| {
            error!("App state not available");
            anyhow!("App state not available")
        })?;

    // Query the transcript settings from the database
    let result: Option<(String, String)> = sqlx::query_as(
        "SELECT provider, model FROM transcript_settings WHERE id = '1'"
    )
    .fetch_optional(app_state.db_manager.pool())
    .await
    .map_err(|e| {
        error!("Failed to query transcript config: {}", e);
        anyhow!("Failed to query transcript config: {}", e)
    })?;

    match result {
        Some((provider, model)) => {
            info!("Found transcript config: provider={}, model={}", provider, model);

            if provider == "parakeet" {
                Ok(model)
            } else {
                // Default to configured Parakeet model
                warn!("Configured provider is not Parakeet, using default model");
                Ok(DEFAULT_PARAKEET_MODEL.to_string())
            }
        },
        None => {
            // Default to configured Parakeet model if no config exists
            warn!("No transcript config found, using default Parakeet model");
            Ok(DEFAULT_PARAKEET_MODEL.to_string())
        }
    }
}

/// Write or update metadata.json for retranscription (preserves existing fields, adds retranscribed_at)
fn write_retranscription_metadata(
    folder: &Path,
    meeting_id: &str,
    duration_seconds: f64,
    audio_filename: &str,
) -> Result<()> {
    let metadata_path = folder.join("metadata.json");
    let temp_path = folder.join(".metadata.json.tmp");
    let now = chrono::Utc::now().to_rfc3339();

    // Try to read existing metadata and update it
    let json = if metadata_path.exists() {
        let existing = std::fs::read_to_string(&metadata_path)?;
        let mut value: serde_json::Value = serde_json::from_str(&existing)?;
        if let Some(obj) = value.as_object_mut() {
            obj.insert("duration_seconds".to_string(), serde_json::json!(duration_seconds));
            obj.insert("retranscribed_at".to_string(), serde_json::json!(now));
            obj.insert("status".to_string(), serde_json::json!("completed"));
            obj.insert("transcript_file".to_string(), serde_json::json!("transcripts.json"));
            obj.remove("detected_summary_language");
        }
        value
    } else {
        serde_json::json!({
            "version": "1.0",
            "meeting_id": meeting_id,
            "created_at": now,
            "completed_at": now,
            "retranscribed_at": now,
            "duration_seconds": duration_seconds,
            "audio_file": audio_filename,
            "transcript_file": "transcripts.json",
            "status": "completed",
            "source": "retranscription"
        })
    };

    let json_string = serde_json::to_string_pretty(&json)?;
    std::fs::write(&temp_path, &json_string)?;
    std::fs::rename(&temp_path, &metadata_path)?;

    info!("Wrote metadata.json to {}", metadata_path.display());
    Ok(())
}

// Tauri commands

/// Response when retranscription is started
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RetranscriptionStarted {
    pub meeting_id: String,
    pub message: String,
}

/// Shade: текст отказа ядра, если начинать нельзя. Слова ищет `classifyFailure` в lib/rerecognize.ts.
pub(crate) const REFUSAL_RECORDING: &str = "Recording in progress, retranscription not started";
pub(crate) const REFUSAL_BUSY: &str = "Retranscription already in progress";

pub(crate) fn retranscription_refusal(recording: bool, in_progress: bool) -> Option<&'static str> {
    if recording {
        Some(REFUSAL_RECORDING)
    } else if in_progress {
        Some(REFUSAL_BUSY)
    } else {
        None
    }
}

// Start retranscription (Beta gated using configContext.betaFeatures)
#[tauri::command]
pub async fn start_retranscription_command<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
    meeting_folder_path: String,
    language: Option<String>,
    model: Option<String>,
    provider: Option<String>,
) -> Result<RetranscriptionStarted, String> {

    // Shade: во время записи не начинаем. Живое распознавание и перераспознавание вместе делят
    // процессор и память, запись может потерять куски. Интерфейс ждёт конца записи сам
    // (lib/english-heard.ts), ручное окно показывает понятную ошибку (lib/rerecognize.ts).
    // Check if retranscription is already in progress (guard will be acquired in start_retranscription)
    if let Some(refusal) = retranscription_refusal(
        crate::audio::recording_commands::is_recording_sync(),
        RETRANSCRIPTION_IN_PROGRESS.load(Ordering::SeqCst),
    ) {
        return Err(refusal.to_string());
    }

    // Clone values for the spawned task
    let meeting_id_clone = meeting_id.clone();

    // Spawn the retranscription in a background task
    tauri::async_runtime::spawn(async move {
        let result = start_retranscription(
            app,
            meeting_id_clone,
            meeting_folder_path,
            language,
            model,
            provider,
        )
        .await;

        // Errors are already emitted as events in start_retranscription
        // so we just log here for debugging
        if let Err(e) = result {
            error!("Retranscription failed: {}", e);
        }
    });

    Ok(RetranscriptionStarted {
        meeting_id,
        message: "Retranscription started".to_string(),
    })
}

#[tauri::command]
pub async fn cancel_retranscription_command() -> Result<(), String> {
    if !is_retranscription_in_progress() {
        return Err("No retranscription in progress".to_string());
    }
    cancel_retranscription();
    Ok(())
}

#[tauri::command]
pub async fn is_retranscription_in_progress_command() -> bool {
    is_retranscription_in_progress()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_create_transcript_segments_empty() {
        let transcripts: Vec<(String, f64, f64)> = vec![];
        let segments = create_transcript_segments(&transcripts);
        assert!(segments.is_empty());
    }

    #[test]
    fn test_create_transcript_segments_single() {
        let transcripts = vec![
            ("Hello world".to_string(), 0.0, 1500.0), // 0-1.5 seconds
        ];
        let segments = create_transcript_segments(&transcripts);

        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].text, "Hello world");
        assert_eq!(segments[0].audio_start_time, Some(0.0));
        assert_eq!(segments[0].audio_end_time, Some(1.5));
        assert_eq!(segments[0].duration, Some(1.5));
    }

    #[test]
    fn test_create_transcript_segments_multiple() {
        let transcripts = vec![
            ("First segment".to_string(), 0.0, 2000.0),      // 0-2 seconds
            ("Second segment".to_string(), 3000.0, 5000.0),  // 3-5 seconds
            ("Third segment".to_string(), 6500.0, 8000.0),   // 6.5-8 seconds
        ];
        let segments = create_transcript_segments(&transcripts);

        assert_eq!(segments.len(), 3);

        // First segment
        assert_eq!(segments[0].text, "First segment");
        assert_eq!(segments[0].audio_start_time, Some(0.0));
        assert_eq!(segments[0].audio_end_time, Some(2.0));
        assert_eq!(segments[0].duration, Some(2.0));

        // Second segment
        assert_eq!(segments[1].text, "Second segment");
        assert_eq!(segments[1].audio_start_time, Some(3.0));
        assert_eq!(segments[1].audio_end_time, Some(5.0));
        assert_eq!(segments[1].duration, Some(2.0));

        // Third segment
        assert_eq!(segments[2].text, "Third segment");
        assert_eq!(segments[2].audio_start_time, Some(6.5));
        assert_eq!(segments[2].audio_end_time, Some(8.0));
        assert_eq!(segments[2].duration, Some(1.5));
    }

    #[test]
    fn test_create_transcript_segments_trims_whitespace() {
        let transcripts = vec![
            ("  Hello with spaces  ".to_string(), 0.0, 1000.0),
        ];
        let segments = create_transcript_segments(&transcripts);

        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].text, "Hello with spaces");
    }

    #[test]
    fn test_create_transcript_segments_generates_unique_ids() {
        let transcripts = vec![
            ("Segment one".to_string(), 0.0, 1000.0),
            ("Segment two".to_string(), 1000.0, 2000.0),
        ];
        let segments = create_transcript_segments(&transcripts);

        assert_eq!(segments.len(), 2);
        assert_ne!(segments[0].id, segments[1].id);
        assert!(segments[0].id.starts_with("transcript-"));
        assert!(segments[1].id.starts_with("transcript-"));
    }

    #[test]
    fn test_cancellation_flag() {
        // Reset flag to known state
        RETRANSCRIPTION_CANCELLED.store(false, Ordering::SeqCst);
        RETRANSCRIPTION_IN_PROGRESS.store(false, Ordering::SeqCst);

        assert!(!is_retranscription_in_progress());

        // Test cancellation
        cancel_retranscription();
        assert!(RETRANSCRIPTION_CANCELLED.load(Ordering::SeqCst));

        // Reset for other tests
        RETRANSCRIPTION_CANCELLED.store(false, Ordering::SeqCst);
    }

    #[test]
    fn test_vad_redemption_time_constant() {
        // Batch processing uses 2000ms to bridge natural pauses in full-file VAD
        assert_eq!(VAD_REDEMPTION_TIME_MS, 2000);
    }

    #[test]
    fn test_find_audio_file_common_candidates() {
        let dir = tempfile::tempdir().unwrap();

        // No audio file → error
        assert!(find_audio_file(dir.path()).is_err());

        // Create audio.mp4 — should be found first
        std::fs::write(dir.path().join("audio.mp4"), b"fake").unwrap();
        let found = find_audio_file(dir.path()).unwrap();
        assert_eq!(found.file_name().unwrap(), "audio.mp4");
    }

    #[test]
    fn test_find_audio_file_non_mp4_extensions() {
        let dir = tempfile::tempdir().unwrap();

        // Create audio.wav (imported as .wav, not .mp4)
        std::fs::write(dir.path().join("audio.wav"), b"fake").unwrap();
        let found = find_audio_file(dir.path()).unwrap();
        assert_eq!(found.file_name().unwrap(), "audio.wav");
    }

    #[test]
    fn test_find_audio_file_fallback_scan() {
        let dir = tempfile::tempdir().unwrap();

        // Create a file with an audio extension but non-standard name
        std::fs::write(dir.path().join("my_recording.flac"), b"fake").unwrap();
        // Also add a non-audio file that should be ignored
        std::fs::write(dir.path().join("notes.txt"), b"text").unwrap();

        let found = find_audio_file(dir.path()).unwrap();
        assert_eq!(found.file_name().unwrap(), "my_recording.flac");
    }

    #[test]
    fn test_find_audio_file_priority_order() {
        let dir = tempfile::tempdir().unwrap();

        // Create both audio.m4a and audio.mp4 — mp4 should win (listed first in candidates)
        std::fs::write(dir.path().join("audio.m4a"), b"fake").unwrap();
        std::fs::write(dir.path().join("audio.mp4"), b"fake").unwrap();
        let found = find_audio_file(dir.path()).unwrap();
        assert_eq!(found.file_name().unwrap(), "audio.mp4");
    }

    #[test]
    fn test_find_audio_file_empty_folder() {
        let dir = tempfile::tempdir().unwrap();
        let result = find_audio_file(dir.path());
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("No audio file found"));
    }

    #[test]
    fn test_find_audio_file_nonexistent_folder() {
        let result = find_audio_file(Path::new("/nonexistent/path/12345"));
        assert!(result.is_err());
    }

    #[test]
    fn test_audio_extensions_constant() {
        // Verify all expected formats are covered
        assert!(AUDIO_EXTENSIONS.contains(&"mp4"));
        assert!(AUDIO_EXTENSIONS.contains(&"m4a"));
        assert!(AUDIO_EXTENSIONS.contains(&"wav"));
        assert!(AUDIO_EXTENSIONS.contains(&"mp3"));
        assert!(AUDIO_EXTENSIONS.contains(&"flac"));
        assert!(AUDIO_EXTENSIONS.contains(&"ogg"));
        assert!(AUDIO_EXTENSIONS.contains(&"aac"));
        // FFmpeg-backed formats
        assert!(AUDIO_EXTENSIONS.contains(&"mkv"));
        assert!(AUDIO_EXTENSIONS.contains(&"webm"));
        assert!(AUDIO_EXTENSIONS.contains(&"wma"));
        // Non-audio formats
        assert!(!AUDIO_EXTENSIONS.contains(&"txt"));
        assert!(!AUDIO_EXTENSIONS.contains(&"pdf"));
    }

    #[test]
    fn retranscription_metadata_replaces_stale_duration_without_losing_existing_fields() {
        let dir = tempfile::tempdir().unwrap();
        let metadata_path = dir.path().join("metadata.json");
        std::fs::write(
            &metadata_path,
            serde_json::to_string_pretty(&serde_json::json!({
                "meeting_id": "existing-meeting",
                "duration_seconds": 2523.2,
                "audio_file": "recording.m4a",
                "summary_language": "fr",
                "detected_summary_language": "en",
                "custom_field": "preserve me"
            }))
            .unwrap(),
        )
        .unwrap();

        write_retranscription_metadata(
            dir.path(),
            "ignored-for-existing-metadata",
            5046.4,
            "recording.m4a",
        )
        .unwrap();

        let metadata: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(metadata_path).unwrap()).unwrap();
        assert_eq!(metadata["duration_seconds"], 5046.4);
        assert_eq!(metadata["meeting_id"], "existing-meeting");
        assert_eq!(metadata["audio_file"], "recording.m4a");
        assert_eq!(metadata["summary_language"], "fr");
        assert_eq!(metadata["custom_field"], "preserve me");
        assert!(metadata.get("detected_summary_language").is_none());
    }
}


#[cfg(test)]
mod shade_tests {
    use super::*;

    #[test]
    fn retranscription_is_refused_while_recording() {
        // Запись важнее: во время неё не начинаем, даже если перераспознавание свободно
        assert_eq!(retranscription_refusal(true, false), Some(REFUSAL_RECORDING));
        assert_eq!(retranscription_refusal(true, true), Some(REFUSAL_RECORDING));
        assert_eq!(retranscription_refusal(false, true), Some(REFUSAL_BUSY));
        assert_eq!(retranscription_refusal(false, false), None);
        // Слова, по которым интерфейс узнаёт отказ (lib/rerecognize.ts, classifyFailure)
        assert!(REFUSAL_RECORDING.to_lowercase().contains("recording in progress"));
        assert!(REFUSAL_BUSY.to_lowercase().contains("already in progress"));
    }
    use crate::api::TranscriptSegment;
    use crate::database::manager::DatabaseManager;
    use tempfile::TempDir;

    async fn pool_with_meeting(dir: &TempDir) -> sqlx::SqlitePool {
        let pool = DatabaseManager::new(dir.path().join("t.sqlite").to_str().unwrap(), "none")
            .await
            .unwrap()
            .pool()
            .clone();
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES ('m1', 'Встреча', 'x', 'x')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    fn seg(id: &str, text: &str) -> TranscriptSegment {
        TranscriptSegment {
            id: id.into(),
            text: text.into(),
            timestamp: "2026-11-16T10:00:00Z".into(),
            audio_start_time: Some(0.0),
            audio_end_time: Some(1.0),
            duration: Some(1.0),
        }
    }

    async fn texts(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar::<_, String>("SELECT transcript FROM transcripts WHERE meeting_id = 'm1' ORDER BY id")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[test]
    fn transcript_file_of_both_kinds_is_read() {
        let recorded = r#"{"version":"1.0","segments":[{"id":"t1","text":"Привет","audio_start_time":0.0,"audio_end_time":1.5,"duration":1.5,"display_time":"[00:00]","confidence":0.9,"sequence_id":0}]}"#;
        let segs = parse_transcript_file(recorded.as_bytes()).unwrap();
        assert_eq!((segs[0].id.as_str(), segs[0].text.as_str(), segs[0].timestamp.as_str(), segs[0].audio_end_time), ("t1", "Привет", "[00:00]", Some(1.5)));
        let rerecognized = br#"{"version":"1.0","segments":[{"id":"t2","text":"Hello","timestamp":"2026-11-30T10:00:00Z","audio_start_time":2.0,"audio_end_time":3.0,"duration":1.0,"sequence_id":0}]}"#;
        assert_eq!(parse_transcript_file(rerecognized).unwrap()[0].timestamp, "2026-11-30T10:00:00Z");
        assert!(parse_transcript_file(br#"{"segments":[]}"#).is_err());
        assert!(parse_transcript_file(b"not json").is_err());
    }

    #[tokio::test]
    async fn restore_brings_previous_text_back_and_keeps_the_replaced_one() {
        let dir = TempDir::new().unwrap();
        let pool = pool_with_meeting(&dir).await;
        let folder = dir.path().join("meeting");
        std::fs::create_dir_all(&folder).unwrap();
        // Было: текст GigaAM; «Распознать заново» отложило его и записало Whisper
        replace_transcripts(&pool, "m1", &[seg("a", "Текст GigaAM")]).await.unwrap();
        write_transcripts_json(&folder, &[seg("a", "Текст GigaAM")]).unwrap();
        keep_previous_transcript(&folder).unwrap();
        replace_transcripts(&pool, "m1", &[seg("b", "Whisper text")]).await.unwrap();
        write_transcripts_json(&folder, &[seg("b", "Whisper text")]).unwrap();

        assert_eq!(restore_previous_transcript(&pool, "m1", &folder).await.unwrap(), 1);
        assert_eq!(texts(&pool).await, vec!["Текст GigaAM"]);
        let current = std::fs::read_to_string(folder.join("transcripts.json")).unwrap();
        let previous = std::fs::read_to_string(folder.join(PREVIOUS_TRANSCRIPT_FILE)).unwrap();
        assert!(current.contains("Текст GigaAM") && previous.contains("Whisper text"));
    }

    #[tokio::test]
    async fn restore_without_previous_file_changes_nothing() {
        let dir = TempDir::new().unwrap();
        let pool = pool_with_meeting(&dir).await;
        replace_transcripts(&pool, "m1", &[seg("b", "Whisper text")]).await.unwrap();
        assert!(restore_previous_transcript(&pool, "m1", dir.path()).await.is_err());
        std::fs::write(dir.path().join(PREVIOUS_TRANSCRIPT_FILE), "{broken").unwrap();
        assert!(restore_previous_transcript(&pool, "m1", dir.path()).await.is_err());
        assert_eq!(texts(&pool).await, vec!["Whisper text"]);
    }

    #[tokio::test]
    async fn new_text_replaces_old_in_one_step() {
        let dir = TempDir::new().unwrap();
        let pool = pool_with_meeting(&dir).await;
        replace_transcripts(&pool, "m1", &[seg("a", "старый один"), seg("b", "старый два")]).await.unwrap();
        replace_transcripts(&pool, "m1", &[seg("c", "новый")]).await.unwrap();
        assert_eq!(texts(&pool).await, vec!["новый"]);
    }

    // «Распознать заново» прервано посередине записи в базу: прежний текст на месте
    #[tokio::test]
    async fn failure_midway_keeps_old_text() {
        let dir = TempDir::new().unwrap();
        let pool = pool_with_meeting(&dir).await;
        replace_transcripts(&pool, "m1", &[seg("a", "старый один"), seg("b", "старый два")]).await.unwrap();
        // Вторая вставка с тем же id падает, первая уже была записана внутри транзакции
        let broken = [seg("x", "новый один"), seg("x", "новый два")];
        assert!(replace_transcripts(&pool, "m1", &broken).await.is_err());
        assert_eq!(texts(&pool).await, vec!["старый один", "старый два"]);
    }

    // Нового текста нет (тишина, всё отброшено чисткой): прежний остаётся
    #[tokio::test]
    async fn empty_result_keeps_old_text() {
        let dir = TempDir::new().unwrap();
        let pool = pool_with_meeting(&dir).await;
        replace_transcripts(&pool, "m1", &[seg("a", "старый")]).await.unwrap();
        let err = replace_transcripts(&pool, "m1", &[]).await.unwrap_err().to_string();
        assert!(err.contains("old transcript kept"));
        assert_eq!(texts(&pool).await, vec!["старый"]);
    }

    // Прежний текст лежит на диске копией, пока новый не принят
    #[test]
    fn previous_transcript_is_kept_on_disk() {
        let dir = TempDir::new().unwrap();
        // нет файла (старая встреча): тихо
        keep_previous_transcript(dir.path()).unwrap();
        assert!(!dir.path().join(PREVIOUS_TRANSCRIPT_FILE).exists());
        std::fs::write(dir.path().join("transcripts.json"), "{\"old\":1}").unwrap();
        keep_previous_transcript(dir.path()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join(PREVIOUS_TRANSCRIPT_FILE)).unwrap(), "{\"old\":1}");
        // повторное распознавание: копия обновляется, а не множится
        std::fs::write(dir.path().join("transcripts.json"), "{\"old\":2}").unwrap();
        keep_previous_transcript(dir.path()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join(PREVIOUS_TRANSCRIPT_FILE)).unwrap(), "{\"old\":2}");
    }

    // Остановка: флаг отмены проверяется до записи в базу; код ошибки читает интерфейс
    #[test]
    fn cancellation_message_is_stable() {
        let err = check_cancel(true).unwrap_err().to_string();
        assert!(err.to_lowercase().contains("cancelled"));
        assert!(check_cancel(false).is_ok());
    }

    // Модель не скачана: код ошибки с именем модели, по нему интерфейс предлагает скачать
    #[test]
    fn missing_model_code_carries_model_name() {
        let msg = format!("{}{}", MODEL_MISSING_PREFIX, "large-v3-turbo-q5_0");
        assert_eq!(msg, "model-missing:large-v3-turbo-q5_0");
    }
}
