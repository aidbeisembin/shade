//! Остановка записи целиком, без модели и без микрофона: файл вместо микрофона
//! (`file_mic.rs`), вместо распознавания задача, которая отдаёт последнюю реплику с опозданием.

use super::*;
use crate::audio::{file_mic, recording_bench, recording_preferences::TEST_RECORDINGS_FOLDER};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{Listener, Manager};

/// Общие флаги записи, источник звука и папка записей одни на процесс.
static SESSION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn write_wav(path: &Path, seconds: usize) {
    let samples: Vec<u8> = (0..seconds * 48_000)
        .flat_map(|i| (((i as f32 * 0.05).sin() * 6000.0) as i16).to_le_bytes())
        .collect();
    let mut wav = Vec::with_capacity(44 + samples.len());
    wav.extend(b"RIFF");
    wav.extend((36 + samples.len() as u32).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    for v in [1u16, 1] {
        wav.extend(v.to_le_bytes());
    }
    wav.extend(48_000u32.to_le_bytes());
    wav.extend(96_000u32.to_le_bytes());
    for v in [2u16, 16] {
        wav.extend(v.to_le_bytes());
    }
    wav.extend(b"data");
    wav.extend((samples.len() as u32).to_le_bytes());
    wav.extend(samples);
    std::fs::write(path, wav).unwrap();
}

fn update(sequence_id: u64, text: &str) -> TranscriptUpdate {
    TranscriptUpdate {
        text: text.into(),
        timestamp: "14:30:05".into(),
        source: "Audio".into(),
        sequence_id,
        chunk_start_time: 0.0,
        is_partial: false,
        confidence: 0.9,
        audio_start_time: sequence_id as f64,
        audio_end_time: sequence_id as f64 + 1.0,
        duration: 1.0,
    }
}

struct Session {
    app: recording_bench::App,
    folder: PathBuf,
    stats: std::sync::Arc<file_mic::Stats>,
    transcripts_ready: tokio::sync::mpsc::UnboundedReceiver<crate::audio::AudioChunk>,
}

/// Запись идёт: те же шаги, что в `start_session`, но без модели.
async fn recording(dir: &Path) -> Session {
    let wav = dir.join("mic.wav");
    write_wav(&wav, 5);
    *TEST_RECORDINGS_FOLDER.lock().unwrap() = Some(dir.join("records"));
    let stats = std::sync::Arc::new(file_mic::Stats::default());
    file_mic::set(Some(file_mic::Source { wav, speed: 1.0, stats: stats.clone() }));
    let app = recording_bench::app_at(Some(&dir.join("data"))).await;
    let mut manager = RecordingManager::new();
    manager.set_meeting_name(Some("Остановка".into()));
    let mic = std::sync::Arc::new(crate::audio::AudioDevice::new("file".into(), crate::audio::DeviceType::Input));
    let transcripts_ready = manager.start_recording(Some(mic), None, true).await.expect("start");
    let folder = manager.get_meeting_folder().expect("folder");
    listen_for_transcripts(app.handle(), manager.transcript_sink());
    *RECORDING_MANAGER.lock().unwrap() = Some(manager);
    finalize_recording_start();
    Session { app, folder, stats, transcripts_ready }
}

fn clear() {
    file_mic::set(None);
    *TEST_RECORDINGS_FOLDER.lock().unwrap() = None;
}

fn texts(folder: &Path) -> Vec<String> {
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("transcripts.json")).unwrap()).unwrap();
    json["segments"].as_array().unwrap().iter().map(|s| s["text"].as_str().unwrap().to_string()).collect()
}

/// Распознавание хвоста идёт 1,5 с после остановки. К этому времени звук уже лежит в
/// `audio.mp4`, а реплика, пришедшая последней, попадает в `transcripts.json`.
#[tokio::test(flavor = "multi_thread")]
async fn stop_saves_audio_before_the_tail_and_keeps_late_text() {
    let _one = SESSION.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let s = recording(dir.path()).await;
    s.app.emit("transcript-update", update(1, "первая")).unwrap();

    let (tail_app, audio, transcripts) = (s.app.handle().clone(), s.folder.join("audio.mp4"), s.transcripts_ready);
    let (told, was_saved) = tokio::sync::oneshot::channel();
    *TRANSCRIPTION_TASK.lock().unwrap() = Some(tokio::spawn(async move {
        let mut transcripts = transcripts;
        while transcripts.recv().await.is_some() {}
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let _ = told.send(audio.exists());
        tail_app.emit("transcript-update", update(2, "последняя")).unwrap();
    }));
    tokio::time::sleep(Duration::from_millis(2300)).await;

    let started = std::time::Instant::now();
    stop_recording(s.app.handle().clone(), RecordingArgs { save_path: String::new() }).await.unwrap();
    let took = started.elapsed();
    clear();

    assert!(was_saved.await.unwrap(), "звук ждал конца распознавания");
    assert_eq!(texts(&s.folder), ["первая", "последняя"]);
    let ffmpeg = crate::audio::ffmpeg::find_ffmpeg_path().unwrap();
    let saved = crate::audio::checkpoint_merge::decode_exact(&ffmpeg, &s.folder.join("audio.mp4"), 48_000).unwrap().len() as f64 / 48_000.0;
    let fed = s.stats.seconds();
    assert!(saved >= fed - 0.05, "с микрофона {fed:.2} с, в файле {saved:.2} с");
    assert!(took < Duration::from_millis(3500), "остановка {took:?} при хвосте 1,5 с");
    let meta: serde_json::Value = serde_json::from_slice(&std::fs::read(s.folder.join("metadata.json")).unwrap()).unwrap();
    assert_eq!(meta["status"], "completed");
    assert!(TRANSCRIPT_LISTENER_ID.lock().unwrap().is_none(), "слушатель снят");
}

/// Две остановки сразу (кнопка и сторож): обе заканчиваются, запись одна и целая, событие одно.
#[tokio::test(flavor = "multi_thread")]
async fn double_stop_saves_once() {
    let _one = SESSION.lock().await;
    let dir = tempfile::tempdir().unwrap();
    let s = recording(dir.path()).await;
    let stopped = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
    let count = stopped.clone();
    s.app.listen("recording-stopped", move |_| {
        count.fetch_add(1, Ordering::SeqCst);
    });
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let args = || RecordingArgs { save_path: String::new() };
    let (a, b) = tokio::join!(stop_recording(s.app.handle().clone(), args()), stop_recording(s.app.handle().clone(), args()));
    clear();
    assert!(a.is_ok() && b.is_ok());
    assert_eq!(stopped.load(Ordering::SeqCst), 1);
    assert!(s.folder.join("audio.mp4").exists() && !s.folder.join(".checkpoints").exists());
    assert!(!IS_RECORDING.load(Ordering::SeqCst));
    // Третья остановка, когда записи уже нет, тоже не ошибка
    assert!(stop_recording(s.app.handle().clone(), args()).await.is_ok());
}
