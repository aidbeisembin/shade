//! GigaAM v3 e2e RNNT на ONNX: признаки, кодировщик, жадное декодирование RNN-T.
//!
//! Сверено с `v3_e2e_rnnt.yaml` модели и эталонной реализацией onnx-asr (istupakov/onnx-asr,
//! `preprocessors/gigaam.py`, `models/gigaam.py`, `asr.py`), а не взято из описания:
//! - 16 кГц, 64 мел-полосы (шкала HTK, без нормировки, 0-8000 Гц), окно и БПФ 320, шаг 160;
//! - STFT без центрирования и без дополнения краёв: кадров `(N - 320) / 160 + 1`;
//! - окно Ханна (периодическое) и мел-фильтры округлены до bfloat16, как в эталоне v3;
//! - признак: `ln(clamp(mel, 1e-9, 1e9))`;
//! - кодировщик уменьшает число кадров в 4 раза (кадр 40 мс), декодер LSTM 320, joiner 1025
//!   классов, пустой символ `<blk>` последний;
//! - жадное декодирование: не больше 3 символов на кадр кодировщика.
//! Модель не потоковая и рассчитана на куски до 25 с: длиннее режется по самому тихому месту.

use ndarray::{Array1, Array2, Array3, ArrayView1};
use once_cell::sync::Lazy;
use ort::execution_providers::CPUExecutionProvider;
use ort::inputs;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::TensorRef;
use realfft::RealFftPlanner;
use regex::Regex;
use std::path::Path;
use std::sync::Arc;

pub const SAMPLE_RATE: usize = 16_000;
pub const N_MELS: usize = 64;
pub const WIN_LENGTH: usize = 320;
pub const N_FFT: usize = 320;
pub const HOP_LENGTH: usize = 160;
const N_FREQS: usize = N_FFT / 2 + 1;
const CLAMP_MIN: f32 = 1e-9;
const CLAMP_MAX: f32 = 1e9;
const PRED_HIDDEN: usize = 320;
const MAX_TOKENS_PER_STEP: usize = 3;

/// Самый длинный кусок, который модель получает целиком: 25 с.
pub const MAX_CHUNK_SAMPLES: usize = 25 * SAMPLE_RATE;
/// Где искать место разреза: последние 5 с перед пределом.
const SPLIT_SEARCH_SAMPLES: usize = 5 * SAMPLE_RATE;
/// Окно оценки громкости при поиске разреза: 20 мс.
const SPLIT_FRAME: usize = SAMPLE_RATE / 50;
/// Короче 0,1 с модель не получает: такой кусок дополняется тишиной.
const MIN_SAMPLES: usize = SAMPLE_RATE / 10;

pub const ENCODER_FILE: &str = "v3_e2e_rnnt_encoder.int8.onnx";
pub const DECODER_FILE: &str = "v3_e2e_rnnt_decoder.int8.onnx";
pub const JOINT_FILE: &str = "v3_e2e_rnnt_joint.int8.onnx";
pub const VOCAB_FILE: &str = "v3_e2e_rnnt_vocab.txt";
pub const CONFIG_FILE: &str = "v3_e2e_rnnt.yaml";

static DECODE_SPACE_RE: Lazy<Result<Regex, regex::Error>> =
    Lazy::new(|| Regex::new(r"\A\s|\s\B|(\s)\b"));

#[derive(thiserror::Error, Debug)]
pub enum GigaamError {
    #[error("ORT error: {0}")]
    Ort(#[from] ort::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ndarray shape error: {0}")]
    Shape(#[from] ndarray::ShapeError),
    #[error("Model output not found: {0}")]
    OutputNotFound(String),
    #[error("Unexpected GigaAM model: {0}")]
    Config(String),
    #[error("ONNX Runtime unavailable: {0}")]
    RuntimeUnavailable(String),
}

// ─── Признаки ────────────────────────────────────────────────────────────────

/// Округление до bfloat16 (к ближайшему, при равенстве к чётному) прямо из f64, как
/// `np.float64(...).astype(ml_dtypes.bfloat16)` в эталоне. Только обычные числа и ноль:
/// окно и мел-фильтры лежат в [0, 1].
fn bf16_round(x: f64) -> f32 {
    if x == 0.0 || !x.is_finite() {
        return x as f32;
    }
    let bits = x.to_bits();
    let negative = bits >> 63 == 1;
    let mut exponent = ((bits >> 52) & 0x7ff) as i32 - 1023;
    let mantissa = bits & ((1u64 << 52) - 1);
    const SHIFT: u32 = 52 - 7;
    let mut kept = mantissa >> SHIFT;
    let rest = mantissa & ((1u64 << SHIFT) - 1);
    let half = 1u64 << (SHIFT - 1);
    if rest > half || (rest == half && kept & 1 == 1) {
        kept += 1;
    }
    if kept == 1 << 7 {
        kept = 0;
        exponent += 1;
    }
    let value = (1.0 + kept as f64 / 128.0) * 2f64.powi(exponent);
    (if negative { -value } else { value }) as f32
}

/// `np.linspace(start, stop, num)`: `start + i * step`, последний ровно `stop`.
fn linspace(start: f64, stop: f64, num: usize) -> Vec<f64> {
    let step = (stop - start) / (num - 1) as f64;
    (0..num)
        .map(|i| if i == num - 1 { stop } else { start + i as f64 * step })
        .collect()
}

/// Периодическое окно Ханна 320 (`np.hanning(321)[:-1]`), округлённое до bfloat16.
pub fn hann_window() -> Vec<f32> {
    let m = (WIN_LENGTH + 1) as f64;
    (0..WIN_LENGTH)
        .map(|n| {
            let value = 0.5 - 0.5 * (2.0 * std::f64::consts::PI * n as f64 / (m - 1.0)).cos();
            bf16_round(value)
        })
        .collect()
}

/// Мел-фильтры HTK без нормировки, 161 частота × 64 полосы, округлённые до bfloat16
/// (`melscale_fbanks` эталона). Строка: частота, столбец: полоса.
pub fn mel_filterbank() -> Vec<f32> {
    let hz_to_mel = |f: f64| 2595.0 * (1.0 + f / 700.0).log10();
    let mel_to_hz = |m: f64| 700.0 * (10f64.powf(m / 2595.0) - 1.0);
    let all_freqs = linspace(0.0, (SAMPLE_RATE / 2) as f64, N_FREQS);
    let m_pts = linspace(hz_to_mel(0.0), hz_to_mel(8000.0), N_MELS + 2);
    let f_pts: Vec<f64> = m_pts.iter().map(|&m| mel_to_hz(m)).collect();
    let mut fb = vec![0f32; N_FREQS * N_MELS];
    for (i, &f) in all_freqs.iter().enumerate() {
        for j in 0..N_MELS {
            let up = (f - f_pts[j]) / (f_pts[j + 1] - f_pts[j]);
            let down = (f_pts[j + 2] - f) / (f_pts[j + 2] - f_pts[j + 1]);
            fb[i * N_MELS + j] = bf16_round(up.min(down).max(0.0));
        }
    }
    fb
}

/// Лог-мел признаки GigaAM v3.
pub struct FeatureExtractor {
    window: Vec<f32>,
    fbanks: Vec<f32>,
    fft: Arc<dyn realfft::RealToComplex<f32>>,
}

impl FeatureExtractor {
    pub fn new() -> Self {
        let mut planner = RealFftPlanner::<f32>::new();
        Self { window: hann_window(), fbanks: mel_filterbank(), fft: planner.plan_fft_forward(N_FFT) }
    }

    /// Число кадров признаков для `n` отсчётов (без центрирования).
    pub fn frames(n: usize) -> usize {
        if n < WIN_LENGTH {
            0
        } else {
            (n - WIN_LENGTH) / HOP_LENGTH + 1
        }
    }

    /// Признаки `[64, T]` по строкам (полоса, кадр).
    pub fn compute(&self, samples: &[f32]) -> Array2<f32> {
        let frames = Self::frames(samples.len());
        let mut out = Array2::<f32>::zeros((N_MELS, frames));
        let mut input = self.fft.make_input_vec();
        let mut spectrum = self.fft.make_output_vec();
        let mut power = vec![0f32; N_FREQS];
        for t in 0..frames {
            let start = t * HOP_LENGTH;
            for (i, slot) in input.iter_mut().enumerate() {
                *slot = samples[start + i] * self.window[i];
            }
            // Длины совпадают по построению: ошибка здесь невозможна
            if self.fft.process(&mut input, &mut spectrum).is_err() {
                continue;
            }
            for (k, c) in spectrum.iter().enumerate() {
                power[k] = c.re * c.re + c.im * c.im;
            }
            for j in 0..N_MELS {
                let mut mel = 0f32;
                for k in 0..N_FREQS {
                    mel += power[k] * self.fbanks[k * N_MELS + j];
                }
                out[[j, t]] = mel.clamp(CLAMP_MIN, CLAMP_MAX).ln();
            }
        }
        out
    }
}

impl Default for FeatureExtractor {
    fn default() -> Self {
        Self::new()
    }
}

// ─── Нарезка длинных кусков ──────────────────────────────────────────────────

/// Границы кусков не длиннее `max`: разрез в самом тихом окне 20 мс среди последних 5 с
/// перед пределом, чтобы не резать слово. Куски покрывают весь звук без пропусков.
pub fn split_points(samples: &[f32], max: usize) -> Vec<(usize, usize)> {
    let mut pieces = Vec::new();
    let mut start = 0usize;
    while samples.len() - start > max {
        let limit = start + max;
        let search_from = limit.saturating_sub(SPLIT_SEARCH_SAMPLES).max(start + SPLIT_FRAME);
        let mut best = limit;
        let mut best_energy = f32::INFINITY;
        let mut frame_start = search_from;
        while frame_start + SPLIT_FRAME <= limit {
            let energy: f32 = samples[frame_start..frame_start + SPLIT_FRAME].iter().map(|x| x * x).sum();
            // При равной громкости берём более позднее окно: кусок длиннее, разрезов меньше
            if energy <= best_energy {
                best_energy = energy;
                best = frame_start + SPLIT_FRAME / 2;
            }
            frame_start += SPLIT_FRAME / 2;
        }
        pieces.push((start, best));
        start = best;
    }
    pieces.push((start, samples.len()));
    pieces
}

// ─── Модель ──────────────────────────────────────────────────────────────────

/// Параметры `v3_e2e_rnnt.yaml`, которые обязаны совпасть с тем, что считает этот модуль.
/// Другая модель в той же папке (или другая версия файла) не загружается молча.
pub fn check_config(yaml: &str) -> Result<(), GigaamError> {
    let expected: [(&str, &str); 8] = [
        ("model_class", "rnnt"),
        ("sample_rate", "16000"),
        ("features", "64"),
        ("win_length", "320"),
        ("hop_length", "160"),
        ("n_fft", "320"),
        ("mel_scale", "htk"),
        ("center", "false"),
    ];
    for (key, want) in expected {
        let found = yaml.lines().find_map(|line| {
            let (k, v) = line.trim().split_once(':')?;
            (k.trim() == key).then(|| v.trim().to_string())
        });
        match found {
            Some(value) if value == want => {}
            Some(value) => {
                return Err(GigaamError::Config(format!("{key} is {value}, expected {want}")));
            }
            None => return Err(GigaamError::Config(format!("{key} is missing in {CONFIG_FILE}"))),
        }
    }
    Ok(())
}

/// Словарь: строка «символ номер», `▁` значит пробел; пустой символ `<blk>`.
pub fn parse_vocab(content: &str) -> Result<(Vec<String>, usize), GigaamError> {
    let mut entries = Vec::new();
    for line in content.lines() {
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            continue;
        }
        let (token, id) = line
            .rsplit_once(' ')
            .ok_or_else(|| GigaamError::Config(format!("bad vocabulary line: {line:?}")))?;
        let id: usize = id
            .parse()
            .map_err(|_| GigaamError::Config(format!("bad vocabulary id: {line:?}")))?;
        entries.push((token.replace('\u{2581}', " "), id));
    }
    let size = entries.iter().map(|(_, id)| id + 1).max().unwrap_or(0);
    let mut vocab = vec![String::new(); size];
    let mut blank = None;
    for (token, id) in entries {
        if token == "<blk>" {
            blank = Some(id);
        }
        vocab[id] = token;
    }
    let blank = blank.ok_or_else(|| GigaamError::Config("missing <blk> token in vocabulary".into()))?;
    Ok((vocab, blank))
}

/// Текст из символов: как `_decode_tokens` эталона (пробел в начале убирается, пробел перед
/// знаком препинания тоже).
pub fn tokens_to_text(vocab: &[String], ids: &[usize]) -> String {
    let joined: String = ids.iter().filter_map(|&id| vocab.get(id)).map(String::as_str).collect();
    match &*DECODE_SPACE_RE {
        Ok(regex) => regex
            .replace_all(&joined, |caps: &regex::Captures| if caps.get(1).is_some() { " " } else { "" })
            .to_string(),
        Err(_) => joined.trim().to_string(),
    }
}

fn argmax(values: &[f32]) -> usize {
    let mut best = 0;
    let mut best_value = f32::NEG_INFINITY;
    for (i, &v) in values.iter().enumerate() {
        // Как numpy argmax: при равенстве первый
        if v > best_value {
            best_value = v;
            best = i;
        }
    }
    best
}

pub struct GigaamModel {
    encoder: Session,
    decoder: Session,
    joint: Session,
    vocab: Vec<String>,
    blank: usize,
    features: FeatureExtractor,
}

impl GigaamModel {
    pub fn new(model_dir: &Path) -> Result<Self, GigaamError> {
        crate::ensure_onnx_runtime_available()
            .map_err(|error| GigaamError::RuntimeUnavailable(error.to_string()))?;
        check_config(&std::fs::read_to_string(model_dir.join(CONFIG_FILE))?)?;
        let (vocab, blank) = parse_vocab(&std::fs::read_to_string(model_dir.join(VOCAB_FILE))?)?;
        let encoder = Self::session(&model_dir.join(ENCODER_FILE))?;
        let decoder = Self::session(&model_dir.join(DECODER_FILE))?;
        let joint = Self::session(&model_dir.join(JOINT_FILE))?;
        log::info!("Loaded GigaAM v3 e2e RNNT: {} tokens, blank {}", vocab.len(), blank);
        Ok(Self { encoder, decoder, joint, vocab, blank, features: FeatureExtractor::new() })
    }

    fn session(path: &Path) -> Result<Session, GigaamError> {
        Ok(Session::builder()?
            .with_optimization_level(GraphOptimizationLevel::Level3)?
            .with_execution_providers(vec![CPUExecutionProvider::default().build()])?
            .commit_from_file(path)?)
    }

    /// Распознавание 16 кГц моно любой длины: длиннее 25 с режется на куски.
    pub fn transcribe(&mut self, samples: &[f32]) -> Result<String, GigaamError> {
        if samples.len() <= MAX_CHUNK_SAMPLES {
            return self.transcribe_chunk(samples);
        }
        let pieces = split_points(samples, MAX_CHUNK_SAMPLES);
        log::info!(
            "GigaAM: {:.1} s of speech split into {} pieces of at most 25 s",
            samples.len() as f32 / SAMPLE_RATE as f32,
            pieces.len()
        );
        let mut texts = Vec::with_capacity(pieces.len());
        for (start, end) in pieces {
            let text = self.transcribe_chunk(&samples[start..end])?;
            if !text.trim().is_empty() {
                texts.push(text.trim().to_string());
            }
        }
        Ok(texts.join(" "))
    }

    /// Один кусок до 25 с.
    pub fn transcribe_chunk(&mut self, samples: &[f32]) -> Result<String, GigaamError> {
        let padded;
        let samples = if samples.len() < MIN_SAMPLES {
            padded = {
                let mut v = samples.to_vec();
                v.resize(MIN_SAMPLES, 0.0);
                v
            };
            &padded[..]
        } else {
            samples
        };
        let features = self.features.compute(samples);
        let frames = features.ncols();
        let features = features.insert_axis(ndarray::Axis(0)); // [1, 64, T]
        let length = Array1::from_vec(vec![frames as i64]);

        let (encoded, encoded_len) = {
            let outputs = self.encoder.run(inputs![
                "audio_signal" => TensorRef::from_array_view(features.view())?,
                "length" => TensorRef::from_array_view(length.view())?,
            ])?;
            let encoded = outputs
                .get("encoded")
                .ok_or_else(|| GigaamError::OutputNotFound("encoded".into()))?
                .try_extract_array::<f32>()?
                .to_owned();
            let encoded_len = outputs
                .get("encoded_len")
                .ok_or_else(|| GigaamError::OutputNotFound("encoded_len".into()))?
                .try_extract_array::<i32>()?
                .iter()
                .next()
                .copied()
                .unwrap_or(0);
            (encoded, encoded_len)
        };
        // [1, 768, T'] → [T', 768]
        let encoded = encoded.into_dimensionality::<ndarray::Ix3>()?;
        let encoded = encoded.index_axis(ndarray::Axis(0), 0).reversed_axes().to_owned();
        let steps = (encoded_len.max(0) as usize).min(encoded.nrows());

        let ids = self.greedy_decode(&encoded, steps)?;
        Ok(tokens_to_text(&self.vocab, &ids))
    }

    fn run_decoder(
        &mut self,
        token: usize,
        h: &Array3<f32>,
        c: &Array3<f32>,
    ) -> Result<(Array3<f32>, Array3<f32>, Array3<f32>), GigaamError> {
        let x = Array2::from_shape_vec((1, 1), vec![token as i64])?;
        let outputs = self.decoder.run(inputs![
            "x" => TensorRef::from_array_view(x.view())?,
            "h.1" => TensorRef::from_array_view(h.view())?,
            "c.1" => TensorRef::from_array_view(c.view())?,
        ])?;
        let take = |name: &str| -> Result<Array3<f32>, GigaamError> {
            Ok(outputs
                .get(name)
                .ok_or_else(|| GigaamError::OutputNotFound(name.into()))?
                .try_extract_array::<f32>()?
                .to_owned()
                .into_dimensionality::<ndarray::Ix3>()?)
        };
        Ok((take("dec")?, take("h")?, take("c")?))
    }

    fn run_joint(&mut self, enc: ArrayView1<f32>, dec: &Array3<f32>) -> Result<Vec<f32>, GigaamError> {
        // enc [768] → [1, 768, 1]; dec [1, 1, 320] → [1, 320, 1] (та же память)
        let enc = enc.to_owned().into_shape_with_order((1, enc.len(), 1))?;
        let dec = dec.to_owned().into_shape_with_order((1, PRED_HIDDEN, 1))?;
        let outputs = self.joint.run(inputs![
            "enc" => TensorRef::from_array_view(enc.view())?,
            "dec" => TensorRef::from_array_view(dec.view())?,
        ])?;
        Ok(outputs
            .get("joint")
            .ok_or_else(|| GigaamError::OutputNotFound("joint".into()))?
            .try_extract_array::<f32>()?
            .iter()
            .copied()
            .collect())
    }

    fn greedy_decode(&mut self, encoded: &Array2<f32>, steps: usize) -> Result<Vec<usize>, GigaamError> {
        let blank = self.blank;
        let zeros = || Array3::<f32>::zeros((1, 1, PRED_HIDDEN));
        // Модель нужна обоим замыканиям по очереди: RefCell вместо двух &mut
        let this = std::cell::RefCell::new(self);
        greedy_rnnt(
            steps,
            blank,
            (zeros(), zeros()),
            |token, (h, c): &(Array3<f32>, Array3<f32>)| {
                let (dec, h, c) = this.borrow_mut().run_decoder(token, h, c)?;
                Ok((dec, (h, c)))
            },
            |t, dec| this.borrow_mut().run_joint(encoded.row(t), dec),
        )
    }
}

/// Жадное RNN-T (как `_AsrWithTransducerDecoding._decoding` эталона): на каждом кадре символ с
/// наибольшей оценкой; пустой символ или `MAX_TOKENS_PER_STEP` символов подряд переводят на
/// следующий кадр. Состояние декодера меняется только с новым символом, а выход декодера зависит
/// только от последнего символа и состояния, поэтому до нового символа он не пересчитывается.
pub fn greedy_rnnt<S, D, E>(
    steps: usize,
    blank: usize,
    initial_state: S,
    mut decoder: impl FnMut(usize, &S) -> Result<(D, S), E>,
    mut joint: impl FnMut(usize, &D) -> Result<Vec<f32>, E>,
) -> Result<Vec<usize>, E> {
    let mut state = initial_state;
    let mut cached: Option<(D, S)> = None;
    let mut tokens: Vec<usize> = Vec::new();
    let mut t = 0usize;
    let mut emitted = 0usize;
    while t < steps {
        if cached.is_none() {
            let last = tokens.last().copied().unwrap_or(blank);
            cached = Some(decoder(last, &state)?);
        }
        let token = {
            let (dec, _) = cached.as_ref().expect("decoder output is cached above");
            argmax(&joint(t, dec)?)
        };
        if token != blank {
            let (_, new_state) = cached.take().expect("decoder output is cached above");
            state = new_state;
            tokens.push(token);
            emitted += 1;
        }
        if token == blank || emitted == MAX_TOKENS_PER_STEP {
            t += 1;
            emitted = 0;
        }
    }
    Ok(tokens)
}

impl Drop for GigaamModel {
    fn drop(&mut self) {
        log::debug!("Dropping GigaAM model");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bf16_rounding_matches_reference_values() {
        // Значения np.hanning(321)[:-1].astype(bfloat16) для n = 1, 80, 160
        assert_eq!(bf16_round(0.0), 0.0);
        assert_eq!(bf16_round(1.0), 1.0);
        assert_eq!(bf16_round(0.5), 0.5);
        // 1 + 1/256 ровно посередине между 1 и 1 + 1/128: к чётному, то есть 1
        assert_eq!(bf16_round(1.0 + 1.0 / 256.0), 1.0);
        // чуть больше середины: вверх
        assert_eq!(bf16_round(1.0 + 1.0 / 256.0 + 1e-9), 1.0 + 1.0 / 128.0);
        let w = hann_window();
        assert_eq!(w.len(), 320);
        assert_eq!(w[0], 0.0);
        assert_eq!(w[160], 1.0);
        assert_eq!(w[80], 0.5);
    }

    #[test]
    fn filterbank_shape_and_triangles() {
        let fb = mel_filterbank();
        assert_eq!(fb.len(), N_FREQS * N_MELS);
        // Нулевая частота ни в одну полосу не входит, каждая полоса чем-то покрыта
        assert!((0..N_MELS).all(|j| fb[j] == 0.0));
        for j in 0..N_MELS {
            assert!((0..N_FREQS).any(|i| fb[i * N_MELS + j] > 0.0), "band {j} is empty");
        }
        assert!(fb.iter().all(|&v| (0.0..=1.0).contains(&v)));
    }

    #[test]
    fn frames_follow_uncentered_stft() {
        assert_eq!(FeatureExtractor::frames(0), 0);
        assert_eq!(FeatureExtractor::frames(319), 0);
        assert_eq!(FeatureExtractor::frames(320), 1);
        assert_eq!(FeatureExtractor::frames(479), 1);
        assert_eq!(FeatureExtractor::frames(480), 2);
        assert_eq!(FeatureExtractor::frames(16_000), 99);
        let fx = FeatureExtractor::new();
        let f = fx.compute(&vec![0.0; 16_000]);
        assert_eq!(f.dim(), (64, 99));
        // Тишина: ln(1e-9)
        assert!((f[[0, 0]] - (1e-9f32).ln()).abs() < 1e-4);
    }

    #[test]
    fn config_must_match_what_we_compute() {
        let good = "model_class: rnnt\nsample_rate: 16000\npreprocessor:\n  features: 64\n  win_length: 320\n  hop_length: 160\n  mel_scale: htk\n  n_fft: 320\n  center: false\n";
        assert!(check_config(good).is_ok());
        let other_hop = good.replace("hop_length: 160", "hop_length: 200");
        let err = check_config(&other_hop).unwrap_err().to_string();
        assert!(err.contains("hop_length"), "{err}");
        let missing = good.replace("  center: false\n", "");
        assert!(check_config(&missing).unwrap_err().to_string().contains("center"));
    }

    #[test]
    fn vocab_and_text_like_reference() {
        let (vocab, blank) = parse_vocab("<unk> 0\n. 1\n, 2\n\u{2581} 3\nе 4\n\u{2581}с 5\nт 6\n<blk> 7\n").unwrap();
        assert_eq!(blank, 7);
        assert_eq!(vocab[3], " ");
        // « с» «т» «е» «,» « » «с» → «сте, с»: пробел в начале убран
        assert_eq!(tokens_to_text(&vocab, &[5, 6, 4, 2, 3, 5]), "сте, с");
        // пробел перед точкой убирается
        assert_eq!(tokens_to_text(&vocab, &[5, 3, 1]), "с.");
        assert!(parse_vocab("<unk> 0\n").is_err());
    }

    #[test]
    fn long_audio_is_split_without_gaps_and_at_silence() {
        // 26 с: 20 с тона, 0,5 с тишины, ещё 5,5 с тона
        let tone = |n: usize| (0..n).map(|i| (i as f32 * 0.05).sin() * 0.3).collect::<Vec<_>>();
        let mut audio = tone(20 * SAMPLE_RATE);
        let silence_at = audio.len();
        audio.extend(vec![0.0; SAMPLE_RATE / 2]);
        audio.extend(tone(11 * SAMPLE_RATE / 2));
        let pieces = split_points(&audio, MAX_CHUNK_SAMPLES);
        assert_eq!(pieces.len(), 2);
        assert_eq!(pieces[0].0, 0);
        assert_eq!(pieces.last().unwrap().1, audio.len());
        for w in pieces.windows(2) {
            assert_eq!(w[0].1, w[1].0, "no gap and no overlap");
        }
        for (s, e) in &pieces {
            assert!(e - s <= MAX_CHUNK_SAMPLES);
        }
        let cut = pieces[0].1;
        assert!(cut >= silence_at && cut <= silence_at + SAMPLE_RATE / 2, "cut {cut} lands in the silence");
    }

    #[test]
    fn very_long_audio_without_pauses_still_splits() {
        let audio: Vec<f32> = (0..(80 * SAMPLE_RATE)).map(|i| (i as f32 * 0.01).sin()).collect();
        let pieces = split_points(&audio, MAX_CHUNK_SAMPLES);
        assert!(pieces.len() >= 4);
        assert!(pieces.iter().all(|(s, e)| e > s && e - s <= MAX_CHUNK_SAMPLES));
        assert_eq!(pieces.last().unwrap().1, audio.len());
        // короткий звук не режется
        assert_eq!(split_points(&audio[..SAMPLE_RATE], MAX_CHUNK_SAMPLES), vec![(0, SAMPLE_RATE)]);
    }

    /// Оценки joiner: на кадре `t` после `k` выданных на этом кадре символов.
    fn scripted(frames: Vec<Vec<usize>>, blank: usize, vocab: usize) -> impl FnMut(usize, &(usize, usize)) -> Result<Vec<f32>, ()> {
        // dec = (последний символ, номер выдачи на кадре) не нужен: считаем выдачи сами
        let mut seen = (usize::MAX, 0usize);
        move |t, _dec| {
            if seen.0 != t {
                seen = (t, 0);
            }
            let wanted = frames[t].get(seen.1).copied().unwrap_or(blank);
            seen.1 += 1;
            let mut logits = vec![0.0; vocab];
            logits[wanted] = 1.0;
            Ok(logits)
        }
    }

    #[test]
    fn greedy_advances_on_blank_and_caps_three_tokens_per_frame() {
        let blank = 9;
        // Кадр 0: «1 2» и пустой; кадр 1: пустой; кадр 2: модель хочет пять символов подряд
        let frames = vec![vec![1, 2], vec![], vec![3, 4, 5, 6, 7]];
        let mut decoder_calls = Vec::new();
        let tokens = greedy_rnnt(
            3,
            blank,
            0usize,
            |token, state: &usize| {
                decoder_calls.push((token, *state));
                Ok::<_, ()>(((token, *state), state + 1))
            },
            scripted(frames, blank, 10),
        )
        .unwrap();
        // На кадре 2 только три символа: потом переход на следующий кадр (кадров больше нет)
        assert_eq!(tokens, vec![1, 2, 3, 4, 5]);
        // Декодер считается заново только после нового символа, с его состоянием;
        // на пустом символе (кадр 0 конец, кадр 1) используется сохранённый выход
        assert_eq!(decoder_calls, vec![(9, 0), (1, 1), (2, 2), (3, 3), (4, 4)]);
    }

    #[test]
    fn greedy_on_silence_gives_nothing() {
        let tokens = greedy_rnnt(
            50,
            0,
            (),
            |_, _| Ok::<_, ()>(((), ())),
            |_, _| Ok(vec![1.0, 0.5, 0.2]),
        )
        .unwrap();
        assert!(tokens.is_empty());
    }

    #[test]
    fn features_match_reference_preprocessor() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/gigaam");
        let reference: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("reference.json")).unwrap()).unwrap();
        let r = &reference["features"];
        let bytes = std::fs::read(dir.join(r["file"].as_str().unwrap())).unwrap();
        // WAV из фикстур: заголовок 44 байта, PCM 16 бит моно 16 кГц
        assert_eq!(&bytes[36..40], b"data");
        let samples: Vec<f32> = bytes[44..]
            .chunks_exact(2)
            .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0)
            .collect();
        let f = FeatureExtractor::new().compute(&samples);
        let frames = r["frames"].as_u64().unwrap() as usize;
        assert_eq!(f.ncols(), frames);

        // Допуск: округление float32 и порядок сложения. Окно без bfloat16 или сдвиг усиления
        // дают расхождение на порядки больше.
        const TOL: f32 = 2e-3;
        let mut worst = 0f32;
        let mut check = |what: &str, ours: f32, theirs: f64| {
            let d = (ours - theirs as f32).abs();
            worst = worst.max(d);
            assert!(d <= TOL, "{what}: ours {ours}, reference {theirs}");
        };
        for (j, v) in r["band_means"].as_array().unwrap().iter().enumerate() {
            let ours = f.row(j).mean().unwrap();
            check(&format!("band {j} mean"), ours, v.as_f64().unwrap());
        }
        for (t, v) in r["frame_means"].as_array().unwrap().iter().enumerate() {
            let ours = f.column(t).mean().unwrap();
            check(&format!("frame {t} mean"), ours, v.as_f64().unwrap());
        }
        let start = r["middle_start"].as_u64().unwrap() as usize;
        for (k, frame) in r["middle_frames"].as_array().unwrap().iter().enumerate() {
            for (j, v) in frame.as_array().unwrap().iter().enumerate() {
                check(&format!("frame {} band {j}", start + k), f[[j, start + k]], v.as_f64().unwrap());
            }
        }
        eprintln!("features: worst difference from reference {worst:e}");
    }
}
