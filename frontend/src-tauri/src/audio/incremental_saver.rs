use std::path::PathBuf;
use anyhow::{Result, anyhow};
use log::{info, warn, error};
use super::encode::encode_single_audio;
use super::recording_state::AudioChunk;
use serde::{Serialize, Deserialize};

use super::checkpoint_merge;
use super::final_writer::FinalWriter;
use super::ffmpeg::find_ffmpeg_path;

/// Audio data without device type (we only store mixed audio)
#[derive(Clone)]
struct AudioData {
    data: Vec<f32>,
    // sample_rate: u32,
}

/// Length of one checkpoint in seconds. A crash loses at most the audio still in memory,
/// that is up to this many seconds (was 30 s; 10 s cuts the loss threefold, the final
/// file is the same: chunks are concatenated without re-encoding)
pub const CHECKPOINT_SECONDS: usize = 10;

/// Сколько раз кусок звука не удалось записать на диск за время работы приложения.
/// Сторож записи (`recording_commands.rs`) смотрит на рост счётчика.
pub static SAVE_FAILURES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Incremental audio saver that writes checkpoints every `CHECKPOINT_SECONDS`
/// to minimize memory usage and enable crash recovery
pub struct IncrementalAudioSaver {
    checkpoint_buffer: Vec<AudioData>,
    checkpoint_interval_samples: usize,  // CHECKPOINT_SECONDS at 48kHz
    checkpoint_count: u32,
    checkpoints_dir: PathBuf,
    meeting_folder: PathBuf,
    sample_rate: u32,
    /// Итоговый файл, который пишется по ходу записи. `None`: ещё нет ни одного куска или
    /// кодировщик отказал, тогда на остановке куски склеиваются
    final_writer: Option<FinalWriter>,
    /// Сколько отсчётов лежит в кусках: столько же обязано быть в итоговом файле
    saved_samples: u64,
}

impl IncrementalAudioSaver {
    /// Create a new incremental saver
    ///
    /// # Arguments
    /// * `meeting_folder` - Path to the meeting folder (contains .checkpoints/)
    /// * `sample_rate` - Sample rate of audio (typically 48000)
    pub fn new(meeting_folder: PathBuf, sample_rate: u32) -> Result<Self> {
        let checkpoints_dir = meeting_folder.join(".checkpoints");

        // Verify checkpoints directory exists
        if !checkpoints_dir.exists() {
            return Err(anyhow!("Checkpoints directory does not exist: {}", checkpoints_dir.display()));
        }

        Ok(Self {
            checkpoint_buffer: Vec::new(),
            checkpoint_interval_samples: sample_rate as usize * CHECKPOINT_SECONDS,
            checkpoint_count: 0,
            checkpoints_dir,
            meeting_folder,
            sample_rate,
            final_writer: None,
            saved_samples: 0,
        })
    }

    /// Add an audio chunk to the buffer
    /// Automatically saves a checkpoint when buffer reaches CHECKPOINT_SECONDS
    pub fn add_chunk(&mut self, chunk: AudioChunk) -> Result<()> {
        let audio_data = AudioData {
            data: chunk.data,
            // sample_rate: chunk.sample_rate,
        };

        self.checkpoint_buffer.push(audio_data);

        // Calculate total samples in buffer
        let total_samples: usize = self.checkpoint_buffer
            .iter()
            .map(|c| c.data.len())
            .sum();

        // Save checkpoint when buffer reaches threshold (CHECKPOINT_SECONDS)
        if total_samples >= self.checkpoint_interval_samples {
            // Кусок не записался (нет места, сбой кодировщика): звук остаётся в памяти и
            // пишется со следующим куском, а сторож записи говорит об этом человеку
            if let Err(e) = self.save_checkpoint() {
                SAVE_FAILURES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                // Место могло кончиться: недописанный итоговый файл отдаёт его кускам
                self.final_writer = None;
                return Err(e);
            }
            self.checkpoint_buffer.clear();
        }

        Ok(())
    }

    /// Save current buffer as a checkpoint file
    fn save_checkpoint(&mut self) -> Result<()> {
        // Concatenate all chunks in buffer
        let audio_data: Vec<f32> = self.checkpoint_buffer
            .iter()
            .flat_map(|c| &c.data)
            .cloned()
            .collect();

        if audio_data.is_empty() {
            warn!("Attempted to save empty checkpoint, skipping");
            return Ok(());
        }

        // Generate checkpoint filename
        let checkpoint_path = self.checkpoints_dir
            .join(format!("audio_chunk_{:03}.mp4", self.checkpoint_count));

        // Encode into `<name>.part`, flush to disk, then rename: a chunk under its final
        // name is always complete and readable even after a hard power-off. An interrupted
        // encode leaves only `*.part`, which recovery ignores (crash_recovery::media).
        let part_path = checkpoint_path.with_extension("mp4.part");
        let encoded = encode_single_audio(
            bytemuck::cast_slice(&audio_data),
            self.sample_rate,
            1,  // mono
            &part_path
        );
        if let Err(e) = encoded {
            let _ = std::fs::remove_file(&part_path);
            return Err(e);
        }
        crate::crash_recovery::fsio::sync_file(&part_path)?;
        crate::crash_recovery::fsio::rename_durable(&part_path, &checkpoint_path)?;

        let duration_seconds = audio_data.len() as f32 / self.sample_rate as f32;
        self.checkpoint_count += 1;

        info!("Saved checkpoint {}: {:.2}s of audio ({} samples)",
              self.checkpoint_count,
              duration_seconds,
              audio_data.len());

        self.saved_samples += audio_data.len() as u64;
        self.feed_final(audio_data);
        Ok(())
    }

    /// Тот же звук, что лёг в кусок, уходит в итоговый файл. Начинается с первого куска, а не
    /// со старта записи: старт не ждёт запуска ffmpeg. Отказ не ошибка записи: итог соберётся
    /// из кусков.
    fn feed_final(&mut self, samples: Vec<f32>) {
        if self.final_writer.is_none() && self.checkpoint_count == 1 {
            let started = find_ffmpeg_path()
                .ok_or_else(|| anyhow!("FFmpeg not found"))
                .and_then(|ffmpeg| FinalWriter::start(&ffmpeg, self.sample_rate, &self.final_part()));
            match started {
                Ok(writer) => self.final_writer = Some(writer),
                Err(e) => warn!("Final file is not written during the recording, chunks will be merged on stop: {:#}", e),
            }
        }
        if let Some(writer) = self.final_writer.as_mut() {
            if let Err(e) = writer.push(samples) {
                warn!("Final file abandoned, chunks will be merged on stop: {:#}", e);
                self.final_writer = None;
            }
        }
    }

    fn final_part(&self) -> PathBuf {
        self.meeting_folder.join("audio.mp4.part")
    }

    /// Закрыть файл, который писался по ходу записи, и поставить его на место `audio.mp4`.
    /// `false`: такого файла нет или он не сошёлся с кусками, нужна склейка.
    async fn finish_final(&mut self, output: &PathBuf) -> bool {
        let Some(writer) = self.final_writer.take() else { return false };
        if writer.samples() != self.saved_samples {
            warn!("Final file has {} samples, chunks have {}: merging chunks", writer.samples(), self.saved_samples);
            return false;
        }
        let started = std::time::Instant::now();
        let part = self.final_part();
        let done = tokio::task::spawn_blocking(move || writer.finish())
            .await
            .map_err(|e| anyhow!("Final file task failed: {}", e))
            .and_then(|r| r)
            .and_then(|m| {
                crate::crash_recovery::fsio::sync_file(&part)?;
                crate::crash_recovery::fsio::rename_durable(&part, output)?;
                Ok(m)
            });
        match done {
            Ok(m) => {
                info!("Final file closed: {} ({:.2}s of audio, {}, {} ms)",
                      output.display(), m.samples as f64 / self.sample_rate as f64, m.encoder, started.elapsed().as_millis());
                true
            }
            Err(e) => {
                warn!("Final file is not usable, merging chunks: {:#}", e);
                let _ = std::fs::remove_file(self.final_part());
                false
            }
        }
    }

    /// Finalize the recording: save final checkpoint, merge all checkpoints, cleanup
    ///
    /// Returns the path to the final merged audio.mp4 file
    pub async fn finalize(&mut self) -> Result<PathBuf> {
        info!("Finalizing incremental recording...");

        // Save final buffer if not empty
        if !self.checkpoint_buffer.is_empty() {
            info!("Saving final checkpoint with remaining {} chunks", self.checkpoint_buffer.len());
            self.save_checkpoint()?;
            self.checkpoint_buffer.clear();
        }

        if self.checkpoint_count == 0 {
            return Err(anyhow!("No audio checkpoints to merge - recording may have failed"));
        }

        // The file written along with the chunks only has to be closed; without it, merge the chunks
        let final_audio_path = self.meeting_folder.join("audio.mp4");
        if !self.finish_final(&final_audio_path).await {
            self.merge_checkpoints(&final_audio_path).await?;
        }

        // Clean up checkpoints directory
        info!("Cleaning up {} checkpoint files", self.checkpoint_count);
        if let Err(e) = std::fs::remove_dir_all(&self.checkpoints_dir) {
            warn!("Failed to clean up checkpoints directory: {}", e);
            // Non-fatal - user can manually delete
        }

        info!("Finalized recording: {}", final_audio_path.display());

        Ok(final_audio_path)
    }

    /// Merge all checkpoint files into final audio.mp4 without time drift
    /// (`checkpoint_merge`: each chunk decoded and trimmed by its edit list, encoded once;
    /// `-c copy` added 40 ms of encoder priming per chunk, 0.39 %).
    /// Written to `audio.mp4.part` first, then renamed: an interrupted merge never leaves
    /// a half-written `audio.mp4`, and the chunks stay for crash recovery.
    async fn merge_checkpoints(&self, output: &PathBuf) -> Result<()> {
        info!("Merging {} checkpoints into final audio file...", self.checkpoint_count);

        let mut files = Vec::with_capacity(self.checkpoint_count as usize);
        for i in 0..self.checkpoint_count {
            let checkpoint_path = self.checkpoints_dir
                .join(format!("audio_chunk_{:03}.mp4", i));
            if !checkpoint_path.exists() {
                return Err(anyhow!("Checkpoint file missing: {}", checkpoint_path.display()));
            }
            files.push(checkpoint_path);
        }

        let ffmpeg_path = find_ffmpeg_path()
            .ok_or_else(|| anyhow!("FFmpeg not found. Please install FFmpeg to finalize recordings."))?;
        info!("Using FFmpeg at: {:?}", ffmpeg_path);

        let part = output.with_extension("mp4.part");
        let part_for_merge = part.clone();
        let sample_rate = self.sample_rate;
        let started = std::time::Instant::now();
        let merged = tokio::task::spawn_blocking(move || {
            checkpoint_merge::merge(&ffmpeg_path, &files, sample_rate, &part_for_merge)
        })
        .await
        .map_err(|e| anyhow!("Merge task failed: {}", e))?;
        let merged = match merged {
            Ok(m) => m,
            Err(e) => {
                error!("Checkpoint merge failed: {:#}", e);
                let _ = std::fs::remove_file(&part);
                return Err(anyhow!("Checkpoint merge failed: {:#}", e));
            }
        };
        crate::crash_recovery::fsio::sync_file(&part)?;
        crate::crash_recovery::fsio::rename_durable(&part, output)?;

        info!("Successfully merged {} checkpoints → {} ({:.2}s of audio, {}, {:.1}s)",
              self.checkpoint_count, output.display(),
              merged.samples as f64 / sample_rate as f64, merged.encoder,
              started.elapsed().as_secs_f64());

        Ok(())
    }

    /// Get the meeting folder path
    pub fn get_meeting_folder(&self) -> &PathBuf {
        &self.meeting_folder
    }

    /// Get current checkpoint count
    pub fn get_checkpoint_count(&self) -> u32 {
        self.checkpoint_count
    }
}

/// Audio recovery status for transcript recovery feature
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioRecoveryStatus {
    pub status: String, // "success" | "partial" | "failed" | "none"
    pub chunk_count: u32,
    pub estimated_duration_seconds: f64,
    pub audio_file_path: Option<String>,
    pub message: String,
}

/// Recover audio from checkpoint files
/// This is called by the transcript recovery system to merge audio chunks after a crash
#[tauri::command]
pub async fn recover_audio_from_checkpoints(
    meeting_folder: String,
    _sample_rate: u32
) -> Result<AudioRecoveryStatus, String> {
    info!("Starting audio recovery for folder: {}", meeting_folder);

    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");

    // Check if checkpoints directory exists
    if !checkpoints_dir.exists() {
        info!("No checkpoints directory found at: {}", checkpoints_dir.display());
        return Ok(AudioRecoveryStatus {
            status: "none".to_string(),
            chunk_count: 0,
            estimated_duration_seconds: 0.0,
            audio_file_path: None,
            message: "No audio checkpoints found".to_string(),
        });
    }

    // Checkpoint files in chunk order (same list as crash recovery)
    let checkpoint_files: Vec<PathBuf> = crate::crash_recovery::media::list_chunks(&checkpoints_dir)
        .into_iter()
        .map(|c| c.path)
        .collect();

    if checkpoint_files.is_empty() {
        info!("No checkpoint files found in: {}", checkpoints_dir.display());
        return Ok(AudioRecoveryStatus {
            status: "none".to_string(),
            chunk_count: 0,
            estimated_duration_seconds: 0.0,
            audio_file_path: None,
            message: "No audio checkpoint files found".to_string(),
        });
    }

    let chunk_count = checkpoint_files.len() as u32;
    // Until merged: CHECKPOINT_SECONDS per chunk; after merge: the exact merged length
    let estimated_duration = (chunk_count as f64) * CHECKPOINT_SECONDS as f64;

    info!("Found {} checkpoint files, estimated duration: {:.2}s", chunk_count, estimated_duration);

    let output_path = folder_path.join("audio.mp4");
    let output_path_str = output_path.to_str()
        .ok_or("Invalid output path")?
        .to_string();

    let ffmpeg_path = find_ffmpeg_path()
        .ok_or_else(|| "FFmpeg not found. Please install FFmpeg to recover audio.".to_string())?;
    info!("Using FFmpeg at: {:?}", ffmpeg_path);

    // Same drift-free merge as a normal stop (checkpoint_merge), via `.part` and rename
    const RECOVERY_SAMPLE_RATE: u32 = 48000;
    let part = output_path.with_extension("mp4.part");
    let part_for_merge = part.clone();
    let merged = tokio::task::spawn_blocking(move || {
        checkpoint_merge::merge(&ffmpeg_path, &checkpoint_files, RECOVERY_SAMPLE_RATE, &part_for_merge)
            .and_then(|m| {
                crate::crash_recovery::fsio::sync_file(&part_for_merge)?;
                crate::crash_recovery::fsio::rename_durable(&part_for_merge, &output_path)?;
                Ok(m)
            })
    })
    .await
    .map_err(|e| format!("Recovery task failed: {}", e))?;

    match merged {
        Ok(m) => {
            info!("Successfully recovered audio: {}", output_path_str);
            Ok(AudioRecoveryStatus {
                status: "success".to_string(),
                chunk_count,
                estimated_duration_seconds: m.samples as f64 / RECOVERY_SAMPLE_RATE as f64,
                audio_file_path: Some(output_path_str),
                message: format!("Successfully recovered {} audio chunks", chunk_count),
            })
        }
        Err(e) => {
            error!("FFmpeg recovery failed: {:#}", e);
            let _ = std::fs::remove_file(&part);
            Ok(AudioRecoveryStatus {
                status: "failed".to_string(),
                chunk_count,
                estimated_duration_seconds: estimated_duration,
                audio_file_path: None,
                message: format!("FFmpeg failed: {:#}", e),
            })
        }
    }
}

/// Clean up checkpoint files after successful recording or recovery
/// This command is called by the frontend after successful save to clean up checkpoint files
#[tauri::command]
pub async fn cleanup_checkpoints(meeting_folder: String) -> Result<(), String> {
    info!("Cleaning up checkpoints for folder: {}", meeting_folder);

    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");

    if checkpoints_dir.exists() {
        std::fs::remove_dir_all(&checkpoints_dir)
            .map_err(|e| format!("Failed to remove checkpoints directory: {}", e))?;
        info!("Successfully cleaned up checkpoints directory");
    } else {
        info!("No checkpoints directory to clean up");
    }

    Ok(())
}

/// Check if a meeting folder has audio checkpoint files
/// Returns true if .checkpoints/ directory exists and contains .mp4 files
#[tauri::command]
pub async fn has_audio_checkpoints(meeting_folder: String) -> Result<bool, String> {
    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");

    // Check if checkpoints directory exists
    if !checkpoints_dir.exists() {
        return Ok(false);
    }

    // Scan for .mp4 checkpoint files
    let has_mp4_files = std::fs::read_dir(&checkpoints_dir)
        .map_err(|e| format!("Failed to read checkpoints directory: {}", e))?
        .filter_map(|entry| entry.ok())
        .any(|entry| {
            entry.path().extension().and_then(|s| s.to_str()) == Some("mp4")
        });

    Ok(has_mp4_files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use super::super::recording_state::DeviceType;

    #[tokio::test]
    async fn test_checkpoint_creation() {
        // Create temp meeting folder
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Test_Meeting");
        std::fs::create_dir_all(&meeting_folder).unwrap();
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();

        let mut saver = IncrementalAudioSaver::new(
            meeting_folder.clone(),
            48000
        ).unwrap();

        // Add 60 seconds worth of audio (should create 6 checkpoints of CHECKPOINT_SECONDS = 10)
        for i in 0..120 {  // 120 chunks of 0.5s each
            let chunk = AudioChunk {
                data: vec![0.5f32; 24000],  // 0.5s at 48kHz
                sample_rate: 48000,
                timestamp: i as f64 * 0.5,  // timestamp in seconds
                chunk_id: i as u64,
                device_type: DeviceType::Microphone,
            };
            saver.add_chunk(chunk).unwrap();
        }

        // Verify 6 checkpoints created, none left half-written
        assert_eq!(saver.checkpoint_count, 6);
        assert!(!meeting_folder.join(".checkpoints").read_dir().unwrap().any(|e| e.unwrap().path().extension().map_or(false, |x| x == "part")));

        // Finalize and verify merge
        let final_path = saver.finalize().await.unwrap();
        assert!(final_path.exists());

        // Verify checkpoints directory deleted
        assert!(!meeting_folder.join(".checkpoints").exists());
    }

    // -----------------------------------------------------------------------
    // Длина и время итогового audio.mp4 (дрейф 0,39 %: docs/case/decisions.md, 2026-12-05)

    const SR: u32 = 48000;
    /// Окно смеси 600 мс, как было до 2026-12-30 (теперь 200 мс, кусок ровно 10 с). Оставлено нарочно:
    /// из 17 таких окон выходит 10,2 с, не кратно кадру AAC, и сдвиг на стыках виден лучше.
    const WINDOW: usize = 28_800;
    /// Допуск на положение метки: 1 мс.
    const MARK_TOL: i64 = 48;
    /// Хвост после конца звука у итога: добивка последнего кадра (у `aac` до 1024 отсчётов,
    /// у `aac_at` ffmpeg отдаёт до 1600). Один на файл и не копится по кускам; до правки
    /// лишние были 1920 отсчётов на каждый кусок.
    const TAIL: i64 = 2048;

    /// Тихий тон 220 Гц и метки: щелчок 3 кГц по 10 мс в 2,5 с, 7,5 с, 12,5 с и далее через 5 с.
    fn marked_signal(len: usize) -> (Vec<f32>, Vec<i64>) {
        let sr = SR as f32;
        let mut x: Vec<f32> = (0..len).map(|i| 0.02 * (std::f32::consts::TAU * 220.0 * i as f32 / sr).sin()).collect();
        let mut marks = Vec::new();
        let mut at = 2 * SR as usize + SR as usize / 2;
        while at + 480 < len {
            for k in 0..480 {
                x[at + k] += 0.8 * (std::f32::consts::TAU * 3000.0 * k as f32 / sr).sin();
            }
            marks.push(at as i64);
            at += 5 * SR as usize;
        }
        (x, marks)
    }

    /// Начала щелчков: первый отсчёт громче 0,3, дальше секунда пропуска.
    fn onsets(x: &[f32]) -> Vec<i64> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < x.len() {
            if x[i].abs() > 0.3 {
                out.push(i as i64);
                i += SR as usize;
            } else {
                i += 1;
            }
        }
        out
    }

    fn f32_from_le(bytes: &[u8]) -> Vec<f32> {
        bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect()
    }

    /// Декодировать файл ffmpeg-ом приложения (так читают звук «Распознать заново» и импорт).
    fn decode_ffmpeg(path: &std::path::Path) -> Vec<f32> {
        let ff = find_ffmpeg_path().expect("для теста нужен ffmpeg");
        let out = std::process::Command::new(ff)
            .args(["-v", "error", "-i"])
            .arg(path)
            .args(["-vn", "-f", "f32le", "-ac", "1", "-ar", "48000", "pipe:1"])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        f32_from_le(&out.stdout)
    }

    /// Декодировать стеком Apple (AudioToolbox, через него играет WebKit в окне встречи).
    #[cfg(target_os = "macos")]
    fn decode_apple(path: &std::path::Path, dir: &std::path::Path) -> Vec<f32> {
        let wav = dir.join("apple.wav");
        let st = std::process::Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEF32@48000"])
            .arg(path)
            .arg(&wav)
            .status()
            .unwrap();
        assert!(st.success());
        let bytes = std::fs::read(&wav).unwrap();
        let at = bytes.windows(4).position(|w| w == b"data").unwrap();
        let n = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        f32_from_le(&bytes[at + 8..at + 8 + n])
    }

    fn assert_length_and_marks(name: &str, decoded: &[f32], len: usize, marks: &[i64]) {
        let extra = decoded.len() as i64 - len as i64;
        assert!((0..TAIL).contains(&extra), "{name}: длина {} при записанных {len}, лишних {extra}", decoded.len());
        let got = onsets(decoded);
        assert_eq!(got.len(), marks.len(), "{name}: меток {} из {}", got.len(), marks.len());
        for (g, m) in got.iter().zip(marks) {
            assert!((g - m).abs() <= MARK_TOL, "{name}: метка {m} оказалась в {g}, сдвиг {} мс", (g - m) as f64 / 48.0);
        }
    }

    /// Две минуты окнами по 600 мс и неполное последнее окно: 12 кусков. Итог той же длины,
    /// метки на своих местах в обоих декодерах. До правки: +40 мс на кусок, 0,39 %.
    #[tokio::test]
    async fn finalize_keeps_length_and_time() {
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Drift");
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();
        let mut saver = IncrementalAudioSaver::new(meeting_folder.clone(), SR).unwrap();

        let len = 200 * WINDOW + 1000;
        let (signal, marks) = marked_signal(len);
        for (i, w) in signal.chunks(WINDOW).enumerate() {
            saver
                .add_chunk(AudioChunk {
                    data: w.to_vec(),
                    sample_rate: SR,
                    timestamp: i as f64 * 0.6,
                    chunk_id: i as u64,
                    device_type: DeviceType::Microphone,
                })
                .unwrap();
        }
        let path = saver.finalize().await.unwrap();
        assert_eq!(saver.get_checkpoint_count(), 12);

        assert_length_and_marks("ffmpeg", &decode_ffmpeg(&path), len, &marks);
        #[cfg(target_os = "macos")]
        assert_length_and_marks("apple", &decode_apple(&path, temp_dir.path()), len, &marks);
    }

    /// Замер вручную: 36 минут (3620 окон, 213 кусков), время склейки и сдвиг последней метки.
    /// `cargo test -p shade --lib -- audio::incremental_saver::tests::finalize_36_minutes --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn finalize_36_minutes() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Long");
        let windows = 3620;
        let mut saver = saver_with_windows(&folder, windows);
        let started = std::time::Instant::now();
        let path = saver.finalize().await.unwrap();
        let merge_secs = started.elapsed().as_secs_f64();
        let (_, marks) = marked_signal(windows * WINDOW);
        let decoded = decode_ffmpeg(&path);
        let got = onsets(&decoded);
        let last = (got.last().unwrap() - marks.last().unwrap()) as f64 / 48.0;
        eprintln!(
            "кусков {}, склейка {:.1} с, длина {:.3} с из {:.3} с, сдвиг последней метки {:.2} мс",
            saver.get_checkpoint_count(),
            merge_secs,
            decoded.len() as f64 / SR as f64,
            (windows * WINDOW) as f64 / SR as f64,
            last
        );
        assert_length_and_marks("ffmpeg", &decoded, windows * WINDOW, &marks);
    }

    fn saver_with_windows(folder: &std::path::Path, windows: usize) -> IncrementalAudioSaver {
        std::fs::create_dir_all(folder.join(".checkpoints")).unwrap();
        let mut saver = IncrementalAudioSaver::new(folder.to_path_buf(), SR).unwrap();
        let (signal, _) = marked_signal(windows * WINDOW);
        for (i, w) in signal.chunks(WINDOW).enumerate() {
            saver
                .add_chunk(AudioChunk {
                    data: w.to_vec(),
                    sample_rate: SR,
                    timestamp: i as f64 * 0.6,
                    chunk_id: i as u64,
                    device_type: DeviceType::Microphone,
                })
                .unwrap();
        }
        saver
    }

    fn add_window(saver: &mut IncrementalAudioSaver, i: usize, data: &[f32]) {
        saver
            .add_chunk(AudioChunk {
                data: data.to_vec(),
                sample_rate: SR,
                timestamp: i as f64 * 0.6,
                chunk_id: i as u64,
                device_type: DeviceType::Microphone,
            })
            .unwrap();
    }

    /// Итог пишется по ходу записи: на остановке куски уже не читаются. Испорченный кусок
    /// не мешает: весь звук есть в файле, который писался рядом.
    #[tokio::test]
    async fn final_file_is_written_during_the_recording() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Live");
        let mut saver = saver_with_windows(&folder, 17 * 3 + 5);
        assert!(saver.final_writer.is_some());
        std::fs::write(folder.join(".checkpoints/audio_chunk_001.mp4"), b"broken").unwrap();
        let path = saver.finalize().await.unwrap();
        let (_, marks) = marked_signal((17 * 3 + 5) * WINDOW);
        assert_length_and_marks("ffmpeg", &decode_ffmpeg(&path), (17 * 3 + 5) * WINDOW, &marks);
        assert!(!folder.join("audio.mp4.part").exists() && !folder.join(".checkpoints").exists());
    }

    /// Кодировщик итога упал посреди записи: запись идёт дальше, на остановке куски склеены,
    /// длина и время те же.
    #[tokio::test]
    async fn dead_final_encoder_falls_back_to_merging_chunks() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Fallback");
        let windows = 17 * 5;
        std::fs::create_dir_all(folder.join(".checkpoints")).unwrap();
        let mut saver = IncrementalAudioSaver::new(folder.clone(), SR).unwrap();
        let (signal, marks) = marked_signal(windows * WINDOW);
        for (i, w) in signal.chunks(WINDOW).enumerate() {
            add_window(&mut saver, i, w);
            if i == 17 * 2 {
                saver.final_writer.as_mut().expect("итог пишется").kill_encoder();
            }
        }
        let path = saver.finalize().await.unwrap();
        assert_length_and_marks("ffmpeg", &decode_ffmpeg(&path), windows * WINDOW, &marks);
        assert!(!folder.join("audio.mp4.part").exists() && !folder.join(".checkpoints").exists());
    }

    /// Кусок не записался (места нет): недописанный итог удалён и место отдано кускам, звук
    /// остаётся в памяти и ложится на диск, как только запись снова удаётся.
    #[tokio::test]
    async fn failed_chunk_drops_the_final_file_and_keeps_the_sound() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Full");
        let mut saver = saver_with_windows(&folder, 17 * 2);
        let (signal, marks) = marked_signal(17 * 4 * WINDOW);
        let windows: Vec<&[f32]> = signal.chunks(WINDOW).collect();
        // Папки кусков нет: ffmpeg не может создать файл, как при нехватке места
        let away = folder.join("away");
        std::fs::rename(folder.join(".checkpoints"), &away).unwrap();
        for i in 17 * 2..17 * 3 {
            let chunk = AudioChunk { data: windows[i].to_vec(), sample_rate: SR, timestamp: 0.0, chunk_id: i as u64, device_type: DeviceType::Microphone };
            let result = saver.add_chunk(chunk);
            assert_eq!(result.is_err(), i == 17 * 3 - 1, "окно {i}");
        }
        assert!(saver.final_writer.is_none() && !folder.join("audio.mp4.part").exists());
        std::fs::rename(&away, folder.join(".checkpoints")).unwrap();
        for i in 17 * 3..17 * 4 {
            add_window(&mut saver, i, windows[i]);
        }
        let path = saver.finalize().await.unwrap();
        assert_length_and_marks("ffmpeg", &decode_ffmpeg(&path), 17 * 4 * WINDOW, &marks);
    }

    /// Итога по ходу записи нет, и кусок испорчен к моменту остановки: ошибка, куски на месте
    /// для восстановления, ни `audio.mp4`, ни `audio.mp4.part`.
    #[tokio::test]
    async fn finalize_with_damaged_chunk_keeps_checkpoints() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Damaged");
        let mut saver = saver_with_windows(&folder, 17 * 3);
        saver.final_writer = None;
        std::fs::write(folder.join(".checkpoints/audio_chunk_001.mp4"), b"broken").unwrap();
        assert!(saver.finalize().await.is_err());
        assert_eq!(crate::crash_recovery::media::list_chunks(&folder.join(".checkpoints")).len(), 3);
        assert!(!folder.join("audio.mp4").exists());
        assert!(!folder.join("audio.mp4.part").exists());
    }

    /// Команда восстановления звука склеивает тем же путём: точная длина, `audio.mp4` на месте.
    #[tokio::test]
    async fn recover_command_reports_exact_duration() {
        let temp_dir = tempdir().unwrap();
        let folder = temp_dir.path().join("Recover");
        let mut saver = saver_with_windows(&folder, 17 * 3 + 5);
        // сбой: последние окна в памяти пропали, на диске три куска по 10,2 с
        saver.checkpoint_buffer.clear();
        drop(saver);
        let status = recover_audio_from_checkpoints(folder.to_string_lossy().into_owned(), SR).await.unwrap();
        assert_eq!(status.status, "success", "{}", status.message);
        assert_eq!(status.chunk_count, 3);
        assert!((status.estimated_duration_seconds - 30.6).abs() < 1e-9, "{}", status.estimated_duration_seconds);
        let decoded = decode_ffmpeg(&folder.join("audio.mp4"));
        assert!((0..TAIL).contains(&(decoded.len() as i64 - 3 * 489_600)), "{}", decoded.len());
        assert!(!folder.join("audio.mp4.part").exists());
    }

    #[tokio::test]
    async fn test_empty_recording() {
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Empty_Test");
        std::fs::create_dir_all(&meeting_folder).unwrap();
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();

        let mut saver = IncrementalAudioSaver::new(
            meeting_folder.clone(),
            48000
        ).unwrap();

        // Try to finalize without adding any chunks
        let result = saver.finalize().await;
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("No audio checkpoints"));
    }
}
