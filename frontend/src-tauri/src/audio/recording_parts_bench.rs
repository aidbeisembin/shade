//! Замеры отдельных звеньев записи (Shade, вручную): прежде чем чинить, показать на Mac, что
//! звено правда дорогое. Полный прогон записи: `recording_bench.rs`.
//!
//! Запуск из `scripts/bench-recording.sh` не нужен; каталог `SHADE_BENCH_DIR` тот же:
//! `SHADE_BENCH_DIR=/tmp/shade-bench SHADE_BENCH_MODELS=<папка моделей Shade> \
//!  <тестовый бинарник> parts_ --ignored --nocapture --test-threads=1`

use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::recording_bench::usage;

fn dir() -> PathBuf {
    PathBuf::from(std::env::var("SHADE_BENCH_DIR").expect("SHADE_BENCH_DIR"))
}

fn models() -> PathBuf {
    PathBuf::from(std::env::var("SHADE_BENCH_MODELS").expect("SHADE_BENCH_MODELS"))
}

/// Звук прогона, 16 кГц: каждый третий отсчёт после среднего по трём (для нагрузки хватает).
fn speech_16k(seconds: usize) -> Vec<f32> {
    use std::io::Read;
    let mut f = std::fs::File::open(dir().join("audio/speech-60.wav")).expect("speech-60.wav");
    let mut bytes = vec![0u8; 44 + seconds * 48_000 * 2];
    f.read_exact(&mut bytes).expect("wav");
    bytes[44..]
        .chunks_exact(6)
        .map(|c| (0..3).map(|i| i16::from_le_bytes([c[i * 2], c[i * 2 + 1]]) as f32 / 32768.0).sum::<f32>() / 3.0)
        .collect()
}

/// Silero: 4 потока против одного в темпе записи (окно 600 мс = 20 кадров по 30 мс, дальше пауза).
/// `SHADE_BENCH_SILERO`: файл silero_vad.onnx из исходников зависимости.
#[test]
#[ignore = "manual"]
fn parts_silero_threads() {
    use ndarray::{Array1, Array2, Array3};
    use ort::session::{builder::GraphOptimizationLevel, Session};
    use ort::value::TensorRef;
    crate::ensure_onnx_runtime_available().expect("onnx");
    let model = std::fs::read(std::env::var("SHADE_BENCH_SILERO").expect("SHADE_BENCH_SILERO")).expect("onnx");
    let audio = speech_16k(30);
    let mut answers: Vec<Vec<f32>> = Vec::new();
    for (name, threads, spin) in [("4 threads", 4, true), ("4 threads, no spinning", 4, false), ("1 thread", 1, true)] {
        let before = usage().mb;
        let mut session = Session::builder()
            .and_then(|b| b.with_optimization_level(GraphOptimizationLevel::Level3))
            .and_then(|b| b.with_intra_threads(threads))
            .and_then(|b| b.with_intra_op_spinning(spin))
            .and_then(|b| b.commit_from_memory(&model))
            .expect("session");
        let (mut h, mut c) = (Array3::<f32>::zeros((2, 1, 64)), Array3::<f32>::zeros((2, 1, 64)));
        let rate = Array1::from_vec(vec![16_000i64]);
        let mut probs = Vec::new();
        let (t, from) = (Instant::now(), usage());
        let mut busy = Duration::ZERO;
        for (i, window) in audio.chunks(9_600).enumerate() {
            let w = Instant::now();
            for frame in window.chunks_exact(480) {
                let input = Array2::from_shape_vec((1, 480), frame.to_vec()).unwrap();
                let out = session
                    .run(ort::inputs![
                        TensorRef::from_array_view(input.view()).unwrap(),
                        TensorRef::from_array_view(rate.view()).unwrap(),
                        TensorRef::from_array_view(h.view()).unwrap(),
                        TensorRef::from_array_view(c.view()).unwrap()
                    ])
                    .unwrap();
                let h2 = out["hn"].try_extract_array::<f32>().unwrap().to_owned();
                let c2 = out["cn"].try_extract_array::<f32>().unwrap().to_owned();
                probs.push(*out["output"].try_extract_array::<f32>().unwrap().first().unwrap());
                h = h2.into_shape_with_order((2, 1, 64)).unwrap();
                c = c2.into_shape_with_order((2, 1, 64)).unwrap();
            }
            busy += w.elapsed();
            let next = Duration::from_millis(600 * (i as u64 + 1));
            std::thread::sleep(next.saturating_sub(t.elapsed()));
        }
        let (secs, to) = (t.elapsed().as_secs_f64(), usage());
        println!(
            "silero {name}: {:.1} % of a core, {:.2} ms per 600 ms window, memory {:+.1} MB",
            (to.cpu - from.cpu) / secs * 100.0,
            busy.as_secs_f64() * 1000.0 / (audio.len() / 9_600) as f64,
            to.mb - before
        );
        answers.push(probs);
    }
    for (i, a) in answers.iter().enumerate().skip(1) {
        let worst = a.iter().zip(&answers[0]).map(|(x, y)| (x - y).abs()).fold(0.0f32, f32::max);
        println!("silero answers, variant {i} against 4 threads: {} frames, max difference {worst:e}", a.len());
        assert_eq!(a.len(), answers[0].len());
    }
}

/// Цена состояния Whisper на кусок речи (компиляция шейдеров Metal) рядом с самим распознаванием.
#[test]
#[ignore = "manual"]
fn parts_whisper_state() {
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};
    let audio = speech_16k(12);
    let name = std::env::var("SHADE_BENCH_MODEL").ok().filter(|m| !m.is_empty()).unwrap_or_else(|| "large-v3-turbo".into());
    let mut params = WhisperContextParameters::default();
    params.use_gpu = true;
    params.flash_attn = true;
    let t = Instant::now();
    let ctx = WhisperContext::new_with_params(&models().join(format!("ggml-{name}.bin")).to_string_lossy(), params).expect("model");
    println!("whisper {name}: load {} ms", t.elapsed().as_millis());
    let (mut create, mut full, mut cpu) = (Vec::new(), Vec::new(), Vec::new());
    for _ in 0..12 {
        let from = usage();
        let t = Instant::now();
        let mut state = ctx.create_state().expect("state");
        create.push(t.elapsed().as_secs_f64() * 1000.0);
        cpu.push((usage().cpu - from.cpu) * 1000.0);
        let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        p.set_language(Some("ru"));
        p.set_print_progress(false);
        p.set_print_realtime(false);
        p.set_print_special(false);
        p.set_print_timestamps(false);
        let t = Instant::now();
        state.full(p, &audio).expect("full");
        full.push(t.elapsed().as_secs_f64() * 1000.0);
    }
    let first = create[0];
    let mid = |v: &mut Vec<f64>| {
        v.sort_by(|a, b| a.total_cmp(b));
        v[v.len() / 2]
    };
    println!(
        "whisper {name}: create_state first {first:.0} ms, median {:.0} ms wall, {:.0} ms cpu; recognition of 12 s: median {:.0} ms",
        mid(&mut create),
        mid(&mut cpu),
        mid(&mut full)
    );
}

/// EBU R128: цена обратного вызова микрофона на 1-й, 10-й, 60-й и 180-й минуте.
#[test]
#[ignore = "manual"]
fn parts_loudness_growth() {
    let speech: Vec<f32> = speech_16k(60);
    let mut n = super::audio_processing::LoudnessNormalizer::new(1, 48_000).expect("normalizer");
    let before = usage().mb;
    let mut minute = 0;
    for mark in [1, 10, 60, 180] {
        while minute < mark {
            n.normalize_loudness(&speech); // минута звука: 16 кГц × 60 с = 20 с при 48 кГц
            n.normalize_loudness(&speech);
            n.normalize_loudness(&speech);
            minute += 1;
        }
        let from = usage().cpu;
        let mut worst = Duration::ZERO;
        for chunk in speech.chunks_exact(512).take(1_875) {
            let t = Instant::now();
            n.normalize_loudness(chunk);
            worst = worst.max(t.elapsed());
        }
        // 1875 × 512 = 20 секунд звука
        println!(
            "loudness at minute {mark}: {:.2} % of a core, worst callback {:.2} ms, memory {:+.1} MB",
            (usage().cpu - from) / 20.0 * 100.0,
            worst.as_secs_f64() * 1000.0,
            usage().mb - before
        );
    }
}

/// Буфер VAD в тишине: час записи, в которой никто не говорит.
#[test]
#[ignore = "manual"]
fn parts_vad_silence_growth() {
    let mut vad = super::vad::ContinuousVadProcessor::new(48_000, 500)
        .expect("vad")
        .with_live_limits(super::vad::LiveLimits::DEFAULT);
    // Шум −60 дБ, одно окно 600 мс
    let mut x = 20_261_223u32;
    let noise: Vec<f32> = (0..28_800)
        .map(|_| {
            x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (x as f32 / u32::MAX as f32 - 0.5) * 0.002
        })
        .collect();
    let start = usage().mb;
    for minute in 1..=60 {
        for _ in 0..100 {
            assert!(vad.process_audio(&noise).expect("vad").is_empty(), "silence must stay silence");
        }
        if [1, 10, 30, 60].contains(&minute) {
            println!("vad in silence, minute {minute}: {:+.1} MB", usage().mb - start);
        }
    }
}

/// Пик памяти «Распознать заново» до самой модели: чтение файла, 16 кГц, поиск речи.
/// `SHADE_BENCH_AUDIO_FILE`: audio.mp4 часовой записи.
#[test]
#[ignore = "manual"]
fn parts_retranscription_memory() {
    let file = PathBuf::from(std::env::var("SHADE_BENCH_AUDIO_FILE").expect("SHADE_BENCH_AUDIO_FILE"));
    let start = usage();
    let step = |name: &str, t: Instant| {
        let u = usage();
        println!("retranscription, {name}: {:.1} s, now {:+.0} MB, peak {:+.0} MB", t.elapsed().as_secs_f64(), u.mb - start.mb, u.peak_mb - start.mb);
    };
    let t = Instant::now();
    let decoded = super::decoder::decode_audio_file(&file).expect("decode");
    step("decoded", t);
    let audio = decoded.to_whisper_format();
    drop(decoded);
    step("16 kHz", t);
    let pieces = super::vad::get_speech_chunks(&audio, 2000).expect("vad");
    step("speech found", t);
    let speech: usize = pieces.iter().map(|p| p.samples.len()).sum();
    println!("retranscription: {:.0} s of audio, {} pieces, {:.0} s of speech", audio.len() as f64 / 16_000.0, pieces.len(), speech as f64 / 16_000.0);
}

/// GigaAM: память сессий при живых кусках. Арена ONNX: `with_arena` против того, что в приложении.
#[test]
#[ignore = "manual"]
fn parts_gigaam_memory() {
    let audio = speech_16k(300);
    let folder = models().join("gigaam").join(crate::gigaam_engine::GIGAAM_MODEL_NAME);
    let before = usage().mb;
    let mut model = crate::gigaam_engine::model::GigaamModel::new(&folder).expect("model");
    println!("gigaam loaded: {:+.1} MB", usage().mb - before);
    let mut from = 0;
    for (i, secs) in [2usize, 8, 3, 6, 8, 4, 25, 8, 5, 7, 25, 3, 8, 6, 8, 8, 8, 8, 8, 8].iter().enumerate() {
        let to = (from + secs * 16_000).min(audio.len());
        let t = Instant::now();
        model.transcribe(&audio[from..to]).expect("transcribe");
        from = to;
        println!("gigaam piece {i} ({secs} s): {} ms, {:+.1} MB", t.elapsed().as_millis(), usage().mb - before);
    }
}

/// `transcripts.json`: цена одной реплики, когда в файле уже много реплик.
#[test]
#[ignore = "manual"]
fn parts_transcript_file_cost() {
    use super::recording_saver::TranscriptSegment;
    let tmp = tempfile::tempdir().expect("tmp");
    let saver = super::recording_saver::RecordingSaver::for_bench(tmp.path().to_path_buf());
    let from = usage();
    let mut spent = Duration::ZERO;
    for i in 0..3_000u64 {
        let t = Instant::now();
        saver.add_transcript_segment(TranscriptSegment {
            id: format!("seg_{i}"),
            text: "Коллеги, давайте начнём с отчёта за прошлую неделю и сразу перейдём к задачам.".into(),
            audio_start_time: i as f64 * 5.0,
            audio_end_time: i as f64 * 5.0 + 4.6,
            duration: 4.6,
            display_time: "[00:00]".into(),
            confidence: 0.9,
            sequence_id: i,
        });
        let one = t.elapsed();
        spent += one;
        if [1, 10, 100, 720, 2_160, 3_000].contains(&(i + 1)) {
            println!(
                "transcripts.json, line {}: {:.1} ms, total {:.1} s, written {:.1} MB, file {:.2} MB",
                i + 1,
                one.as_secs_f64() * 1000.0,
                spent.as_secs_f64(),
                usage().written_mb - from.written_mb,
                std::fs::metadata(tmp.path().join("transcripts.json")).map_or(0, |m| m.len()) as f64 / 1_048_576.0
            );
        }
    }
}
