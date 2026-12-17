//! Замер «Русского и английского» до и после PR Б (вручную, `#[ignore]`), Shade 04.12.2026.
//!
//! Куски: либо живая нарезка VAD по длинной записи (`SHADE_RUEN_BENCH_WAV`, WAV 16 кГц моно, нарезка
//! как в `pipeline.rs`: пауза 500 мс, пределы `LiveLimits::DEFAULT`; размер окна `SHADE_RUEN_BENCH_WINDOW`), либо готовые
//! куски из списка (`SHADE_RUEN_BENCH_MANIFEST`: path, label, set, sec через TAB, как у FLEURS в
//! `tests/fixtures/lang-guard`). Модель: `SHADE_WHISPER_MODELS_DIR`, `SHADE_WHISPER_MODEL`
//! (по умолчанию `large-v3-turbo`). Правила: `SHADE_RUEN_BENCH_RULES` (`before,current`).
//!
//! `SHADE_RUEN_BENCH_RAW48` (звук 48 кГц, f32le, `ffmpeg -i audio.mp4 -f f32le -ac 1 -ar 48000`): живая
//! нарезка идёт по нему, как в приложении (окна смеси по 600 мс, понижение частоты в `vad.rs`).
//! Другие замеры файла: `bench_vad_coverage` и `bench_live_pieces` (только VAD), `bench_finalize_counts`
//! (чистка перед сохранением), `bench_ru_en_signals` и `bench_ru_en_window` (сигналы языка),
//! `bench_tiny_lid` (язык по Whisper tiny); входы описаны у каждого.
//!
//! Правило `hybrid` (шаг 4 PR Б, только замер): отрезки как у `current`, русские распознаёт GigaAM
//! (`SHADE_GIGAAM_MODEL_DIR`), английские Whisper. Пиковая память: `/usr/bin/time -l` вокруг запуска.
//!
//! Каждый отрезок пишется строкой TSV в `SHADE_RUEN_BENCH_OUT` (локальный файл, вместе с текстом:
//! в репозиторий и описание PR идут только числа). На экран: время и число строк.
//!
//! ```text
//! SHADE_WHISPER_MODELS_DIR=~/Library/Application\ Support/com.aidbeisembin.shade/models \
//! SHADE_RUEN_BENCH_WAV=/tmp/shade-asr/meeting.wav SHADE_RUEN_BENCH_OUT=/tmp/shade-asr/out.tsv \
//! CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE \
//! cargo test --lib ru_en_bench::bench_ru_en_rules -- --ignored --nocapture
//! ```

use super::lang_guard_tests::read_wav_file;
use super::whisper_engine::vad_speech_ms;
use super::WhisperEngine;
use crate::audio::transcript_quality::{part_fate, word_count, RU_EN_RULES_OVERRIDE};
use crate::gigaam_engine::model::GigaamModel;
use crate::audio::vad::{ContinuousVadProcessor, LiveLimits};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Instant;

const SR: usize = 16_000;

struct Piece {
    id: String,
    label: String,
    start_s: f64,
    samples: Vec<f32>,
}

/// Живая нарезка, как в `pipeline.rs` (тот же код, что `audio/vad_bench.rs`).
fn live_pieces(audio: &[f32]) -> Vec<Piece> {
    // `SHADE_RUEN_BENCH_RAW48`: звук 48 кГц (f32le), как его получает живой VAD в приложении:
    // окна смеси по 600 мс и своё понижение частоты в `vad.rs`
    let raw48 = std::env::var("SHADE_RUEN_BENCH_RAW48").ok().map(|p| {
        std::fs::read(p).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]).clamp(-1.0, 1.0)).collect::<Vec<f32>>()
    });
    let (rate, window, audio) = match &raw48 {
        Some(a) => (48_000u32, 28_800usize, a.as_slice()),
        None => (SR as u32, 800usize, audio),
    };
    let window = std::env::var("SHADE_RUEN_BENCH_WINDOW").ok().and_then(|w| w.parse().ok()).unwrap_or(window);
    // `SHADE_RUEN_BENCH_OLD_RESAMPLER`: прежнее понижение частоты (как в beta.5)
    crate::audio::vad::FORCE_SIMPLE_RESAMPLER.store(std::env::var("SHADE_RUEN_BENCH_OLD_RESAMPLER").is_ok(), Ordering::SeqCst);
    // `SHADE_RUEN_BENCH_BATCH=<мс>`: нарезка импорта и «Распознать заново» (16 кГц, пауза в мс)
    let mut segs = Vec::new();
    if let Some(ms) = std::env::var("SHADE_RUEN_BENCH_BATCH").ok().and_then(|v| v.parse().ok()) {
        segs = crate::audio::vad::get_speech_chunks(audio, ms).unwrap();
    } else {
        let mut vad = ContinuousVadProcessor::new(rate, 500).unwrap().with_live_limits(LiveLimits::DEFAULT);
        for window in audio.chunks(window) {
            segs.extend(vad.process_audio(window).unwrap());
        }
        segs.extend(vad.flush().unwrap());
    }
    segs.into_iter()
        .filter(|s| s.samples.len() >= 800)
        .enumerate()
        .map(|(i, s)| Piece { id: format!("{i}"), label: "live".into(), start_s: s.start_timestamp_ms / 1000.0, samples: s.samples })
        .collect()
}

fn manifest_pieces(path: &str) -> Vec<Piece> {
    let step: usize = std::env::var("SHADE_RUEN_BENCH_STEP").ok().and_then(|s| s.parse().ok()).unwrap_or(1);
    std::fs::read_to_string(path)
        .expect("manifest")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .enumerate()
        .filter(|(i, _)| i % step == 0)
        .map(|(_, l)| {
            let f: Vec<&str> = l.split('\t').collect();
            Piece { id: f[0].to_string(), label: format!("{}\t{}", f[1], f.get(2).unwrap_or(&"")), start_s: 0.0, samples: read_wav_file(&PathBuf::from(f[0])) }
        })
        .collect()
}

fn clean(text: &str) -> String {
    text.replace(['\t', '\n'], " ")
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn bench_ru_en_rules() {
    let dir = PathBuf::from(std::env::var("SHADE_WHISPER_MODELS_DIR").expect("SHADE_WHISPER_MODELS_DIR"));
    let out_path = std::env::var("SHADE_RUEN_BENCH_OUT").expect("SHADE_RUEN_BENCH_OUT");
    let pieces = if let Ok(wav) = std::env::var("SHADE_RUEN_BENCH_WAV") {
        live_pieces(&read_wav_file(&PathBuf::from(wav)))
    } else {
        manifest_pieces(&std::env::var("SHADE_RUEN_BENCH_MANIFEST").expect("SHADE_RUEN_BENCH_WAV or SHADE_RUEN_BENCH_MANIFEST"))
    };
    let rules = std::env::var("SHADE_RUEN_BENCH_RULES").unwrap_or_else(|_| "before,current".into());
    let name = std::env::var("SHADE_WHISPER_MODEL").unwrap_or_else(|_| "large-v3-turbo".into());
    let e = WhisperEngine::new_with_models_dir(Some(dir)).expect("engine");
    e.discover_models().await.expect("discover");
    e.load_model(&name).await.expect("load model");
    let mut gigaam = std::env::var("SHADE_GIGAAM_MODEL_DIR").ok().map(|d| GigaamModel::new(&PathBuf::from(d)).expect("gigaam model"));
    let mut out = std::fs::File::create(&out_path).expect("out");
    writeln!(out, "rules\tpiece\tlabel\tset\tpiece_start\tpiece_s\trun_start\trun_s\tlang\tp_ru\tp_en\tspeech_ms\tavg_p\twords\tfate\tms\ttext").unwrap();
    eprintln!("{} pieces, rules {rules}, model {name}", pieces.len());
    for rule in rules.split(',') {
        RU_EN_RULES_OVERRIDE.store(if rule == "before" { 1 } else { 0 }, Ordering::SeqCst);
        super::whisper_engine::reset_english_context();
        // Прогрев: первая загрузка ядер Metal не в счёт времени
        if let Some(p) = pieces.first() {
            let _ = e.transcribe_ru_en_report(&p.samples, |_| None).await;
        }
        let t_all = Instant::now();
        // `SHADE_RUEN_BENCH_NO_CONTEXT`: каждый кусок без опоры английского (правило без урока)
        let no_context = std::env::var("SHADE_RUEN_BENCH_NO_CONTEXT").is_ok();
        for p in &pieces {
            if no_context {
                super::whisper_engine::reset_english_context();
            }
            let t = Instant::now();
            let reports = if rule == "hybrid" {
                let gm = gigaam.as_mut().expect("SHADE_GIGAAM_MODEL_DIR for hybrid");
                let mut v = Vec::new();
                let english_around = super::whisper_engine::english_context_next_piece();
                let runs = e.ru_en_runs(&p.samples, english_around).await.expect("runs");
                let whole = super::whisper_engine::whole_piece(&runs, p.samples.len());
                for mut run in runs {
                    let slice = p.samples[run.range.clone()].to_vec();
                    let piece = if run.lang == "ru" {
                        let text = gm.transcribe(&slice).unwrap_or_default();
                        super::whisper_engine::PieceResult { text, confidence: 0.0, is_partial: false, avg_p: None }
                    } else {
                        let en = e.transcribe_once_full(slice.clone(), Some("en".into()), None).await.expect("whisper");
                        if !english_around && crate::audio::transcript_quality::needs_russian_opinion(&en.text) {
                            let ru = e.transcribe_once_full(slice.clone(), Some("ru".into()), None).await.ok();
                            if crate::audio::transcript_quality::keep_short_english(&en.text, ru.as_ref().map(|r| r.text.as_str())) {
                                en
                            } else {
                                run.lang = "ru";
                                let text = gm.transcribe(&slice).unwrap_or_default();
                                super::whisper_engine::PieceResult { text, confidence: 0.0, is_partial: false, avg_p: None }
                            }
                        } else {
                            en
                        }
                    };
                    let speech = if whole { None } else { vad_speech_ms(&p.samples[run.range.clone()]) };
                    let fate = part_fate(speech, piece.avg_p, &piece.text);
                    if fate == crate::audio::transcript_quality::PartFate::Keep {
                        super::whisper_engine::english_context_note(run.lang, &piece.text);
                    }
                    v.push(super::whisper_engine::RunReport { run, piece, fate, speech_ms: speech });
                }
                v
            } else {
                e.transcribe_ru_en_report(&p.samples, |_| None).await.expect("transcribe")
            };
            let ms = t.elapsed().as_millis();
            for r in reports {
                let speech = r.speech_ms.map(|v| v.to_string()).unwrap_or_default();
                let s = r.run.signal;
                let f = |v: Option<f32>| v.map(|x| format!("{x:.4}")).unwrap_or_default();
                let label = if p.label.contains('\t') { p.label.clone() } else { format!("{}\t", p.label) };
                writeln!(
                    out,
                    "{rule}\t{}\t{label}\t{:.2}\t{:.2}\t{:.2}\t{:.2}\t{}\t{}\t{}\t{speech}\t{}\t{}\t{:?}\t{ms}\t{}",
                    p.id,
                    p.start_s,
                    p.samples.len() as f64 / SR as f64,
                    p.start_s + r.run.range.start as f64 / SR as f64,
                    r.run.range.len() as f64 / SR as f64,
                    r.run.lang,
                    f(s.map(|x| x.p_ru)),
                    f(s.map(|x| x.p_en)),
                    f(r.piece.avg_p),
                    word_count(&r.piece.text),
                    r.fate,
                    clean(&r.piece.text),
                )
                .unwrap();
            }
        }
        eprintln!("rules {rule}: {:.1} s", t_all.elapsed().as_secs_f64());
    }
    RU_EN_RULES_OVERRIDE.store(0, Ordering::SeqCst);
}

/// Замер сигналов (шаг 1 PR Б): для отрезков из `SHADE_RUEN_SLICES` (TSV: start, seconds, label) по
/// `SHADE_RUEN_BENCH_WAV` или для кусков из `SHADE_RUEN_BENCH_MANIFEST` пишет долю `en` и тишину при
/// окне кодировщика по длине куска (как в ядре) и полном окне 30 с, и текст при `ru` и при `en`
/// со средней вероятностью токенов. Вывод в `SHADE_RUEN_BENCH_OUT` (локально).
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn bench_ru_en_signals() {
    let dir = PathBuf::from(std::env::var("SHADE_WHISPER_MODELS_DIR").expect("SHADE_WHISPER_MODELS_DIR"));
    let out_path = std::env::var("SHADE_RUEN_BENCH_OUT").expect("SHADE_RUEN_BENCH_OUT");
    let pieces: Vec<Piece> = if let Ok(slices) = std::env::var("SHADE_RUEN_SLICES") {
        let audio = read_wav_file(&PathBuf::from(std::env::var("SHADE_RUEN_BENCH_WAV").expect("wav")));
        std::fs::read_to_string(slices)
            .unwrap()
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                let (s, d): (f64, f64) = (f[0].parse().unwrap(), f[1].parse().unwrap());
                let a = ((s * SR as f64) as usize).min(audio.len());
                let b = (((s + d) * SR as f64) as usize).min(audio.len());
                Piece { id: f[0].to_string(), label: format!("{}\t", f.get(2).unwrap_or(&"")), start_s: s, samples: audio[a..b].to_vec() }
            })
            .collect()
    } else {
        manifest_pieces(&std::env::var("SHADE_RUEN_BENCH_MANIFEST").expect("manifest"))
    };
    let name = std::env::var("SHADE_WHISPER_MODEL").unwrap_or_else(|_| "large-v3-turbo".into());
    let e = WhisperEngine::new_with_models_dir(Some(dir)).expect("engine");
    e.discover_models().await.expect("discover");
    e.load_model(&name).await.expect("load model");
    let mut out = std::fs::File::create(&out_path).expect("out");
    writeln!(out, "piece\tlabel\tset\tsec\tspeech_ms\tsh_en_short\tsh_en_full\tp_ru_text\tw_ru\tp_en_text\tw_en\ttext_ru\ttext_en").unwrap();
    let f = |v: Option<f32>| v.map(|x| format!("{x:.4}")).unwrap_or_default();
    let share = |s: Option<super::ru_en::PartSignal>| s.map(|s| s.p_en / (s.p_ru + s.p_en).max(1e-9));
    for p in &pieces {
        let short = e.ru_en_signal_of(&p.samples).await.unwrap();
        let full = e.ru_en_signal_full_window(&p.samples).await.unwrap();
        let ru = e.transcribe_once_full(p.samples.clone(), Some("ru".into()), None).await.unwrap();
        let en = e.transcribe_once_full(p.samples.clone(), Some("en".into()), None).await.unwrap();
        writeln!(
            out,
            "{}\t{}\t{:.2}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            p.id,
            p.label,
            p.samples.len() as f64 / SR as f64,
            vad_speech_ms(&p.samples).map(|v| v.to_string()).unwrap_or_default(),
            f(share(short)),
            f(share(full)),
            f(ru.avg_p),
            word_count(&ru.text),
            f(en.avg_p),
            word_count(&en.text),
            clean(&ru.text),
            clean(&en.text),
        )
        .unwrap();
    }
    eprintln!("{} pieces", pieces.len());
}

/// Окно кодировщика при определении языка (шаг 1-2 PR Б): доля `en` и время на кусок при окне по
/// длине куска (как в PR #77) и при фиксированных окнах. Куски как у `bench_ru_en_signals`.
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn bench_ru_en_window() {
    use super::ru_en::{detect_ctx, ru_en_signal, shrink_encoder};
    let dir = PathBuf::from(std::env::var("SHADE_WHISPER_MODELS_DIR").expect("SHADE_WHISPER_MODELS_DIR"));
    let out_path = std::env::var("SHADE_RUEN_BENCH_OUT").expect("SHADE_RUEN_BENCH_OUT");
    let pieces: Vec<Piece> = if let Ok(slices) = std::env::var("SHADE_RUEN_SLICES") {
        let audio = read_wav_file(&PathBuf::from(std::env::var("SHADE_RUEN_BENCH_WAV").expect("wav")));
        std::fs::read_to_string(slices)
            .unwrap()
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                let (s, d): (f64, f64) = (f[0].parse().unwrap(), f[1].parse().unwrap());
                let a = ((s * SR as f64) as usize).min(audio.len());
                let b = (((s + d) * SR as f64) as usize).min(audio.len());
                Piece { id: f[0].to_string(), label: format!("{}\t", f.get(2).unwrap_or(&"")), start_s: s, samples: audio[a..b].to_vec() }
            })
            .collect()
    } else {
        manifest_pieces(&std::env::var("SHADE_RUEN_BENCH_MANIFEST").expect("manifest"))
    };
    let name = std::env::var("SHADE_WHISPER_MODEL").unwrap_or_else(|_| "large-v3-turbo".into());
    let ctx = whisper_rs::WhisperContext::new_with_params(
        &PathBuf::from(dir).join(format!("ggml-{name}.bin")).to_string_lossy(),
        whisper_rs::WhisperContextParameters::default(),
    )
    .expect("model");
    let windows: Vec<usize> = vec![0, 512, 768, 1000, 1500];
    let mut out = std::fs::File::create(&out_path).expect("out");
    write!(out, "piece\tlabel\tset\tsec").unwrap();
    for w in &windows {
        write!(out, "\tsh_{w}\tms_{w}").unwrap();
    }
    writeln!(out).unwrap();
    // Состояние на каждое фиксированное окно одно на весь замер; окно по длине куска: свежее на кусок,
    // как в ядре (`plan`). Окно кратно 8: модель стенда открыта со своими параметрами, Metal требует
    let mut fixed: Vec<whisper_rs::WhisperState> = windows[1..]
        .iter()
        .map(|w| {
            let mut st = ctx.create_state().unwrap();
            if *w < 1500 {
                shrink_encoder(&mut st, *w);
            }
            st
        })
        .collect();
    for p in &pieces {
        write!(out, "{}\t{}\t{:.2}", p.id, p.label, p.samples.len() as f64 / SR as f64).unwrap();
        let mut own = ctx.create_state().unwrap();
        shrink_encoder(&mut own, detect_ctx(&[0..p.samples.len()]).div_ceil(8) * 8);
        for st in std::iter::once(&mut own).chain(fixed.iter_mut()) {
            let t = Instant::now();
            let s = ru_en_signal(st, &p.samples);
            let ms = t.elapsed().as_millis();
            let sh = s.map(|s| s.p_en / (s.p_ru + s.p_en).max(1e-9)).unwrap_or(f32::NAN);
            write!(out, "\t{sh:.4}\t{ms}").unwrap();
        }
        writeln!(out).unwrap();
    }
    eprintln!("{} pieces", pieces.len());
}



/// Дыры в живом тексте (шаг 3 PR Б): сколько речи находит живая нарезка (с пределами длины куска и
/// без них) и пакетная, всего и внутри промежутков из `SHADE_RUEN_SLICES` (start, seconds). Только VAD.
#[test]
#[ignore]
fn bench_vad_coverage() {
    let audio = read_wav_file(&PathBuf::from(std::env::var("SHADE_RUEN_BENCH_WAV").expect("wav")));
    let gaps: Vec<(f64, f64)> = std::fs::read_to_string(std::env::var("SHADE_RUEN_SLICES").expect("gaps"))
        .unwrap()
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            let s: f64 = f[0].parse().unwrap();
            (s, s + f[1].parse::<f64>().unwrap())
        })
        .collect();
    let run = |limits: Option<LiveLimits>, redemption: u32, window: usize| -> Vec<(f64, f64)> {
        let mut vad = ContinuousVadProcessor::new(SR as u32, redemption).unwrap();
        if let Some(l) = limits {
            vad = vad.with_live_limits(l);
        }
        let mut segs = Vec::new();
        for w in audio.chunks(window) {
            segs.extend(vad.process_audio(w).unwrap());
        }
        segs.extend(vad.flush().unwrap());
        segs.into_iter().filter(|s| s.samples.len() >= 800).map(|s| (s.start_timestamp_ms / 1000.0, s.samples.len() as f64 / SR as f64)).collect()
    };
    let inside = |segs: &[(f64, f64)]| -> f64 {
        segs.iter()
            .map(|&(s, d)| gaps.iter().map(|&(a, b)| (b.min(s + d) - a.max(s)).max(0.0)).sum::<f64>())
            .sum()
    };
    for (name, limits, red, win) in [
        ("live 500 ms + limits, 50 ms windows", Some(LiveLimits::DEFAULT), 500u32, 800usize),
        ("live 500 ms, no limits", None, 500, 800),
        ("batch 400 ms", None, 400, 160_000),
        ("batch 2000 ms (import)", None, 2000, 160_000),
    ] {
        let segs = run(limits, red, win);
        let total: f64 = segs.iter().map(|s| s.1).sum();
        eprintln!("{name}: {} pieces, {:.1} s audio in pieces, {:.1} s inside gaps", segs.len(), total, inside(&segs));
    }
}

/// Шаг 3 PR Б: что делает чистка перед сохранением с текстом кусков из `SHADE_RUEN_BENCH_TSV`
/// (колонки `rules`, `text`, отбор по `SHADE_RUEN_BENCH_RULES`). Печатает только счётчики.
#[test]
#[ignore]
fn bench_finalize_counts() {
    use crate::audio::transcript_quality::{finalize_text, MeetingLang};
    let path = std::env::var("SHADE_RUEN_BENCH_TSV").expect("tsv");
    let rule = std::env::var("SHADE_RUEN_BENCH_RULES").unwrap_or_else(|_| "before".into());
    let lang = std::env::var("SHADE_RUEN_BENCH_LANG").unwrap_or_else(|_| "ru-en".into());
    let body = std::fs::read_to_string(path).unwrap();
    let mut lines = body.lines();
    let head: Vec<&str> = lines.next().unwrap().split('\t').collect();
    let col = |n: &str| head.iter().position(|h| *h == n).unwrap();
    let (cr, ct) = (col("rules"), col("text"));
    let meeting = MeetingLang::from_pref(Some(&lang));
    let (mut empty, mut kept, mut dropped, mut suspicious) = (0, 0, 0, 0);
    for l in lines {
        let f: Vec<&str> = l.split('\t').collect();
        if f.get(cr) != Some(&rule.as_str()) {
            continue;
        }
        let text = f.get(ct).copied().unwrap_or("");
        if text.trim().is_empty() {
            empty += 1;
            continue;
        }
        let fin = finalize_text(text, &meeting, &[], None);
        if fin.dropped { dropped += 1 } else { kept += 1 }
        if fin.suspicious { suspicious += 1 }
    }
    eprintln!("finalize {lang}: empty {empty}, kept {kept}, dropped {dropped}, suspicious {suspicious}");
}

/// Шаг 3 PR Б: куски живой нарезки (начало, длина) в `SHADE_RUEN_BENCH_OUT`, без распознавания.
/// С `SHADE_RUEN_BENCH_RAW48` нарезка идёт по звуку 48 кГц, как в приложении.
#[test]
#[ignore]
fn bench_live_pieces() {
    let audio = std::env::var("SHADE_RUEN_BENCH_WAV").map(|w| read_wav_file(&PathBuf::from(w))).unwrap_or_default();
    let pieces = live_pieces(&audio);
    let mut out = std::fs::File::create(std::env::var("SHADE_RUEN_BENCH_OUT").expect("out")).unwrap();
    writeln!(out, "start\tseconds").unwrap();
    for p in &pieces {
        writeln!(out, "{:.2}\t{:.2}", p.start_s, p.samples.len() as f64 / SR as f64).unwrap();
    }
    let n = pieces.len() as f64;
    let short = |s: f64| pieces.iter().filter(|p| (p.samples.len() as f64 / SR as f64) < s).count() as f64 / n;
    eprintln!("live pieces {}, under 1 s {:.0}%, under 1.5 s {:.0}%", pieces.len(), 100.0 * short(1.0), 100.0 * short(1.5));
}

/// PR Б: язык куска по Whisper tiny (`SHADE_GUARD_MODELS_DIR`, `ggml-tiny.bin`) окном по длине
/// куска и полным окном. Куски: `SHADE_RUEN_SLICES` (start, seconds, метка) из `SHADE_RUEN_BENCH_WAV`
/// или манифест `SHADE_RUEN_BENCH_MANIFEST`. В `SHADE_RUEN_BENCH_OUT` только числа.
#[test]
#[ignore]
fn bench_tiny_lid() {
    use super::ru_en::{detect_ctx, ru_en_probs, shrink_encoder};
    use whisper_rs::{WhisperContext, WhisperContextParameters};
    let model = PathBuf::from(std::env::var("SHADE_GUARD_MODELS_DIR").expect("SHADE_GUARD_MODELS_DIR")).join("ggml-tiny.bin");
    let ctx = WhisperContext::new_with_params(&model.to_string_lossy(), WhisperContextParameters::default()).expect("tiny");
    let pieces: Vec<Piece> = if let Ok(slices) = std::env::var("SHADE_RUEN_SLICES") {
        let audio = read_wav_file(&PathBuf::from(std::env::var("SHADE_RUEN_BENCH_WAV").expect("wav")));
        std::fs::read_to_string(slices)
            .unwrap()
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                let (s, d): (f64, f64) = (f[0].parse().unwrap(), f[1].parse().unwrap());
                let a = ((s * SR as f64) as usize).min(audio.len());
                let b = (((s + d) * SR as f64) as usize).min(audio.len());
                Piece { id: format!("{s:.2}"), label: f.get(2).unwrap_or(&"").to_string(), start_s: s, samples: audio[a..b].to_vec() }
            })
            .collect()
    } else {
        manifest_pieces(&std::env::var("SHADE_RUEN_BENCH_MANIFEST").expect("slices or manifest"))
    };
    let mut full = ctx.create_state().unwrap();
    let mut short = ctx.create_state().unwrap();
    let mut cur = 0usize;
    let mut out = std::fs::File::create(std::env::var("SHADE_RUEN_BENCH_OUT").expect("out")).unwrap();
    writeln!(out, "piece\tlabel\tsec\tp_ru_short\tp_en_short\tp_ru_full\tp_en_full").unwrap();
    let f = |v: Option<(f32, f32)>, i: usize| v.map(|p| format!("{:.4}", if i == 0 { p.0 } else { p.1 })).unwrap_or_default();
    for p in &pieces {
        let want = (detect_ctx(&[0..p.samples.len()]).div_ceil(128) * 128).min(1500);
        if want != cur {
            cur = if shrink_encoder(&mut short, want) { want } else { 1500 };
        }
        let s = ru_en_probs(&mut short, &p.samples);
        let fl = ru_en_probs(&mut full, &p.samples);
        let id = p.id.rsplit('/').next().unwrap_or(&p.id);
        writeln!(out, "{id}\t{}\t{:.2}\t{}\t{}\t{}\t{}", p.label.split('\t').next().unwrap_or(""), p.samples.len() as f64 / SR as f64, f(s, 0), f(s, 1), f(fl, 0), f(fl, 1)).unwrap();
    }
    eprintln!("tiny lid: {} pieces", pieces.len());
}
