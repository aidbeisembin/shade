//! Определитель «ru или en» на открытых записях (Shade). Куски 2-8 с из FLEURS dev (Google,
//! CC BY 4.0) и синтезированные наборы; готовит их `tests/fixtures/lang-guard/prep.py`, в
//! репозиторий звук не кладётся. Манифест: `SHADE_LANG_BENCH` (path, label, set, sec через TAB),
//! модели: `SHADE_GUARD_MODELS_DIR` (папка с `ggml-tiny.bin`, `ggml-base.bin`). Без них тест
//! пропускается; `SHADE_REQUIRE_WHISPER=1` делает пропуск ошибкой. Вывод: описание PR.

use super::lang_guard::{verdict_of, GuardVerdict, LangGuard, GUARD_MODEL};
use super::ru_en::SAMPLE_RATE;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// WAV 16 кГц, моно, 16 бит: отсчёты блока `data`.
pub(super) fn read_wav_file(path: &Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let mut pos = 12;
    while pos + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + size).min(bytes.len())];
        if &bytes[pos..pos + 4] == b"fmt " {
            let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            assert_eq!((body[2], rate, body[14]), (1, 16_000, 16), "{}: 16 kHz mono 16 bit", path.display());
        }
        if &bytes[pos..pos + 4] == b"data" {
            return body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        }
        pos += 8 + size + (size & 1);
    }
    panic!("{}: no data chunk", path.display());
}

struct Item {
    path: PathBuf,
    label: String,
    set: String,
    sec: String,
}

fn manifest() -> Option<(Vec<Item>, PathBuf)> {
    let (Ok(m), Ok(dir)) = (std::env::var("SHADE_LANG_BENCH"), std::env::var("SHADE_GUARD_MODELS_DIR")) else {
        assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_LANG_BENCH and SHADE_GUARD_MODELS_DIR are required");
        eprintln!("skip: SHADE_LANG_BENCH or SHADE_GUARD_MODELS_DIR not set");
        return None;
    };
    let items = std::fs::read_to_string(&m)
        .expect("manifest")
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            (f.len() >= 4).then(|| Item { path: PathBuf::from(f[0]), label: f[1].into(), set: f[2].into(), sec: f[3].into() })
        })
        .collect();
    Some((items, PathBuf::from(dir)))
}

#[derive(Default)]
struct Tally {
    n: usize,
    right: usize,
    confident_en: usize,
    confident_ru: usize,
    unsure: usize,
}

impl Tally {
    fn line(&self) -> String {
        let pct = |k: usize| 100.0 * k as f64 / self.n.max(1) as f64;
        format!(
            "n={:4}  верно {:5.1}%  уверенно en {:5.1}%  уверенно ru {:5.1}%  сомнение {:4.1}%",
            self.n,
            pct(self.right),
            pct(self.confident_en),
            pct(self.confident_ru),
            pct(self.unsure)
        )
    }
}

#[test]
fn lang_guard_on_open_recordings() {
    let Some((items, dir)) = manifest() else { return };
    let audio: Vec<Vec<f32>> = items.iter().map(|i| read_wav_file(&i.path)).collect();
    let mut chosen_accuracy = None;
    for model in ["tiny", "base"] {
        let path = dir.join(format!("ggml-{model}.bin"));
        if !path.exists() {
            eprintln!("{model}: no model, skipped");
            continue;
        }
        let mut guard = LangGuard::load(&path, true).expect("load guard model");
        let _ = guard.probs(&audio[0]); // прогрев
        let mut by_set: BTreeMap<String, Tally> = BTreeMap::new();
        let mut by_len: BTreeMap<String, Tally> = BTreeMap::new();
        let mut times = Vec::new();
        let mut fleurs = Tally::default();
        for (item, samples) in items.iter().zip(&audio) {
            let t = Instant::now();
            let probs = guard.probs(samples);
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            let (ru, en) = probs.unwrap_or((0.0, 0.0));
            let picked = if en > ru { "en" } else { "ru" };
            let verdict = verdict_of(ru, en);
            let mut add = |t: &mut Tally| {
                t.n += 1;
                t.right += (picked == item.label) as usize;
                t.confident_en += (verdict == GuardVerdict::En) as usize;
                t.confident_ru += (verdict == GuardVerdict::Ru) as usize;
                t.unsure += (verdict == GuardVerdict::Unsure) as usize;
            };
            add(by_set.entry(item.set.clone()).or_default());
            if item.set.starts_with("fleurs") {
                add(by_len.entry(format!("{}_{}s", item.label, item.sec)).or_default());
                add(&mut fleurs);
            }
        }
        times.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let mean = times.iter().sum::<f64>() / times.len() as f64;
        let p95 = times[(times.len() * 95 / 100).min(times.len() - 1)];
        let speech: f64 = audio.iter().map(|a| a.len() as f64 / SAMPLE_RATE as f64).sum();
        println!("\n=== {model}: {} кусков, {:.0} с звука, на кусок {mean:.0} мс (p95 {p95:.0} мс), всего {:.1} с", items.len(), speech, times.iter().sum::<f64>() / 1000.0);
        println!("FLEURS всего        {}", fleurs.line());
        for (k, t) in &by_set {
            println!("{k:20}{}", t.line());
        }
        for (k, t) in &by_len {
            println!("  {k:18}{}", t.line());
        }
        if model == GUARD_MODEL {
            chosen_accuracy = Some(fleurs.right as f64 / fleurs.n.max(1) as f64);
        }
    }
    if let Some(acc) = chosen_accuracy {
        assert!(acc >= 0.95, "{GUARD_MODEL}: accuracy {acc:.3} below 95% on FLEURS chunks");
    }
}
