//! Замер старта и стопа записи по стадиям (Shade, вручную, задача «надёжность записи»).
//!
//! Сколько стоит загрузить и выгрузить модель распознавания и сколько памяти она держит:
//! от этого зависит, держать ли модель в памяти между записями или грузить её параллельно с
//! подготовкой звука (выбрано второе, `start_session` в `recording_commands.rs`). Модели
//! берутся из папки приложения, наружу идут только цифры.
//!
//! ```text
//! SHADE_BENCH_MODELS="$HOME/Library/Application Support/com.aidbeisembin.shade/models" \
//!   CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE \
//!   cargo test -p shade --lib start_stop_bench -- --ignored --nocapture --test-threads=1
//! ```

use std::path::PathBuf;
use std::time::Instant;

fn models_dir() -> Option<PathBuf> {
    match std::env::var("SHADE_BENCH_MODELS") {
        Ok(dir) if !dir.is_empty() => Some(PathBuf::from(dir)),
        _ => {
            eprintln!("SHADE_BENCH_MODELS is not set: bench skipped");
            None
        }
    }
}

/// Память процесса (RSS), МБ.
fn rss_mb() -> u64 {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .expect("ps");
    String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().unwrap_or(0) / 1024
}

fn ms(from: Instant) -> u128 {
    from.elapsed().as_millis()
}

/// Секунда тишины и секунда тона: первый вызов модели после загрузки (прогрев графа).
fn probe_audio() -> Vec<f32> {
    (0..32_000)
        .map(|i| if i < 16_000 { 0.0 } else { (i as f32 * 0.05).sin() * 0.2 })
        .collect()
}

#[tokio::test]
#[ignore]
async fn bench_whisper_load_unload() {
    let Some(dir) = models_dir() else { return };
    let model = std::env::var("SHADE_BENCH_WHISPER").unwrap_or_else(|_| "large-v3-turbo".to_string());
    let engine = crate::whisper_engine::WhisperEngine::new_with_models_dir(Some(dir)).expect("engine");
    let _ = engine.discover_models().await;
    for round in 1..=3 {
        let before = rss_mb();
        let t = Instant::now();
        engine.load_model(&model).await.expect("load");
        let load = ms(t);
        let t = Instant::now();
        let _ = engine.transcribe_audio(probe_audio(), Some("ru".to_string())).await;
        let first = ms(t);
        let loaded = rss_mb();
        let t = Instant::now();
        engine.unload_model().await;
        let unload = ms(t);
        println!(
            "whisper {model} #{round}: load {load} ms, first call {first} ms, unload {unload} ms, rss {before} -> {loaded} -> {} MB",
            rss_mb()
        );
    }
}

#[tokio::test]
#[ignore]
async fn bench_gigaam_load_unload() {
    let Some(dir) = models_dir() else { return };
    let engine = crate::gigaam_engine::GigaamEngine::new_with_models_dir(Some(dir))
        .expect("engine");
    let _ = engine.discover_models().await;
    for round in 1..=3 {
        let before = rss_mb();
        let t = Instant::now();
        engine.load_model(crate::gigaam_engine::GIGAAM_MODEL_NAME).await.expect("load");
        let load = ms(t);
        let t = Instant::now();
        let _ = engine.transcribe_audio(probe_audio()).await;
        let first = ms(t);
        let loaded = rss_mb();
        let t = Instant::now();
        engine.unload_model().await;
        let unload = ms(t);
        println!(
            "gigaam #{round}: load {load} ms, first call {first} ms, unload {unload} ms, rss {before} -> {loaded} -> {} MB",
            rss_mb()
        );
    }
}

#[tokio::test]
#[ignore]
async fn bench_parakeet_load_unload() {
    let Some(dir) = models_dir() else { return };
    let engine = crate::parakeet_engine::ParakeetEngine::new_with_models_dir(Some(dir)).expect("engine");
    let _ = engine.discover_models().await;
    for round in 1..=3 {
        let before = rss_mb();
        let t = Instant::now();
        engine.load_model(crate::config::DEFAULT_PARAKEET_MODEL).await.expect("load");
        let load = ms(t);
        let t = Instant::now();
        let _ = engine.transcribe_audio(probe_audio()).await;
        let first = ms(t);
        let loaded = rss_mb();
        let t = Instant::now();
        engine.unload_model().await;
        let unload = ms(t);
        println!(
            "parakeet #{round}: load {load} ms, first call {first} ms, unload {unload} ms, rss {before} -> {loaded} -> {} MB",
            rss_mb()
        );
    }
}

/// Идут ли кадры звука компьютера, когда ничего не играет: от этого зависит сторож записи
/// (`session_watch.rs`): тишина должна быть кадрами с нулями, а не их отсутствием.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore]
async fn bench_system_tap_frames_in_silence() {
    use futures_util::StreamExt;
    let capture = super::capture::CoreAudioCapture::new().expect("capture");
    let mut stream = capture.stream().expect("stream");
    let rate = stream.sample_rate();
    let t = Instant::now();
    let (mut total, mut nonzero) = (0u64, 0u64);
    while t.elapsed().as_secs() < 5 {
        match tokio::time::timeout(std::time::Duration::from_millis(500), stream.next()).await {
            Ok(Some(s)) => {
                total += 1;
                if s != 0.0 {
                    nonzero += 1;
                }
            }
            Ok(None) => break,
            Err(_) => {}
        }
    }
    println!(
        "system tap: {rate} Hz, {total} samples in {} ms ({:.0} per second), non-zero {nonzero}",
        ms(t),
        total as f64 / t.elapsed().as_secs_f64()
    );
}

/// Процессорное время процесса (user + system), секунды.
fn cpu_secs() -> f64 {
    let out = std::process::Command::new("ps")
        .args(["-o", "cputime=", "-p", &std::process::id().to_string()])
        .output()
        .expect("ps");
    // [ч:]м:с.сс
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .split(':')
        .fold(0.0, |acc, part| acc * 60.0 + part.parse::<f64>().unwrap_or(0.0))
}

/// Забытая запись на тишине, час: сколько процессора берут детектор речи и сохранение, как
/// растёт файл и память. Час звука прогоняется быстрее настоящего времени: процессорное время
/// на час звука и есть средняя нагрузка (делить на 3600 с). Захват звука в замер не входит
/// (он одинаков для речи и тишины), распознавание на тишине не вызывается вовсе: детектор не
/// отдаёт кусков. Тишина — нули, как отдаёт звук компьютера, и слабый шум, как у микрофона.
#[test]
#[ignore]
fn bench_idle_recording_hour() {
    use crate::audio::vad::ContinuousVadProcessor;
    let minutes: usize = std::env::var("SHADE_BENCH_IDLE_MIN").ok().and_then(|v| v.parse().ok()).unwrap_or(60);
    let dir = std::env::temp_dir().join(format!("shade-idle-bench-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("dir");
    for (name, noise) in [("zeros", 0.0f32), ("room noise -60 dB", 0.001f32)] {
        let mut vad = ContinuousVadProcessor::new(48_000, 500).expect("vad");
        let mut seed = 0x2545_F491u32;
        let mut next = move || {
            // xorshift: шум без зависимостей
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            (seed as f32 / u32::MAX as f32 - 0.5) * 2.0 * noise
        };
        let (rss0, cpu0, t) = (rss_mb(), cpu_secs(), Instant::now());
        let window = 48_000 * 600 / 1000; // окно смесителя, 600 мс
        let checkpoint = 48_000 * super::incremental_saver::CHECKPOINT_SECONDS; // один кусок сохранения
        let mut pieces = 0usize;
        let mut pending: Vec<f32> = Vec::with_capacity(checkpoint);
        let (mut files, mut bytes) = (0u64, 0u64);
        // Кодирует отдельный процесс ffmpeg: его время в cputime нашего процесса не входит,
        // считаем по часам как верхнюю оценку
        let mut encode_ms = 0u128;
        for _ in 0..(minutes * 60 * 1000 / 600) {
            let frame: Vec<f32> = (0..window).map(|_| next()).collect();
            pieces += vad.process_audio(&frame).expect("vad").len();
            pending.extend_from_slice(&frame);
            if pending.len() >= checkpoint {
                let path = dir.join(format!("chunk_{files}.mp4"));
                let te = Instant::now();
                super::encode::encode_single_audio(bytemuck::cast_slice(&pending), 48_000, 1, &path).expect("encode");
                encode_ms += ms(te);
                bytes += std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                let _ = std::fs::remove_file(&path);
                files += 1;
                pending.clear();
            }
        }
        let cpu = cpu_secs() - cpu0;
        println!(
            "idle {minutes} min, {name}: cpu {cpu:.1} s ({:.2}% of one core on average), encode {encode_ms} ms in ffmpeg ({:.2}%), wall {} ms, speech pieces {pieces}, file {:.1} MB ({files} chunks), rss {rss0} -> {} MB",
            cpu / (minutes as f64 * 60.0) * 100.0,
            encode_ms as f64 / (minutes as f64 * 600.0),
            ms(t),
            bytes as f64 / 1_048_576.0,
            rss_mb()
        );
    }
    let _ = std::fs::remove_dir_all(&dir);
}
