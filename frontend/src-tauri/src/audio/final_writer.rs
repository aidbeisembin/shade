//! Итоговый `audio.mp4` пишется по ходу записи (Shade, «остановка без ожидания», 23.12.2026).
//!
//! Раньше после «Остановить» все куски записи декодировались и весь звук кодировался заново:
//! чем длиннее встреча, тем дольше ждать. Здесь один запуск ffmpeg живёт всю запись и получает
//! тот же звук, что ушёл в куски `.checkpoints`, а на остановке остаётся закрыть файл.
//!
//! Куски остаются страховкой. Файл пишется в `audio.mp4.part` и до закрытия не читается, поэтому
//! после сбоя запись собирается из кусков, как и раньше. Любой отказ здесь (ffmpeg не запустился,
//! упал, завис, кончилось место, не сошлась длина) стоит только времени: `IncrementalAudioSaver`
//! бросает этот файл и склеивает куски (`checkpoint_merge`).
//!
//! Запись звука ждать кодировщик не может, поэтому пишет в него отдельный поток через короткую
//! очередь: переполнилась, значит кодировщик завис.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};

use super::checkpoint_merge::{command, edit_list_seconds, encode_args, encoders, first_line, Merged};

/// Сколько кусков (по 10 с) может ждать кодировщик. Он пишет в сотни раз быстрее речи.
const QUEUE: usize = 3;

/// Сколько ждать закрытия файла на остановке. Три часа звука закрываются меньше чем за секунду.
const FINISH_LIMIT: Duration = Duration::from_secs(10);

/// На сколько длина готового файла может отличаться от отданного звука.
const LENGTH_TOLERANCE_S: f64 = 0.05;

pub struct FinalWriter {
    part: PathBuf,
    sample_rate: u32,
    encoder: &'static str,
    samples: u64,
    child: Child,
    queue: Option<SyncSender<Vec<f32>>>,
    /// Поток записи отдал всё и закрыл вход ffmpeg. Mutex только ради `Sync`: читает один `finish`
    fed: Mutex<Receiver<std::io::Result<()>>>,
    errors: Option<std::thread::JoinHandle<String>>,
    finished: bool,
}

impl FinalWriter {
    pub fn start(ffmpeg: &Path, sample_rate: u32, part: &Path) -> Result<Self> {
        let encoder = encoders()[0];
        let mut child = command(ffmpeg)
            .args(encode_args(encoder, &sample_rate.to_string()))
            .arg(part)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .context("ffmpeg не запустился")?;
        let mut stdin = child.stdin.take().context("нет входа ffmpeg")?;
        let mut stderr = child.stderr.take().context("нет вывода ffmpeg")?;
        let errors = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            s
        });
        let (queue, waiting) = sync_channel::<Vec<f32>>(QUEUE);
        let (tell, fed) = sync_channel(1);
        std::thread::spawn(move || {
            let result = waiting.iter().try_for_each(|s| stdin.write_all(bytemuck::cast_slice(&s)));
            drop(stdin);
            let _ = tell.send(result);
        });
        Ok(Self {
            part: part.to_path_buf(),
            sample_rate,
            encoder,
            samples: 0,
            child,
            queue: Some(queue),
            fed: Mutex::new(fed),
            errors: Some(errors),
            finished: false,
        })
    }

    /// Отдать звук кодировщику. Не ждёт: полная очередь или закрытый вход это ошибка.
    pub fn push(&mut self, samples: Vec<f32>) -> Result<()> {
        let n = samples.len() as u64;
        self.queue
            .as_ref()
            .ok_or_else(|| anyhow!("файл уже закрыт"))?
            .try_send(samples)
            .map_err(|e| anyhow!("кодировщик не принимает звук: {e}"))?;
        self.samples += n;
        Ok(())
    }

    /// Кодировщик упал посреди записи.
    #[cfg(test)]
    pub fn kill_encoder(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }

    /// Сколько отсчётов отдано.
    pub fn samples(&self) -> u64 {
        self.samples
    }

    /// Закрыть файл и сверить длину. Блокирует поток, не дольше `FINISH_LIMIT`. При ошибке файла нет.
    pub fn finish(mut self) -> Result<Merged> {
        let deadline = Instant::now() + FINISH_LIMIT;
        self.queue = None;
        self.fed
            .get_mut()
            .unwrap_or_else(|e| e.into_inner())
            .recv_timeout(FINISH_LIMIT)
            .map_err(|_| anyhow!("кодировщик не дочитал звук за {} с", FINISH_LIMIT.as_secs()))?
            .context("запись в кодировщик")?;
        let status = loop {
            if let Some(status) = self.child.try_wait().context("ffmpeg")? {
                break status;
            }
            if Instant::now() >= deadline {
                return Err(anyhow!("кодировщик не закрыл файл за {} с", FINISH_LIMIT.as_secs()));
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        if !status.success() {
            let text = self.errors.take().and_then(|t| t.join().ok()).unwrap_or_default();
            return Err(anyhow!("ffmpeg {}: {}", self.encoder, first_line(&text)));
        }
        let expected = self.samples as f64 / self.sample_rate as f64;
        let actual = edit_list_seconds(&self.part).ok_or_else(|| anyhow!("длина файла не читается"))?;
        if (actual - expected).abs() > LENGTH_TOLERANCE_S {
            return Err(anyhow!("в файле {actual:.2} с, отдано {expected:.2} с"));
        }
        self.finished = true;
        Ok(Merged { samples: self.samples, encoder: self.encoder })
    }
}

/// Брошенный файл: ffmpeg остановлен, недописанное удалено (место нужно кускам).
impl Drop for FinalWriter {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.part);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::checkpoint_merge::decode_exact;
    use crate::audio::ffmpeg::find_ffmpeg_path;

    const SR: u32 = 48_000;

    fn ffmpeg() -> PathBuf {
        find_ffmpeg_path().expect("для тестов нужен ffmpeg")
    }

    fn tone(len: usize, from: usize) -> Vec<f32> {
        (from..from + len).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect()
    }

    /// Вместо ffmpeg: программа, которая не читает вход.
    #[cfg(unix)]
    fn deaf(dir: &Path) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join("deaf");
        std::fs::write(&p, "#!/bin/sh\nexec sleep 60\n").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn everything_pushed_is_in_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let part = dir.path().join("audio.mp4.part");
        let mut w = FinalWriter::start(&ffmpeg(), SR, &part).unwrap();
        let mut from = 0;
        for len in [SR as usize * 10 + 9_600, SR as usize * 10 + 9_600, 12_345] {
            w.push(tone(len, from)).unwrap();
            from += len;
        }
        let done = w.finish().unwrap();
        assert_eq!(done.samples, from as u64);
        let sound = decode_exact(&ffmpeg(), &part, SR).unwrap();
        // Хвост до целого кадра AAC: один на файл, как у склейки (`TAIL` в incremental_saver.rs)
        assert!((0..2048).contains(&(sound.len() as i64 - from as i64)), "{} отсчётов из {from}", sound.len());
        // Звук на своём месте: сдвиг на 1 мс дал бы на этом тоне заметную разницу
        let whole = tone(from, 0);
        let worst = (SR as usize..from - SR as usize).step_by(97).map(|i| (sound[i] - whole[i]).abs()).fold(0.0f32, f32::max);
        assert!(worst < 0.05, "расхождение {worst}");
    }

    #[test]
    fn dead_encoder_is_an_error_and_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let part = dir.path().join("audio.mp4.part");
        let mut w = FinalWriter::start(&ffmpeg(), SR, &part).unwrap();
        w.push(tone(SR as usize, 0)).unwrap();
        w.kill_encoder();
        assert!(w.finish().is_err());
        assert!(!part.exists());
    }

    #[cfg(unix)]
    #[test]
    fn stuck_encoder_never_holds_the_recording() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = FinalWriter::start(&deaf(dir.path()), SR, &dir.path().join("audio.mp4.part")).unwrap();
        let t = Instant::now();
        let refused = (0..QUEUE + 3).any(|i| w.push(tone(SR as usize * 10, i)).is_err());
        assert!(refused, "очередь к зависшему кодировщику обязана кончиться");
        drop(w);
        assert!(t.elapsed() < Duration::from_secs(3), "ждали {:?}", t.elapsed());
    }

    #[test]
    fn missing_ffmpeg_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert!(FinalWriter::start(Path::new("/nonexistent/ffmpeg"), SR, &dir.path().join("a.part")).is_err());
    }
}
