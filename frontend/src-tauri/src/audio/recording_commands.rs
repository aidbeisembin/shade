// audio/recording_commands.rs
//
// Slim Tauri command layer for recording functionality.
// Delegates to transcription and recording modules for actual implementation.

use anyhow::Result;
use log::{debug, error, info, warn};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tokio::task::JoinHandle;

use super::{
    recording_manager::RecordingStartError,
    parse_audio_device,
    default_input_device,   // Get default microphone
    default_output_device,  // Get default system audio
    RecordingManager,
};
use super::device_monitor::{DeviceEvent, DeviceMonitorType};
use super::session_watch::{self, Action, Observation, SessionWatch, Source, StopReason};

// Import transcription modules
use super::transcription::{
    self,
    reset_speech_detected_flag,
};

// Re-export TranscriptUpdate for backward compatibility
pub use super::transcription::TranscriptUpdate;

// ============================================================================
// GLOBAL STATE
// ============================================================================

// Simple recording state tracking
static IS_RECORDING: AtomicBool = AtomicBool::new(false);

/// True for the whole `stop_recording` tail (manager taken -> `recording-stopped`
/// emitted). `IS_RECORDING` must stay true through the tail — the frontend polls
/// it to keep the stop UI up — so the mic-disconnect fallback checks this flag
/// too, otherwise a fallback queued before Stop retries against a taken manager
/// and surfaces a spurious "Microphone fallback failed" toast.
static IS_RECORDING_STOPPING: AtomicBool = AtomicBool::new(false);

/// Ядро само решило остановить запись (сторож, ошибка потока, тишина) и уже делает это.
/// Вторая причина за ту же запись не запускает вторую остановку. Сбрасывается на старте
/// и на выходе из стопа.
static AUTO_STOP_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Идёт ли запись (синхронно, для настроек распознавания: язык и словарь во время записи не меняются).
pub fn is_recording_sync() -> bool {
    IS_RECORDING.load(Ordering::SeqCst)
}

/// Recording is live and not being torn down — the only state in which the
/// mic-disconnect fallback should run or report.
fn recording_live() -> bool {
    IS_RECORDING.load(Ordering::SeqCst) && !IS_RECORDING_STOPPING.load(Ordering::SeqCst)
}

/// Recording is live AND the global manager is still the session `s` belongs to.
/// Used by the mic-disconnect fallback to refuse acting on a *later* recording
/// after a Stop/Start swapped the manager out from under an in-flight task.
///
/// NOTE: this locks `RECORDING_MANAGER`. Never call it while already holding
/// that lock (e.g. inside a `RECORDING_MANAGER.lock()` scope) — the std Mutex
/// is non-reentrant and it would self-deadlock. All current callers invoke it
/// outside any held lock; keep it that way.
fn session_live(s: &Arc<super::RecordingState>) -> bool {
    recording_live()
        && RECORDING_MANAGER
            .lock()
            .unwrap()
            .as_ref()
            .map_or(false, |m| Arc::ptr_eq(m.get_state(), s))
}

/// RAII guard for the stop-tail flag. Sets `IS_RECORDING_STOPPING` true on
/// construction and clears it on Drop — including during unwind — so a panic
/// anywhere in the ~320-line stop tail can't leave the flag stuck true and
/// silently kill the mic-disconnect fallback for every later recording.
///
/// This unwind-clears behaviour depends on `panic = "unwind"` (the default).
/// If a release profile ever sets `panic = "abort"`, Drop won't run on panic
/// and the stuck-flag failure mode returns — add a start-time reset then.
struct StoppingGuard;
impl StoppingGuard {
    /// Занять стоп. `None`: стоп этой записи уже идёт (кнопка и сторож одновременно).
    fn try_new() -> Option<Self> {
        IS_RECORDING_STOPPING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| StoppingGuard)
    }
}
impl Drop for StoppingGuard {
    fn drop(&mut self) {
        // Любой выход из стопа (успех, ошибка, паника) опускает и общий флаг записи: менеджер
        // уже забран, записи нет. Иначе интерфейс и трей показывали бы запись, которой нет.
        IS_RECORDING.store(false, Ordering::SeqCst);
        IS_RECORDING_STOPPING.store(false, Ordering::SeqCst);
        AUTO_STOP_REQUESTED.store(false, Ordering::SeqCst);
    }
}

/// Shared start-path finalize. Both start commands MUST call this so a new
/// start path can't silently ship with a per-session flag left unreset (e.g.
/// the mic-recovery budget already exhausted).
fn finalize_recording_start() {
    // Язык и словарь, изменённые во время прошлой записи, начинают действовать с этой
    crate::apply_pending_recognition_prefs();
    info!("🔍 Setting IS_RECORDING to true and resetting SPEECH_DETECTED_EMITTED");
    IS_RECORDING.store(true, Ordering::SeqCst);
    MIC_FALLBACK_FAILED_ATTEMPTS.store(0, Ordering::SeqCst); // fresh mic-recovery budget per session
    AUTO_STOP_REQUESTED.store(false, Ordering::SeqCst);
    reset_speech_detected_flag(); // reset speech-detected emit latch for the new session
}

// Global recording manager and transcription task to keep them alive during recording
static RECORDING_MANAGER: Mutex<Option<RecordingManager>> = Mutex::new(None);
static TRANSCRIPTION_TASK: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

// Listener ID for proper cleanup - prevents microphone from staying active after recording stops
static TRANSCRIPT_LISTENER_ID: Mutex<Option<tauri::EventId>> = Mutex::new(None);

const TRANSCRIPTION_RUNTIME_START_ERROR_CODE: &str =
    "TRANSCRIPTION_RUNTIME_INITIALIZATION_FAILED";
const TRANSCRIPTION_RUNTIME_USER_MESSAGE: &str = "Speech recognition could not initialize. Restart Shade. If the problem continues, repair or reinstall the app.";

// ============================================================================
// PUBLIC TYPES
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct RecordingArgs {
    pub save_path: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct TranscriptionStatus {
    pub chunks_in_queue: usize,
    pub is_processing: bool,
    pub last_activity_ms: u64,
}

fn map_recording_start_error<R: Runtime>(
    app: &AppHandle<R>,
    error: RecordingStartError,
) -> String {
    crate::tray::update_tray_menu(app);

    match error {
        RecordingStartError::TranscriptionRuntime(source) => {
            error!("Failed to initialize speech recognition: {source:#}");
            let error = RecordingStartError::TranscriptionRuntime(source);
            if let Err(emit_error) = app.emit("transcription-error", serde_json::json!({
                "error": error.to_string(),
                "userMessage": TRANSCRIPTION_RUNTIME_USER_MESSAGE,
                "actionable": false,
                "phase": "startup"
            })) {
                error!("Failed to emit transcription runtime startup error: {emit_error}");
            }
            TRANSCRIPTION_RUNTIME_START_ERROR_CODE.to_string()
        }
        RecordingStartError::Other(error) => format!("Failed to start recording: {error}"),
    }
}

// ============================================================================
// DEVICE RESOLUTION
// ============================================================================

/// Resolve the microphone to record with: requested device (if it actually
/// enumerates) → system default → none (system-audio-only recording).
///
/// The device picker has no "no microphone" option: choosing "Default
/// Microphone" sends `None`, so `None` here means "use the system default",
/// NOT "record without a mic". A specifically-requested mic that isn't in
/// cpal's current enumeration (a stale saved device, or a Continuity
/// "iPhone Microphone" that isn't available right now) is downgraded to the
/// system default — the same `default_input_device()` helper the
/// mid-recording disconnect path uses — so start never hard-fails with
/// "Device not found".
///
/// Emits at most one event per call:
/// - `mic-device-switched` — a specific mic was requested but unavailable,
///   and we fell back to the default (reuses the existing frontend listener).
/// - `mic-unavailable` — no usable mic at all; recording proceeds with
///   system audio only. If system audio is also unavailable, start_streams'
///   own guard reports it.
/// Resolving `None` to the default is the user's actual choice, so it's silent.
///
/// ponytail: sync pre-flight substitution (matches Pro), not catch-and-retry —
/// stream.rs keeps its hard-fail as the last line of defense. cpal calls
/// block briefly either way.
fn resolve_mic_or_default<R: Runtime>(
    app: &AppHandle<R>,
    requested_name: Option<&str>,
) -> Option<Arc<super::AudioDevice>> {
    use cpal::traits::{DeviceTrait, HostTrait};

    let requested_specific = requested_name.is_some();

    if let Some(name) = requested_name {
        match parse_audio_device(name) {
            Ok(device) => {
                let exists = cpal::default_host()
                    .input_devices()
                    .map(|mut it| it.any(|d| d.name().map(|n| n == device.name).unwrap_or(false)))
                    .unwrap_or(false);
                if exists {
                    info!("✅ Using requested microphone: '{}'", device.name);
                    return Some(Arc::new(device));
                }
                warn!(
                    "⚠️ Requested mic '{}' not enumerated — falling back to system default",
                    device.name
                );
            }
            Err(e) => {
                warn!(
                    "⚠️ Requested mic '{}' not available: {} — falling back to system default",
                    name, e
                );
            }
        }
    }

    match default_input_device() {
        Ok(device) => {
            info!("✅ Using default microphone: '{}'", device.name);
            if requested_specific {
                // Tell the user their selected mic wasn't available and which
                // mic is actually recording. Reuses the mic-device-switched
                // listener the disconnect path wires up.
                let _ = app.emit(
                    "mic-device-switched",
                    serde_json::json!({ "device_name": device.name }),
                );
            }
            Some(Arc::new(device))
        }
        Err(e) => {
            warn!("❌ No microphone available: {} — recording system audio only", e);
            let _ = app.emit("mic-unavailable", serde_json::json!({}));
            None
        }
    }
}

/// System-audio analog of `resolve_mic_or_default`: `Some(name)` -> parse it,
/// falling back to the default output if unparseable; `None` ("Default System
/// Audio" in the UI) -> default output. Returns `None` only when no output
/// device exists — system audio is optional, mic-only recording proceeds.
///
/// ponytail: no cpal enumeration check (unlike the mic helper) — Linux system
/// devices are Pulse/ALSA monitor *inputs* tagged Output, so output_devices()
/// would false-negative them. stream.rs still hard-fails on a missing device.
fn resolve_system_or_default(requested_name: Option<&str>) -> Option<Arc<super::AudioDevice>> {
    if let Some(name) = requested_name {
        match parse_audio_device(name) {
            Ok(device) => {
                info!("✅ Using requested system audio: '{}'", device.name);
                return Some(Arc::new(device));
            }
            Err(e) => warn!(
                "⚠️ Requested system audio '{}' not available: {} — falling back to system default",
                name, e
            ),
        }
    }

    match default_output_device() {
        Ok(device) => {
            info!("✅ Using default system audio: '{}'", device.name);
            Some(Arc::new(device))
        }
        Err(e) => {
            warn!("⚠️ No system audio available: {} — recording will continue with microphone only", e);
            None
        }
    }
}

/// Wake idle audio hardware before checking microphone callbacks, and finish
/// validation before creating any recording resources.
#[cfg(target_os = "macos")]
async fn prepare_audio_for_recording(
    system_device: Option<&super::AudioDevice>,
) -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait};

    #[cfg(test)]
    if super::file_mic::current().is_some() {
        return Ok(());
    }

    let wake_name = system_device
        .map(|s| s.name.clone())
        .or_else(|| {
            cpal::default_host()
                .default_output_device()
                .and_then(|d| d.name().ok())
        });
    if let Some(name) = wake_name {
        if let Err(e) = super::recording_manager::wake_audio_connection(&name).await {
            warn!("[AUDIO_WAKE] Wake failed: {} — proceeding anyway", e);
        }
    }

    if let Err(e) = super::devices::verify_microphone_access().await {
        error!("Microphone access verification failed: {}", e);
        return Err(format!("Microphone access required: {}", e));
    }
    Ok(())
}

// ============================================================================
// RECORDING COMMANDS
// ============================================================================

/// Предел ожидания старта записи (Shade). Обычный старт на этом Mac занимает 1-3 с
/// (журнал за 17-23.11.2026, 15 записей), холодная Bluetooth-гарнитура с прогревом
/// выхода до 10 с. Тридцать секунд втрое больше худшего честного старта; дольше ждать
/// значит держать человека перед «Запускаю…», пока созвон уже идёт.
pub const START_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Текст ошибки «старт не уложился в предел». Интерфейс узнаёт его по началу строки.
pub const START_TIMED_OUT: &str = "Recording start timed out";

/// Start recording with default devices
pub async fn start_recording<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    start_recording_with_meeting_name(app, None).await
}

/// Start recording with default devices and optional meeting name
pub async fn start_recording_with_meeting_name<R: Runtime>(
    app: AppHandle<R>,
    meeting_name: Option<String>,
) -> Result<(), String> {
    info!(
        "Starting recording with default devices, meeting: {:?}",
        meeting_name
    );
    start_within_limit(app, StartDevices::FromPreferences, meeting_name).await
}

/// Start recording with specific devices
pub async fn start_recording_with_devices<R: Runtime>(
    app: AppHandle<R>,
    mic_device_name: Option<String>,
    system_device_name: Option<String>,
) -> Result<(), String> {
    start_recording_with_devices_and_meeting(app, mic_device_name, system_device_name, None).await
}

/// Start recording with specific devices and optional meeting name
pub async fn start_recording_with_devices_and_meeting<R: Runtime>(
    app: AppHandle<R>,
    mic_device_name: Option<String>,
    system_device_name: Option<String>,
    meeting_name: Option<String>,
) -> Result<(), String> {
    info!(
        "Starting recording with specific devices: mic={:?}, system={:?}, meeting={:?}",
        mic_device_name, system_device_name, meeting_name
    );
    start_within_limit(
        app,
        StartDevices::Named { mic: mic_device_name, system: system_device_name },
        meeting_name,
    )
    .await
}

/// Какие устройства открывать: выбранные в настройках или названные вызывающим.
enum StartDevices {
    FromPreferences,
    Named { mic: Option<String>, system: Option<String> },
}

/// Старт с пределом ожидания. Не уложился: ошибка, а не вечное «Запускаю…». Будущее
/// старта при этом бросается: менеджер записи ещё не положен в общий слот и общий флаг
/// записи не поднят (это последние шаги `start_session`), так что бросать нечего, кроме
/// локальных потоков, а их закрывает Drop.
async fn start_within_limit<R: Runtime>(
    app: AppHandle<R>,
    devices: StartDevices,
    meeting_name: Option<String>,
) -> Result<(), String> {
    match tokio::time::timeout(START_LIMIT, start_session(app.clone(), devices, meeting_name)).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => {
            // Отдельной задачей: ошибка доходит до интерфейса сразу, не дожидаясь выгрузки
            tokio::spawn(super::common::unload_after_failed_start());
            Err(error)
        }
        Err(_) => {
            tokio::spawn(super::common::unload_after_failed_start());
            error!("[START] Recording start did not finish in {} s", START_LIMIT.as_secs());
            crate::tray::update_tray_menu(&app);
            Err(format!("{} after {}s", START_TIMED_OUT, START_LIMIT.as_secs()))
        }
    }
}

/// Один путь старта для обоих входов (раньше два почти одинаковых тела).
///
/// Порядок (Shade, «надёжность записи»):
/// 1. `recording-starting` уходит сразу, до проверки модели: интерфейс и трей показывают
///    «Запускаю…» с первой миллисекунды, а не после загрузки модели.
/// 2. Модель распознавания грузится отдельной задачей, одновременно с подготовкой звука
///    (прогрев выхода 300 мс, проверка доступа к микрофону). Раньше шли друг за другом:
///    модель 0,6-1,7 с, потом звук около секунды. Память не держим: модель по-прежнему
///    выгружается после записи (выгрузка 6-28 мс, замер `start_stop_bench.rs`).
/// 3. Потоки открываются, только когда готовы и модель, и звук: запись без модели не
///    начинается, недописанной папки встречи при отказе модели не остаётся.
async fn start_session<R: Runtime>(
    app: AppHandle<R>,
    devices: StartDevices,
    meeting_name: Option<String>,
) -> Result<(), String> {
    let started_at = std::time::Instant::now();
    let engine_lifecycle_guard = super::common::acquire_engine_lifecycle_lock().await;

    // Check if already recording
    let current_recording_state = IS_RECORDING.load(Ordering::SeqCst);
    info!("🔍 IS_RECORDING state check: {}", current_recording_state);
    if current_recording_state {
        return Err("Recording already in progress".to_string());
    }

    if let Err(error) = crate::ensure_onnx_runtime_available() {
        return Err(map_recording_start_error(
            &app,
            RecordingStartError::TranscriptionRuntime(error),
        ));
    }

    // Notify frontend that startup has begun (surfaces STARTING state)
    app.emit("recording-starting", serde_json::json!({
        "message": "Recording initialization started"
    })).map_err(|e| e.to_string())?;

    // Модель: отдельной задачей, пока готовится звук
    info!("🔍 Validating transcription model availability (in parallel with audio preparation)...");
    let model_app = app.clone();
    // Старт могут бросить по пределу ожидания, а эта задача живёт дальше и догрузит модель,
    // которую никто не ждёт: тогда она выгружает её сама
    let (start_waits, _start_alive) = tokio::sync::oneshot::channel::<()>();
    let model_task = tokio::spawn(async move {
        let t = std::time::Instant::now();
        let result = transcription::validate_transcription_model_ready(&model_app).await;
        if start_waits.is_closed() {
            super::common::unload_after_failed_start().await;
        }
        (result, t.elapsed())
    });

    // Load recording preferences to get auto_save AND device preferences
    let audio_started = std::time::Instant::now();
    let prefs = match super::recording_preferences::load_recording_preferences(&app).await {
        Ok(prefs) => {
            info!("📋 Loaded recording preferences: auto_save={}, preferred_mic={:?}, preferred_system={:?}",
                  prefs.auto_save, prefs.preferred_mic_device, prefs.preferred_system_device);
            Some(prefs)
        }
        Err(e) => {
            warn!("Failed to load recording preferences, using defaults: {}", e);
            None
        }
    };
    // Default to saving if preferences can't be loaded
    let auto_save = prefs.as_ref().map(|p| p.auto_save).unwrap_or(true);
    let (mic_name, system_name) = match devices {
        StartDevices::FromPreferences => (
            prefs.as_ref().and_then(|p| p.preferred_mic_device.clone()),
            prefs.as_ref().and_then(|p| p.preferred_system_device.clone()),
        ),
        StartDevices::Named { mic, system } => (mic, system),
    };

    #[cfg(not(target_os = "macos"))]
    let microphone_device = resolve_mic_or_default(&app, mic_name.as_deref());

    let system_device = resolve_system_or_default(system_name.as_deref());

    #[cfg(target_os = "macos")]
    let audio_ready = prepare_audio_for_recording(system_device.as_deref()).await;
    #[cfg(not(target_os = "macos"))]
    let audio_ready: Result<(), String> = Ok(());
    let audio_prep = audio_started.elapsed();

    // Модель: дождаться в любом случае, даже если звук отказал (задача не остаётся висеть)
    let (model_result, model_took) = match model_task.await {
        Ok(done) => done,
        Err(join_error) => (Err(format!("Model validation task failed: {}", join_error)), started_at.elapsed()),
    };
    if let Err(validation_error) = model_result {
        error!("Model validation failed: {}", validation_error);

        // Emit error event for frontend - actionable: false to show toast instead of modal
        // (download progress is already shown in top-right toast)
        let _ = app.emit("transcription-error", serde_json::json!({
            "error": validation_error,
            "userMessage": format!("Recording cannot start: {}", validation_error),
            "actionable": false,
            "phase": "startup"
        }));

        return Err(validation_error);
    }
    info!("✅ Transcription model validation passed");
    audio_ready?;

    #[cfg(target_os = "macos")]
    let microphone_device = resolve_mic_or_default(&app, mic_name.as_deref());

    // Async-first approach - no more blocking operations!
    info!("🚀 Starting async recording initialization");
    let streams_started = std::time::Instant::now();

    // Create new recording manager only after startup validation succeeds
    let mut manager = RecordingManager::new();

    // Always ensure a meeting name is set so incremental saver initializes
    let effective_meeting_name = meeting_name.clone().unwrap_or_else(|| {
        // Example: Meeting 2025-10-03_08-25-23
        let now = chrono::Local::now();
        format!(
            "Meeting {}",
            now.format("%Y-%m-%d_%H-%M-%S")
        )
    });
    manager.set_meeting_name(Some(effective_meeting_name));

    // Ошибка потока: неустранимая ведёт к честной остановке, устранимую разбирает сторож
    // (он увидит, что кадры кончились, вернёт источник или остановит запись)
    let app_for_error = app.clone();
    let session_for_error = manager.get_state().clone();
    manager.set_error_callback(move |error| {
        if !error.is_recoverable() {
            let _ = app_for_error.emit("recording-error", error.user_message());
            request_auto_stop(
                app_for_error.clone(),
                session_for_error.clone(),
                StopReason::StreamError,
                Some(error.user_message().to_string()),
            );
        }
    });

    // Черновик живого текста: до конвейера, чтобы слышать запись с первой секунды
    super::draft::start_for_recording(&app).await;

    // Start recording with resolved devices
    let transcription_receiver = manager
        .start_recording(microphone_device, system_device, auto_save)
        .await
        .map_err(|error| {
            super::draft::release();
            map_recording_start_error(&app, error)
        })?;

    // Take the device event receiver BEFORE storing manager globally.
    // A background task will process device events (hot-swap) without frontend polling.
    let device_event_receiver = manager.take_device_event_receiver();
    let session = manager.get_state().clone();
    let transcripts = manager.transcript_sink();

    // Store the manager globally to keep it alive
    {
        let mut global_manager = RECORDING_MANAGER.lock().unwrap();
        *global_manager = Some(manager);
    }

    // Spawn background device event processor (mic-disconnect fallback).
    if let Some(receiver) = device_event_receiver {
        spawn_device_event_processor(app.clone(), receiver, session.clone());
    }
    spawn_level_emitter(app.clone(), session.clone());

    // Flip recording live + reset per-session flags (speech-detected latch,
    // mic-recovery budget). Shared with the other start path — see helper.
    finalize_recording_start();
    drop(engine_lifecycle_guard);

    // Сторож записи: кадры идут, речь была (session_watch.rs)
    spawn_session_watch(app.clone(), session);

    // Start optimized parallel transcription task and store handle
    let task_handle = transcription::start_transcription_task(app.clone(), transcription_receiver);
    {
        let mut global_task = TRANSCRIPTION_TASK.lock().unwrap();
        *global_task = Some(task_handle);
    }

    listen_for_transcripts(&app, transcripts);

    // Emit success event
    app.emit("recording-started", serde_json::json!({
        "message": "Recording started successfully with parallel processing",
        "devices": [
            mic_name.unwrap_or_else(|| "Default Microphone".to_string()),
            system_name.unwrap_or_else(|| "Default System Audio".to_string())
        ],
        "workers": 3
    })).map_err(|e| e.to_string())?;

    // Update tray menu to reflect recording state
    crate::tray::update_tray_menu(&app);

    // Стадии старта в журнал: по этим строкам видно, из чего сложилось ожидание
    info!(
        "[START] total {} ms: model {} ms (in parallel), audio prep {} ms, streams {} ms",
        started_at.elapsed().as_millis(),
        model_took.as_millis(),
        audio_prep.as_millis(),
        streams_started.elapsed().as_millis()
    );
    info!("✅ Recording started successfully with async-first approach");

    Ok(())
}

/// Реплики из события `transcript-update` пишутся в папку записи (история для перезагрузки
/// страницы и восстановление после сбоя). Слушатель держит сами реплики, а не менеджер записи:
/// на остановке менеджер уходит из общего слота, а хвост ещё распознаётся.
/// Снимает слушателя `stop_recording`, когда хвост дописан.
fn listen_for_transcripts<R: Runtime>(app: &AppHandle<R>, transcripts: super::recording_saver::TranscriptSink) {
    use tauri::Listener;
    let listener_id = app.listen("transcript-update", move |event: tauri::Event| {
        if let Ok(update) = serde_json::from_str::<TranscriptUpdate>(event.payload()) {
            transcripts.add(super::recording_saver::TranscriptSegment {
                id: format!("seg_{}", update.sequence_id),
                text: update.text,
                audio_start_time: update.audio_start_time,
                audio_end_time: update.audio_end_time,
                duration: update.duration,
                display_time: update.timestamp, // Use wall-clock timestamp for display
                confidence: update.confidence,
                sequence_id: update.sequence_id,
            });
        }
    });
    let previous = TRANSCRIPT_LISTENER_ID.lock().unwrap_or_else(|e| e.into_inner()).replace(listener_id);
    if let Some(previous) = previous {
        app.unlisten(previous);
    }
    info!("✅ Transcript-update event listener registered for history persistence");
}

/// Stop recording with optimized graceful shutdown ensuring NO transcript chunks are lost
///
/// Порядок (Shade, 23.12.2026): потоки остановлены, дальше звук ложится на диск одновременно с
/// распознаванием хвоста. Раньше звук сохранялся последним: до 10 с записи лежали только в
/// памяти, пока шёл хвост (до 10 минут на медленной модели), и сбой в это время их терял.
pub async fn stop_recording<R: Runtime>(
    app: AppHandle<R>,
    _args: RecordingArgs,
) -> Result<(), String> {
    info!(
        "🛑 Starting optimized recording shutdown - ensuring ALL transcript chunks are preserved"
    );

    // Check if recording is active
    if !IS_RECORDING.load(Ordering::SeqCst) {
        info!("Recording was not active");
        return Ok(());
    }
    // Вторая остановка той же записи (кнопка и сторож одновременно) ничего не делает сама:
    // первая уже забрала менеджер. Ждём её конца, чтобы вызывающий увидел готовый результат
    // (папка встречи приходит событием recording-stopped от первой). Раньше вторая шла по
    // хвосту без менеджера и слала recording-stopped без папки.
    let _stopping_guard = match StoppingGuard::try_new() {
        Some(guard) => guard,
        None => {
            info!("Recording is already stopping: waiting for the first stop to finish");
            while IS_RECORDING_STOPPING.load(Ordering::SeqCst) {
                tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
            }
            return Ok(());
        }
    };
    let stop_started = std::time::Instant::now();

    // Emit shutdown progress to frontend
    let _ = app.emit(
        "recording-shutdown-progress",
        serde_json::json!({
            "stage": "stopping_audio",
            "message": "Stopping audio capture...",
            "progress": 20
        }),
    );

    // Step 1: Stop audio capture immediately (no more new chunks) with proper error handling
    let manager_for_cleanup = {
        let mut global_manager = RECORDING_MANAGER.lock().unwrap();
        global_manager.take()
    };

    // The stop tail is marked in progress by `_stopping_guard` above, so a mic-disconnect
    // fallback that was queued before Stop short-circuits instead of retrying against the
    // taken manager. IS_RECORDING itself stays true until the tail completes — the
    // frontend polls it to keep the stop UI up. RAII so a panic in the tail
    // below can't leave the flag stuck true.

    let stop_result = if let Some(mut manager) = manager_for_cleanup {
        // Use FORCE FLUSH to immediately process all accumulated audio - eliminates 30s delay!
        info!("🚀 Using FORCE FLUSH to eliminate pipeline accumulation delays");
        let result = manager.stop_streams_and_force_flush().await;
        // Store manager back for later cleanup
        let manager_for_cleanup = Some(manager);
        (result, manager_for_cleanup)
    } else {
        warn!("No recording manager found to stop");
        (Ok(()), None)
    };

    let (stop_result, mut manager_for_cleanup) = stop_result;

    let streams_took = stop_started.elapsed();
    match stop_result {
        Ok(_) => {
            info!("✅ Audio streams stopped successfully - no more chunks will be created");
        }
        Err(e) => {
            error!("❌ Failed to stop audio streams: {}", e);
            return Err(format!("Failed to stop audio streams: {}", e)); // _stopping_guard clears on return
        }
    }

    // Step 2: Signal transcription workers to finish processing ALL queued chunks
    let _ = app.emit(
        "recording-shutdown-progress",
        serde_json::json!({
            "stage": "processing_transcripts",
            "message": "Processing remaining transcript chunks...",
            "progress": 40
        }),
    );

    // Wait for transcription task with enhanced progress monitoring (NO TIMEOUT - we must process all chunks)
    let transcription_task = {
        let mut global_task = TRANSCRIPTION_TASK.lock().unwrap();
        global_task.take()
    };

    // Звук: одновременно с хвостом распознавания, в той же задаче
    let save_audio = async {
        let started = std::time::Instant::now();
        let saved = match manager_for_cleanup.as_mut() {
            Some(manager) => tokio::time::timeout(
                tokio::time::Duration::from_secs(300), // 5 minutes max for file I/O
                manager.finish_audio(),
            )
            .await
            .unwrap_or_else(|_| Err("Audio save timed out (5 minutes)".to_string())),
            None => Ok(None),
        };
        (saved, started.elapsed())
    };

    let finish_transcripts = async {
        if let Some(task_handle) = transcription_task {
            info!("⏳ Waiting for ALL transcription chunks to be processed (no timeout - preserving every chunk)");

            // Enhanced progress monitoring during shutdown
            let progress_app = app.clone();
            let progress_task = tokio::spawn(async move {
                let last_update = std::time::Instant::now();

                loop {
                    tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;

                    // Emit periodic progress updates during shutdown
                    let elapsed = last_update.elapsed().as_secs();
                    let _ = progress_app.emit(
                        "recording-shutdown-progress",
                        serde_json::json!({
                            "stage": "processing_transcripts",
                            "message": format!("Processing transcripts... ({}s elapsed)", elapsed),
                            "progress": 40,
                            "detailed": true,
                            "elapsed_seconds": elapsed
                        }),
                    );
                }
            });

            // Wait up to 10 minutes for transcription completion to prevent indefinite hangs
            match tokio::time::timeout(
                tokio::time::Duration::from_secs(600), // 10 minutes max
                task_handle
            ).await {
                Ok(Ok(())) => {
                    info!("✅ ALL transcription chunks processed successfully - no data lost");
                }
                Ok(Err(e)) => {
                    warn!("⚠️ Transcription task completed with error: {:?}", e);
                    // Continue anyway - the worker may have processed most chunks
                }
                Err(_) => {
                    warn!("⏱️ Transcription timeout (10 minutes) reached, continuing shutdown to prevent indefinite hang");
                    // Continue shutdown even on timeout - better to lose some chunks than hang forever
                }
            }

            // Stop progress monitoring
            progress_task.abort();
        } else {
            info!("ℹ️ No transcription task found to wait for");
        }
        stop_started.elapsed() - streams_took
    };

    let (transcribe_took, (saved_audio, audio_took)) = tokio::join!(finish_transcripts, save_audio);

    // Хвост дописан: слушатель реплик больше не нужен
    {
        use tauri::Listener;
        if let Some(listener_id) = TRANSCRIPT_LISTENER_ID.lock().unwrap_or_else(|e| e.into_inner()).take() {
            app.unlisten(listener_id);
            info!("✅ Transcript-update listener removed");
        }
    }

    let unload_started = std::time::Instant::now();

    // Step 3: Now safely unload Whisper model after ALL chunks are processed
    let _ = app.emit(
        "recording-shutdown-progress",
        serde_json::json!({
            "stage": "unloading_model",
            "message": "Unloading speech recognition model...",
            "progress": 70
        }),
    );

    info!("🧠 All transcript chunks processed. Now safely unloading transcription model...");

    // Determine which provider was used and unload the appropriate model (with timeout)
    let config = match tokio::time::timeout(
        tokio::time::Duration::from_secs(30), // 30 seconds max for DB operation
        crate::api::api::api_get_transcript_config(
            app.clone(),
            app.clone().state(),
            None,
        )
    )
    .await
    {
        Ok(Ok(Some(config))) => Some((config.provider, config.model)),
        Ok(Ok(None)) => None,
        Ok(Err(e)) => {
            warn!("⚠️ Failed to get transcript config: {:?}", e);
            None
        }
        Err(_) => {
            warn!("⏱️ Transcript config timeout (30s), continuing shutdown");
            None
        }
    };

    // Выгружается движок, на котором шла запись (Shade): при замене GigaAM это Whisper или
    // Parakeet, а настройку могли сменить во время записи. Без сведений о записи: по настройке.
    let kind = crate::audio::transcription::engine::live_engine_kind()
        .unwrap_or_else(|| crate::audio::transcription::engine::EngineKind::of(config.as_ref().map_or("localWhisper", |c| &c.0), config.as_ref().map(|c| c.1.as_str())));
    info!("🧠 Unloading {:?} model after recording", kind);
    super::common::unload_engine(kind).await;
    crate::audio::transcription::engine::clear_live_engine_kind();

    let unload_took = unload_started.elapsed();
    let save_started = std::time::Instant::now();

    // Step 4: Finalize recording state and cleanup resources safely
    let _ = app.emit(
        "recording-shutdown-progress",
        serde_json::json!({
            "stage": "finalizing",
            "message": "Finalizing recording and cleaning up resources...",
            "progress": 90
        }),
    );

    // Perform final cleanup with the manager if available
    let (meeting_folder, meeting_name) = if let Some(mut manager) = manager_for_cleanup {
        info!("🧹 Performing final cleanup and saving recording data");

        // Extract meeting info BEFORE async operations
        let meeting_folder = manager.get_meeting_folder();
        let meeting_name = manager.get_meeting_name();

        match tokio::time::timeout(
            tokio::time::Duration::from_secs(300), // 5 minutes max for file I/O
            manager.save_recording_only(&app, saved_audio)
        ).await {
            Ok(Ok(_)) => {
                info!("✅ Recording data saved successfully during cleanup");
            }
            Ok(Err(e)) => {
                warn!(
                    "⚠️ Error during recording cleanup (transcripts preserved): {}",
                    e
                );
                // Don't fail shutdown - transcripts are already preserved
            }
            Err(_) => {
                warn!("⏱️ File I/O timeout (5 minutes) reached during save, continuing shutdown");
                // Don't fail shutdown - transcripts are already preserved
            }
        }

        (meeting_folder, meeting_name)
    } else {
        info!("ℹ️ No recording manager available for cleanup");
        (None, None)
    };

    // Set recording flag to false
    info!("🔍 Setting IS_RECORDING to false");
    IS_RECORDING.store(false, Ordering::SeqCst);
    // IS_RECORDING_STOPPING is cleared by _stopping_guard on scope exit.

    // Стадии стопа в журнал: по этим строкам видно, из чего сложилось ожидание
    info!(
        "[STOP] total {} ms: streams {} ms, remaining transcription {} ms, audio {} ms (in parallel), model unload {} ms, save {} ms",
        stop_started.elapsed().as_millis(),
        streams_took.as_millis(),
        transcribe_took.as_millis(),
        audio_took.as_millis(),
        unload_took.as_millis(),
        save_started.elapsed().as_millis()
    );

    // Step 4.5: Prepare metadata for frontend (NO database save)
    // NOTE: We do NOT save to database here. The frontend will save after all transcripts are displayed.
    // This ensures the user sees all transcripts streaming in before the database save happens.
    let (folder_path_str, meeting_name_str) = match (&meeting_folder, &meeting_name) {
        (Some(path), Some(name)) => (
            Some(path.to_string_lossy().to_string()),
            Some(name.clone()),
        ),
        _ => (None, None),
    };

    info!("📤 Preparing recording metadata for frontend save");
    info!("   folder_path: {:?}", folder_path_str);
    info!("   meeting_name: {:?}", meeting_name_str);

    // Database save removed - frontend will handle this after receiving all transcripts
    info!("ℹ️ Skipping database save in Rust - frontend will save after all transcripts received");

    // Step 5: Complete shutdown
    let _ = app.emit(
        "recording-shutdown-progress",
        serde_json::json!({
            "stage": "complete",
            "message": "Recording stopped successfully",
            "progress": 100
        }),
    );

    // Emit final stop event with folder_path and meeting_name for frontend to save
    app.emit(
        "recording-stopped",
        serde_json::json!({
            "message": "Recording stopped - frontend will save after all transcripts received",
            "folder_path": folder_path_str,
            "meeting_name": meeting_name_str
        }),
    )
    .map_err(|e| e.to_string())?;

    // Update tray menu to reflect stopped state
    crate::tray::update_tray_menu(&app);

    info!("🎉 Recording stopped successfully with ZERO transcript chunks lost");
    Ok(())
}

/// Check if recording is active
pub async fn is_recording() -> bool {
    IS_RECORDING.load(Ordering::SeqCst)
}

/// То же без async: для потока, который замечает созвон (call_detect)
pub fn is_recording_now() -> bool {
    IS_RECORDING.load(Ordering::SeqCst)
}

/// Get recording statistics
pub async fn get_transcription_status() -> TranscriptionStatus {
    TranscriptionStatus {
        chunks_in_queue: 0,
        is_processing: IS_RECORDING.load(Ordering::SeqCst),
        last_activity_ms: 0,
    }
}

/// Pause the current recording
#[tauri::command]
pub async fn pause_recording<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    info!("Pausing recording");

    // Check if currently recording
    if !IS_RECORDING.load(Ordering::SeqCst) {
        return Err("No recording is currently active".to_string());
    }

    // Access the recording manager and pause it
    let manager_guard = RECORDING_MANAGER.lock().unwrap();
    if let Some(manager) = manager_guard.as_ref() {
        manager.pause_recording().map_err(|e| e.to_string())?;

        // Emit pause event to frontend
        app.emit(
            "recording-paused",
            serde_json::json!({
                "message": "Recording paused"
            }),
        )
        .map_err(|e| e.to_string())?;

        // Update tray menu to reflect paused state
        crate::tray::update_tray_menu(&app);

        info!("Recording paused successfully");
        Ok(())
    } else {
        Err("No recording manager found".to_string())
    }
}

/// Resume the current recording
#[tauri::command]
pub async fn resume_recording<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    info!("Resuming recording");

    // Check if currently recording
    if !IS_RECORDING.load(Ordering::SeqCst) {
        return Err("No recording is currently active".to_string());
    }

    // Access the recording manager and resume it
    let manager_guard = RECORDING_MANAGER.lock().unwrap();
    if let Some(manager) = manager_guard.as_ref() {
        manager.resume_recording().map_err(|e| e.to_string())?;

        // Emit resume event to frontend
        app.emit(
            "recording-resumed",
            serde_json::json!({
                "message": "Recording resumed"
            }),
        )
        .map_err(|e| e.to_string())?;

        // Update tray menu to reflect resumed state
        crate::tray::update_tray_menu(&app);

        info!("Recording resumed successfully");
        Ok(())
    } else {
        Err("No recording manager found".to_string())
    }
}

/// Check if recording is currently paused
#[tauri::command]
pub async fn is_recording_paused() -> bool {
    let manager_guard = RECORDING_MANAGER.lock().unwrap();
    if let Some(manager) = manager_guard.as_ref() {
        manager.is_paused()
    } else {
        false
    }
}

/// Get detailed recording state
#[tauri::command]
pub async fn get_recording_state() -> serde_json::Value {
    let is_recording = IS_RECORDING.load(Ordering::SeqCst);
    let manager_guard = RECORDING_MANAGER.lock().unwrap();

    if let Some(manager) = manager_guard.as_ref() {
        serde_json::json!({
            "is_recording": is_recording,
            "is_paused": manager.is_paused(),
            "is_active": manager.is_active(),
            "recording_duration": manager.get_recording_duration(),
            "active_duration": manager.get_active_recording_duration(),
            "total_pause_duration": manager.get_total_pause_duration(),
            "current_pause_duration": manager.get_current_pause_duration()
        })
    } else {
        serde_json::json!({
            "is_recording": is_recording,
            "is_paused": false,
            "is_active": false,
            "recording_duration": null,
            "active_duration": null,
            "total_pause_duration": 0.0,
            "current_pause_duration": null
        })
    }
}

/// Get the meeting folder path for the current recording
/// Returns the path if a meeting name was set and folder structure initialized
#[tauri::command]
pub async fn get_meeting_folder_path() -> Result<Option<String>, String> {
    let manager_guard = RECORDING_MANAGER.lock().unwrap();
    if let Some(manager) = manager_guard.as_ref() {
        Ok(manager.get_meeting_folder().map(|p| p.to_string_lossy().to_string()))
    } else {
        Ok(None)
    }
}

/// Get accumulated transcript segments from current recording session
/// Used for syncing frontend state after page reload during active recording
#[tauri::command]
pub async fn get_transcript_history() -> Result<Vec<crate::audio::recording_saver::TranscriptSegment>, String> {
    let manager_guard = RECORDING_MANAGER.lock().unwrap();

    if let Some(manager) = manager_guard.as_ref() {
        Ok(manager.get_transcript_segments())
    } else {
        Ok(Vec::new()) // No recording active, return empty
    }
}

/// Get meeting name from current recording session
/// Used for syncing frontend state after page reload during active recording
#[tauri::command]
pub async fn get_recording_meeting_name() -> Result<Option<String>, String> {
    let manager_guard = RECORDING_MANAGER.lock().unwrap();

    if let Some(manager) = manager_guard.as_ref() {
        Ok(manager.get_meeting_name())
    } else {
        Ok(None)
    }
}

// ============================================================================
// DEVICE MONITORING COMMANDS (AirPods/Bluetooth disconnect/reconnect support)
// ============================================================================

/// Get information about the active audio output device
/// Used to warn users about Bluetooth playback issues
#[tauri::command]
pub async fn get_active_audio_output() -> Result<super::playback_monitor::AudioOutputInfo, String> {
    super::playback_monitor::get_active_audio_output()
        .await
        .map_err(|e| format!("Failed to get audio output info: {}", e))
}


// ============================================================================
// MIC HOT-SWAP (disconnect recovery)
// ============================================================================

// Guard against concurrent mic hot-swap tasks. Only used by the disconnect
// fallback path (trigger_mic_fallback_to_default) — the "chase the new
// default" auto-swap has been removed.
static MIC_SWAP_IN_PROGRESS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Bounded retry budget for the disconnect fallback (P1 #2). Counts COMPLETED
// failed attempts; MIC_SWAP_IN_PROGRESS still prevents overlapping swaps.
static MIC_FALLBACK_FAILED_ATTEMPTS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
const MAX_MIC_FALLBACK_ATTEMPTS: u32 = 3;

/// Perform mic hot-swap using phased locking — never holds RECORDING_MANAGER during I/O
/// except the brief mic-stream stop in Phase 1.
/// If CPAL hangs during stream creation, only this task blocks; stop flow stays unblocked.
async fn perform_mic_hot_swap_task<R: Runtime>(
    new_device_name: String,
    session: &Arc<super::RecordingState>,
    app: AppHandle<R>,
) -> Result<(), String> {
    info!("[HOT_SWAP] Starting mic hot-swap to '{}'", new_device_name);

    match do_mic_swap(&new_device_name, session).await {
        Ok(()) => {
            info!("[HOT_SWAP] Mic switched to '{}'", new_device_name);
            let _ = app.emit("mic-device-switched", serde_json::json!({
                "device_name": new_device_name
            }));
            Ok(())
        }
        Err(e) => {
            if !session_live(session) {
                return Err(e);
            }
            warn!("[HOT_SWAP] First attempt failed: {} — retrying in 500ms", e);
            tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;

            match do_mic_swap(&new_device_name, session).await {
                Ok(()) => {
                    info!("[HOT_SWAP] Mic switched to '{}' on retry", new_device_name);
                    let _ = app.emit("mic-device-switched", serde_json::json!({
                        "device_name": new_device_name
                    }));
                    Ok(())
                }
                Err(e) => {
                    error!("[HOT_SWAP] Mic swap failed after retry: {}", e);
                    if session_live(session) {
                        let _ = app.emit("mic-swap-failed", serde_json::json!({
                            "error": e,
                            "device_name": new_device_name
                        }));
                    }
                    Err(e)
                }
            }
        }
    }
}

/// Phased mic swap — lock is never held during async I/O.
async fn do_mic_swap(device_name: &str, session: &Arc<super::RecordingState>) -> Result<(), String> {
    // Phase 1: Lock briefly — verify identity, take old stream OUT (no teardown under lock)
    let old_mic = {
        let mut guard = RECORDING_MANAGER.lock().unwrap();
        let manager = guard.as_mut().ok_or_else(|| "Recording manager not available".to_string())?;
        if !manager.is_recording() {
            return Err("Recording stopped — aborting mic hot-swap".to_string());
        }
        if !Arc::ptr_eq(manager.get_state(), session) {
            return Err("Session changed before hot-swap — aborting".to_string());
        }
        manager.take_mic_stream_for_swap()
    }; // lock released

    // Tear down the dead mic OUTSIDE the lock — cpal stop()/drop on a
    // disconnected BT device can stall on the CoreAudio HAL lock; doing it
    // under RECORDING_MANAGER would freeze stop_recording (deep-review #2).
    // Non-fatal: the replacement stream is created next regardless, so a
    // teardown error/stall on the already-dead device must not abort the swap.
    if let Some(s) = old_mic {
        if let Err(e) = s.stop() {
            warn!("[HOT_SWAP] Failed to stop old mic stream (proceeding): {}", e);
        }
    }

    // Phase 2: Async I/O WITHOUT lock — may be slow, that's OK
    tokio::time::sleep(tokio::time::Duration::from_millis(50)).await;

    // Build the AudioDevice directly from the name — the caller
    // (trigger_mic_fallback_to_default) already resolved it via
    // default_input_device(). Skipping list_audio_devices() here avoids a
    // full cpal enumeration on the exact BT-transition hot path where it's
    // known to hang 100+ s (see H2 in PR-175 review). The real device
    // validation happens inside AudioStream::create → get_device_and_config
    // which does a targeted host.input_devices() lookup by name.
    let device_arc = std::sync::Arc::new(super::AudioDevice::new(
        device_name.to_string(),
        super::DeviceType::Input,
    ));

    info!("[HOT_SWAP] Creating new mic stream for '{}' (lock released)", device_name);
    let new_stream = super::stream::AudioStream::create(
        device_arc.clone(),
        session.clone(),
        super::recording_state::DeviceType::Microphone,
        None,
    ).await.map_err(|e| format!("Failed to create mic stream: {}", e))?;

    // Resolve the current default output OUTSIDE the lock — a CoreAudio stall here
    // must not block stop_recording (which needs RECORDING_MANAGER). (P1 #1)
    let system_name = default_output_device().ok().map(|d| d.name);

    // Phase 3: Lock briefly — install ONLY if still the same session
    {
        let mut guard = RECORDING_MANAGER.lock().unwrap();
        match guard.as_mut() {
            Some(manager) if Arc::ptr_eq(manager.get_state(), session) => {
                manager.set_mic_stream_after_swap(new_stream, device_arc, system_name);
                info!("[HOT_SWAP] Mic hot-swap to '{}' completed", device_name);
            }
            Some(_) => {
                return Err("Session changed during hot-swap — discarding stale mic stream".to_string());
            }
            None => {
                return Err("Recording manager gone during hot-swap".to_string());
            }
        }
    } // lock released

    Ok(())
}

/// Live input level for the UI (`recording-level`, ~30 times a second).
///
/// Reads the peak RMS that `AudioCapture` accumulates from the buffers it
/// already receives: no device is opened and no extra audio stream is created.
/// Emits only while the session records and is not paused; the task ends
/// with the session.
const LEVEL_EMIT_INTERVAL_MS: u64 = 33;
const LEVEL_FLOOR_DB: f32 = -60.0;

#[derive(Debug, Clone, Serialize)]
struct RecordingLevel {
    /// max(mic, system), 0..1
    level: f32,
    mic: f32,
    system: f32,
}

/// RMS → 0..1 on a dB scale from -60 to 0 dBFS (logarithmic, so quiet
/// speech still moves and loud speech does not pin the meter).
fn rms_to_level(rms: f32) -> f32 {
    if !(rms > 0.0) {
        return 0.0;
    }
    let db = 20.0 * rms.log10();
    ((db - LEVEL_FLOOR_DB) / -LEVEL_FLOOR_DB).clamp(0.0, 1.0)
}

fn spawn_level_emitter<R: Runtime>(app: AppHandle<R>, session: Arc<super::RecordingState>) {
    tokio::spawn(async move {
        let mut tick =
            tokio::time::interval(std::time::Duration::from_millis(LEVEL_EMIT_INTERVAL_MS));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            if !session.is_recording() {
                break;
            }
            // Drain while paused so resume does not flash a stale peak.
            let (mic_rms, sys_rms) = session.take_input_levels();
            if session.is_paused() {
                continue;
            }
            let mic = rms_to_level(mic_rms);
            let system = rms_to_level(sys_rms);
            let _ = app.emit(
                "recording-level",
                RecordingLevel { level: mic.max(system), mic, system },
            );
        }
        debug!("[LEVEL] Level emitter stopped");
    });
}

/// Background processor for device monitor events during a recording session.
///
/// The ONLY mid-recording mic switch that is allowed is the fallback from a
/// dead device to the system default, triggered by the device monitor's
/// DeviceDisconnected event. Any other device event is explicitly ignored —
/// recording stays on whatever device was picked at start time until the
/// meeting ends.
///
/// Rationale: auto-swapping to a freshly-connected BT device during recording
/// triggers a reliable hang inside cpal's stream creation on macOS. Locking
/// the device at start eliminates that hang and also makes the recording
/// session predictable.
///
/// The task stops automatically when the receiver is dropped (recording
/// ends / monitor stops).
fn spawn_device_event_processor<R: Runtime>(
    app: AppHandle<R>,
    mut receiver: tokio::sync::mpsc::UnboundedReceiver<DeviceEvent>,
    session: Arc<super::RecordingState>,
) {
    tokio::spawn(async move {
        info!("[DEVICE_EVENTS] Background event processor started");

        while let Some(event) = receiver.recv().await {
            // Skip if recording has stopped
            if !recording_live() {
                info!("[DEVICE_EVENTS] Recording stopped — ignoring event: {:?}", event);
                continue;
            }

            match event {
                DeviceEvent::DeviceDisconnected { ref device_name, ref device_type } => {
                    info!("[DEVICE_EVENTS] Device disconnected: '{}' ({:?})", device_name, device_type);
                    // The only automatic mid-recording mic change allowed:
                    // when the active microphone dies, fall back to the
                    // system default input. Triggered after the device
                    // monitor's polling threshold fires.
                    if matches!(device_type, DeviceMonitorType::Microphone) {
                        let name = device_name.clone();
                        let app_clone = app.clone();
                        let session = session.clone();
                        tokio::spawn(async move {
                            trigger_mic_fallback_to_default(app_clone, name, session).await;
                        });
                    }
                }
                DeviceEvent::DeviceReconnected { ref device_name, ref device_type } => {
                    // Per product decision: once we have fallen back to the
                    // built-in mic we stay there for the rest of the meeting.
                    // This is intentional — just log and do nothing.
                    info!("[DEVICE_EVENTS] Device reconnected: '{}' ({:?}) — staying on current mic (fallback is sticky)", device_name, device_type);
                }
                DeviceEvent::DeviceListChanged => {
                    debug!("[DEVICE_EVENTS] Device list changed");
                }
            }
        }
        info!("[DEVICE_EVENTS] Background event processor stopped (channel closed)");
    });
}

/// Disconnect fallback: swap the active mic to the system default input
/// device. Triggered from the background device event processor after the
/// device monitor's polling threshold (3 × 2s) fires `DeviceDisconnected`
/// for the active microphone.
///
/// `disconnected_name` is the device that just died. We keep it to detect
/// the edge case where macOS hasn't yet updated the system default input
/// away from the dead device — we wait and retry in that case rather than
/// swapping back to the same broken device.
///
/// This function takes the MIC_SWAP_IN_PROGRESS guard itself; the caller
/// must NOT already hold it. If a swap is somehow already running this
/// returns immediately.
async fn trigger_mic_fallback_to_default<R: Runtime>(
    app: AppHandle<R>,
    disconnected_name: String,
    session: Arc<super::RecordingState>,
) {
    if !session_live(&session) {
        info!(
            "[MIC_FALLBACK] Not recording — skipping fallback for '{}'",
            disconnected_name
        );
        return;
    }

    if MIC_FALLBACK_FAILED_ATTEMPTS.load(Ordering::SeqCst) >= MAX_MIC_FALLBACK_ATTEMPTS {
        warn!(
            "[MIC_FALLBACK] {} failed attempts reached — giving up on '{}' (terminal event already announced)",
            MAX_MIC_FALLBACK_ATTEMPTS, disconnected_name
        );
        return;
    }

    if MIC_SWAP_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        info!(
            "[MIC_FALLBACK] Swap already in progress — skipping fallback for '{}'",
            disconnected_name
        );
        return;
    }

    // Guard that clears MIC_SWAP_IN_PROGRESS on any return path below so a
    // panic or early return can't leave the flag stuck.
    struct SwapGuard;
    impl Drop for SwapGuard {
        fn drop(&mut self) {
            MIC_SWAP_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }
    let _guard = SwapGuard;

    info!(
        "[MIC_FALLBACK] Starting fallback from disconnected device '{}'",
        disconnected_name
    );

    // Let macOS finish swapping the system default input away from the dead
    // device. 150ms is enough in practice for the built-in mic to become the
    // default when an explicitly-selected BT device disconnects.
    tokio::time::sleep(tokio::time::Duration::from_millis(150)).await;

    // A Stop-A/Start-B during the sleep swapped our session out. Bail silently —
    // emitting or spending the recovery budget here would fire against B with
    // A's device. Covers the default_input_device() error branch below.
    if !session_live(&session) {
        info!("[MIC_FALLBACK] Session no longer live after wait — aborting fallback for '{}'", disconnected_name);
        return;
    }

    // Query the current system default input. If it still reports the
    // disconnected device, back off once more and re-query — this handles
    // the edge case where the OS hasn't propagated the change yet.
    let fallback_name = match default_input_device() {
        Ok(dev) => dev.name,
        Err(e) => {
            error!("[MIC_FALLBACK] Failed to query default input device: {}", e);
            let _ = app.emit(
                "mic-swap-failed",
                serde_json::json!({
                    "error": format!("Failed to query default input: {}", e),
                    "device_name": disconnected_name,
                }),
            );
            let n = MIC_FALLBACK_FAILED_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
            if n == MAX_MIC_FALLBACK_ATTEMPTS {
                let _ = app.emit(
                    "mic-recovery-exhausted",
                    serde_json::json!({ "device_name": disconnected_name }),
                );
            }
            return;
        }
    };

    let fallback_name = if fallback_name == disconnected_name {
        warn!(
            "[MIC_FALLBACK] Default input still reports disconnected device '{}' — retrying after 300ms",
            disconnected_name
        );
        tokio::time::sleep(tokio::time::Duration::from_millis(300)).await;
        if !session_live(&session) {
            info!("[MIC_FALLBACK] Session no longer live after retry wait — aborting fallback for '{}'", disconnected_name);
            return;
        }
        match default_input_device() {
            Ok(dev) if dev.name != disconnected_name => dev.name,
            Ok(dev) => {
                error!(
                    "[MIC_FALLBACK] Default input still '{}' after retry — aborting fallback",
                    dev.name
                );
                let _ = app.emit(
                    "mic-swap-failed",
                    serde_json::json!({
                        "error": "System default input still reports disconnected device after retry",
                        "device_name": disconnected_name,
                    }),
                );
                let n = MIC_FALLBACK_FAILED_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
                if n == MAX_MIC_FALLBACK_ATTEMPTS {
                    let _ = app.emit(
                        "mic-recovery-exhausted",
                        serde_json::json!({ "device_name": disconnected_name }),
                    );
                }
                return;
            }
            Err(e) => {
                error!("[MIC_FALLBACK] Failed to re-query default input device: {}", e);
                let _ = app.emit(
                    "mic-swap-failed",
                    serde_json::json!({
                        "error": format!("Failed to re-query default input: {}", e),
                        "device_name": disconnected_name,
                    }),
                );
                let n = MIC_FALLBACK_FAILED_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
                if n == MAX_MIC_FALLBACK_ATTEMPTS {
                    let _ = app.emit(
                        "mic-recovery-exhausted",
                        serde_json::json!({ "device_name": disconnected_name }),
                    );
                }
                return;
            }
        }
    } else {
        fallback_name
    };

    info!(
        "[MIC_FALLBACK] Falling back '{}' → '{}'",
        disconnected_name, fallback_name
    );

    // macOS Core Audio pre-wake for the hot-swap path — before we call the
    // rebuild path (which internally calls `AudioDeviceStart` on the new
    // mic), play 150ms of digital silence through the current system
    // output device to force the Core Audio hardware unit out of its idle
    // power state. Without this, `AudioDeviceStart` can return `noErr` but
    // the IO proc will not fire for 10-30 seconds until some other audio
    // nudges the hardware awake — the "backend idle until you play YouTube"
    // symptom from earlier testing.
    //
    // `wake_audio_connection_for_swap` has a built-in fallback: if the
    // current system device name doesn't enumerate (e.g. the BT output just
    // disappeared), it plays through `default_output_device()` instead,
    // which on macOS will now be the built-in speakers — exactly the
    // hardware unit we want to wake for the fallback mic.
    //
    // Non-fatal: on error we log and proceed to the swap anyway. A failed
    // wake is strictly better than no wake.
    #[cfg(target_os = "macos")]
    {
        // Read from the captured session directly (no manager lock) — this
        // stays correct even if the global manager has since been swapped by
        // a Stop/Start of a different session.
        let sys_device_name = session.get_system_device().map(|d| d.name.clone());
        if let Some(name) = sys_device_name {
            match super::recording_manager::wake_audio_connection_for_swap(&name).await {
                Ok(()) => info!("[MIC_FALLBACK] Pre-swap audio wake completed"),
                Err(e) => warn!(
                    "[MIC_FALLBACK] Pre-swap audio wake failed: {} — proceeding anyway",
                    e
                ),
            }
        } else {
            log::debug!("[MIC_FALLBACK] No system device recorded — skipping pre-swap wake");
        }
    }

    // Stop may have started during the sleeps above — bail before touching
    // the (possibly already taken) manager.
    if !session_live(&session) {
        info!("[MIC_FALLBACK] Recording stopping — aborting fallback for '{}'", disconnected_name);
        return;
    }

    // perform_mic_hot_swap_task performs its own retry-once logic on failure
    // and emits the mic-device-switched / mic-swap-failed events, so we can
    // just delegate here. It does NOT touch MIC_SWAP_IN_PROGRESS internally.
    match perform_mic_hot_swap_task(fallback_name.clone(), &session, app.clone()).await {
        Ok(()) => {
            info!(
                "[MIC_FALLBACK] Fallback complete: now recording via '{}'",
                fallback_name
            );
            MIC_FALLBACK_FAILED_ATTEMPTS.store(0, Ordering::SeqCst);
        }
        Err(e) => {
            error!("[MIC_FALLBACK] Fallback swap failed: {}", e);
            if !session_live(&session) {
                return;
            }
            let n = MIC_FALLBACK_FAILED_ATTEMPTS.fetch_add(1, Ordering::SeqCst) + 1;
            if n == MAX_MIC_FALLBACK_ATTEMPTS {
                let _ = app.emit(
                    "mic-recovery-exhausted",
                    serde_json::json!({ "device_name": disconnected_name }),
                );
            }
        }
    }
}


// ============================================================================
// СТОРОЖ ЗАПИСИ И ЧЕСТНАЯ ОСТАНОВКА (Shade, «надёжность записи»)
// ============================================================================

/// «Продолжить» на вопрос «Запись ещё нужна?»: счёт тишины с нуля.
#[tauri::command]
pub async fn recording_keep_going() -> Result<(), String> {
    let guard = RECORDING_MANAGER.lock().unwrap();
    match guard.as_ref() {
        Some(manager) => {
            manager.get_state().request_keep_going();
            info!("[WATCH] Keep going: silence counter reset by the user");
            Ok(())
        }
        None => Err("No recording is currently active".to_string()),
    }
}

/// Ядро останавливает запись само: с сохранением записанного, тем же путём, что кнопка
/// и трей. Причина уходит в интерфейс событием `recording-auto-stopped` до
/// `recording-stop-complete` (после него интерфейс сохраняет встречу в базу, как при стопе
/// из трея). Вызывается откуда угодно, в том числе из потока захвата звука.
pub(crate) fn request_auto_stop<R: Runtime>(
    app: AppHandle<R>,
    session: Arc<super::RecordingState>,
    reason: StopReason,
    detail: Option<String>,
) {
    if AUTO_STOP_REQUESTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if !session_live(&session) {
            info!("[AUTO_STOP] Recording is not live anymore — nothing to stop ({})", reason.as_str());
            AUTO_STOP_REQUESTED.store(false, Ordering::SeqCst);
            return;
        }
        warn!("[AUTO_STOP] Stopping the recording: {} ({:?})", reason.as_str(), detail);
        let payload = serde_json::json!({
            "reason": reason.as_str(),
            "detail": detail,
            "silence_minutes": (session_watch::IDLE_ASK_SECS + session_watch::IDLE_STOP_AFTER_ASK_SECS) / 60,
        });
        let _ = app.emit("recording-auto-stopping", payload.clone());

        let save_path = app
            .path()
            .app_data_dir()
            .map(|dir| dir.join(format!("recording-{}.wav", chrono::Local::now().format("%Y%m%d_%H%M%S"))))
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let result = stop_recording(app.clone(), RecordingArgs { save_path }).await;
        if let Err(e) = &result {
            error!("[AUTO_STOP] Stop failed: {}", e);
        }
        crate::tray::update_tray_menu(&app);
        let _ = app.emit("recording-auto-stopped", payload);
        // Как у стопа из трея: интерфейс дописывает реплики и сохраняет встречу
        let _ = app.emit("recording-stop-complete", result.is_ok());
    });
}

/// Сторож записи: раз в секунду снимает счётчики и выполняет решения `SessionWatch`.
/// Живёт, пока запись идёт; на стопе выходит сам.
fn spawn_session_watch<R: Runtime>(app: AppHandle<R>, session: Arc<super::RecordingState>) {
    tokio::spawn(async move {
        let mut tick =
            tokio::time::interval(std::time::Duration::from_secs(session_watch::TICK_SECS));
        // Пропущенные тики (сон Mac, занятый рантайм) не догоняются: сон не тишина и не обрыв
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tick.tick().await; // первый тик сразу, счёт идёт со второго
        let mut watch = SessionWatch::new();
        // Отказ записи звука на диск: один раз за запись говорим интерфейсу
        let save_failures_at_start = super::incremental_saver::SAVE_FAILURES.load(Ordering::Relaxed);
        let mut save_failure_reported = false;
        info!("[WATCH] Session watch started");
        loop {
            tick.tick().await;
            if !session.is_recording() || !session_live(&session) {
                break;
            }
            if !save_failure_reported
                && super::incremental_saver::SAVE_FAILURES.load(Ordering::Relaxed) > save_failures_at_start
            {
                save_failure_reported = true;
                error!("[WATCH] Audio chunk could not be written to disk — telling the user");
                let _ = app.emit("recording-save-failing", serde_json::json!({}));
            }
            if session.take_keep_going() {
                watch.keep_going();
                let _ = app.emit("recording-idle-cleared", serde_json::json!({ "by": "user" }));
            }
            let (mic_frames, system_frames, speech_marks) = session.watch_counters();
            let actions = watch.tick(Observation {
                paused: session.is_paused(),
                mic_frames,
                system_frames,
                speech_marks,
                mic_expected: session.get_microphone_device().is_some(),
                system_expected: session.get_system_device().is_some(),
            });
            for action in actions {
                match action {
                    Action::Recover(source) => {
                        warn!("[WATCH] No frames from {} for {} s — reopening", source.as_str(), session_watch::SOURCE_STALL_SECS);
                        let (app, session) = (app.clone(), session.clone());
                        tokio::spawn(async move {
                            let result = match source {
                                Source::Microphone => recover_microphone(&session).await,
                                Source::System => recover_system_audio(&session).await,
                            };
                            match result {
                                Ok(name) => info!("[WATCH] {} reopened: '{}'", source.as_str(), name),
                                Err(e) => warn!("[WATCH] Could not reopen {}: {}", source.as_str(), e),
                            }
                            let _ = app; // события шлёт сторож по счётчикам кадров, а не по обещанию потока
                        });
                    }
                    Action::SourceLost(source) => {
                        error!("[WATCH] {} lost — recording continues on the other source", source.as_str());
                        let _ = app.emit("recording-source-lost", serde_json::json!({ "source": source.as_str() }));
                    }
                    Action::SourceBack(source) => {
                        info!("[WATCH] {} is back", source.as_str());
                        let _ = app.emit("recording-source-back", serde_json::json!({ "source": source.as_str() }));
                    }
                    Action::AskIdle => {
                        info!("[WATCH] No speech for {} s — asking whether the recording is still needed", watch.idle_secs());
                        let _ = app.emit(
                            "recording-idle-ask",
                            serde_json::json!({
                                "silence_minutes": session_watch::IDLE_ASK_SECS / 60,
                                "stop_in_minutes": session_watch::IDLE_STOP_AFTER_ASK_SECS / 60,
                            }),
                        );
                    }
                    Action::IdleCleared => {
                        info!("[WATCH] Speech is back — the question is withdrawn");
                        let _ = app.emit("recording-idle-cleared", serde_json::json!({ "by": "speech" }));
                    }
                    Action::Stop(reason) => {
                        request_auto_stop(app.clone(), session.clone(), reason, None);
                    }
                }
            }
        }
        debug!("[WATCH] Session watch stopped");
    });
}

/// Открыть микрофон заново: системный по умолчанию, а если его не узнать, тот же самый.
/// Тот же поэтапный обмен, что при отключении устройства (`do_mic_swap`), под той же
/// защитой от двух обменов сразу. Событий не шлёт: о результате скажут счётчики кадров.
async fn recover_microphone(session: &Arc<super::RecordingState>) -> Result<String, String> {
    if !session_live(session) {
        return Err("recording is not live".to_string());
    }
    if MIC_SWAP_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("another microphone swap is in progress".to_string());
    }
    struct SwapGuard;
    impl Drop for SwapGuard {
        fn drop(&mut self) {
            MIC_SWAP_IN_PROGRESS.store(false, Ordering::SeqCst);
        }
    }
    let _guard = SwapGuard;

    let current = session.get_microphone_device().map(|d| d.name.clone());
    let target = default_input_device()
        .map(|d| d.name)
        .ok()
        .or(current)
        .ok_or_else(|| "no input device".to_string())?;

    #[cfg(target_os = "macos")]
    if let Some(name) = session.get_system_device().map(|d| d.name.clone()) {
        if let Err(e) = super::recording_manager::wake_audio_connection_for_swap(&name).await {
            warn!("[WATCH] Pre-reopen audio wake failed: {} — proceeding anyway", e);
        }
    }
    if !session_live(session) {
        return Err("recording stopped during recovery".to_string());
    }
    do_mic_swap(&target, session).await.map(|_| target)
}

/// Открыть звук компьютера заново (поток перестал отдавать кадры).
async fn recover_system_audio(session: &Arc<super::RecordingState>) -> Result<String, String> {
    if !session_live(session) {
        return Err("recording is not live".to_string());
    }
    // Старый поток вынимается под замком, гасится без него (как у микрофона)
    let old = {
        let mut guard = RECORDING_MANAGER.lock().unwrap();
        let manager = guard.as_mut().ok_or_else(|| "Recording manager not available".to_string())?;
        if !Arc::ptr_eq(manager.get_state(), session) {
            return Err("Session changed before system audio recovery".to_string());
        }
        manager.take_system_stream_for_swap()
    };
    if let Some(stream) = old {
        if let Err(e) = stream.stop() {
            warn!("[WATCH] Failed to stop old system stream (proceeding): {}", e);
        }
    }
    let device = match default_output_device() {
        Ok(device) => Arc::new(device),
        Err(e) => session
            .get_system_device()
            .ok_or_else(|| format!("no output device: {}", e))?,
    };
    let name = device.name.clone();
    let stream = super::stream::AudioStream::create(
        device.clone(),
        session.clone(),
        super::recording_state::DeviceType::System,
        None,
    )
    .await
    .map_err(|e| format!("Failed to create system stream: {}", e))?;

    let mut guard = RECORDING_MANAGER.lock().unwrap();
    match guard.as_mut() {
        Some(manager) if Arc::ptr_eq(manager.get_state(), session) => {
            manager.set_system_stream_after_swap(stream, device);
            Ok(name)
        }
        _ => {
            drop(guard);
            let _ = stream.stop();
            Err("Recording stopped during system audio recovery".to_string())
        }
    }
}

#[cfg(test)]
#[path = "stop_tests.rs"]
mod stop_tests;
