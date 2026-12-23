//! Файл вместо микрофона (Shade, только тесты и замеры): кадры идут в тот же `AudioCapture`,
//! что и от настоящего устройства, по 512 отсчётов, своим потоком и в своём темпе. Всё, что
//! после обратного вызова CoreAudio, настоящее: громкость, смеситель, детектор речи,
//! сохранение, распознавание, команды старта и остановки.
//!
//! Включается `set(Some(..))`: пока источник задан, `AudioStream::create` берёт его вместо
//! устройства, а подготовка звука не открывает микрофон и ничего не играет в динамик.

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::pipeline::AudioCapture;
use super::recording_state::DeviceType;

/// Кадров за один вызов, как у встроенного микрофона Mac.
pub(crate) const FRAMES: usize = 512;
const RATE: u32 = 48_000;

#[derive(Clone)]
pub(crate) struct Source {
    /// WAV 48 кГц, моно, 16 бит. После конца файла идёт тишина.
    pub wav: PathBuf,
    /// 1.0: в темпе настоящей записи; больше: быстрее.
    pub speed: f64,
    pub stats: Arc<Stats>,
}

/// Что видел поток микрофона.
#[derive(Default)]
pub(crate) struct Stats {
    /// Отсчётов отдано в конвейер.
    pub samples: AtomicU64,
    /// Самый долгий обратный вызов, мкс. У 512 кадров на 48 кГц бюджет 10 667 мкс.
    pub max_callback_us: AtomicU64,
    pub total_callback_us: AtomicU64,
    pub callbacks: AtomicU64,
    pub finished: AtomicBool,
    pub first_frame: Mutex<Option<Instant>>,
}

impl Stats {
    pub fn seconds(&self) -> f64 {
        self.samples.load(Ordering::SeqCst) as f64 / RATE as f64
    }
}

static SOURCE: Mutex<Option<Source>> = Mutex::new(None);

pub(crate) fn set(source: Option<Source>) {
    *SOURCE.lock().unwrap_or_else(|e| e.into_inner()) = source;
}

pub(crate) fn current() -> Option<Source> {
    SOURCE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub(crate) struct FileStream {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl FileStream {
    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for FileStream {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Начало и длина блока `data`, проверка формата.
fn open(path: &Path) -> (BufReader<File>, u64) {
    let mut f = BufReader::with_capacity(64 * 1024, File::open(path).expect("bench wav"));
    let mut head = [0u8; 12];
    f.read_exact(&mut head).expect("wav header");
    loop {
        let mut h = [0u8; 8];
        f.read_exact(&mut h).expect("wav: no data chunk");
        let size = u32::from_le_bytes(h[4..8].try_into().unwrap()) as u64;
        match &h[..4] {
            b"fmt " => {
                let mut b = vec![0u8; size as usize];
                f.read_exact(&mut b).unwrap();
                let rate = u32::from_le_bytes(b[4..8].try_into().unwrap());
                assert_eq!((b[2], rate, b[14]), (1, RATE, 16), "wav: 48 kHz mono 16 bit");
            }
            b"data" => return (f, size / 2),
            _ => {
                f.seek(SeekFrom::Current((size + (size & 1)) as i64)).unwrap();
            }
        }
    }
}

/// Поток «микрофона» (звук из файла) или «звука компьютера» (нули, как CoreAudio в тишине).
pub(crate) fn spawn(source: Source, capture: AudioCapture, device_type: DeviceType) -> FileStream {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = stop.clone();
    let mic = device_type == DeviceType::Microphone;
    let thread = std::thread::Builder::new()
        .name(if mic { "file-mic" } else { "file-system" }.into())
        .spawn(move || {
            let mut wav = mic.then(|| open(&source.wav));
            let started = Instant::now();
            let mut pcm = [0u8; FRAMES * 2];
            let mut frame = [0f32; FRAMES];
            let mut n: u64 = 0;
            while !stop_thread.load(Ordering::SeqCst) {
                let due = Duration::from_secs_f64((n * FRAMES as u64) as f64 / RATE as f64 / source.speed);
                if let Some(wait) = due.checked_sub(started.elapsed()) {
                    std::thread::sleep(wait);
                }
                frame.fill(0.0);
                if let Some((f, left)) = wav.as_mut() {
                    let take = (*left).min(FRAMES as u64) as usize;
                    if take == 0 {
                        source.stats.finished.store(true, Ordering::SeqCst);
                    } else {
                        f.read_exact(&mut pcm[..take * 2]).expect("wav data");
                        for (s, b) in frame.iter_mut().zip(pcm[..take * 2].chunks_exact(2)) {
                            *s = i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0;
                        }
                        *left -= take as u64;
                    }
                }
                let t = Instant::now();
                capture.process_audio_data(&frame);
                if mic {
                    let us = t.elapsed().as_micros() as u64;
                    let s = &source.stats;
                    s.max_callback_us.fetch_max(us, Ordering::Relaxed);
                    s.total_callback_us.fetch_add(us, Ordering::Relaxed);
                    s.callbacks.fetch_add(1, Ordering::Relaxed);
                    s.samples.fetch_add(FRAMES as u64, Ordering::SeqCst);
                    s.first_frame.lock().unwrap().get_or_insert(t);
                }
                n += 1;
            }
        })
        .expect("file mic thread");
    FileStream { stop, thread: Some(thread) }
}
