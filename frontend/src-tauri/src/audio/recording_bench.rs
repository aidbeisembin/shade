//! Прогон записи целиком (Shade, вручную): аудиофайл вместо микрофона, дальше всё настоящее,
//! от команды старта до сохранённой папки встречи. Задача «скорость и память», 23.12.2026.
//!
//! Меряет процесс ядра: память (`phys_footprint`, то же число, что «Память» в «Мониторинге
//! системы»; RSS не годится: сжатую память он не видит), процессор, время старта и остановки
//! по стадиям, долю ошибок в словах (WER) по эталонному тексту. Страница окна сюда не входит.
//!
//! Запуск: `scripts/bench-recording.sh` (готовит звук, модели и отдельный домашний каталог,
//! чтобы ничего не писать в `~/Movies/Shade`). Наружу только цифры, звук синтезированный.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{Listener, Manager};

use super::file_mic;
use super::recording_commands as commands;

// ---------------------------------------------------------------------------
// Счётчики процесса

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct RusageV4 {
    uuid: [u8; 16],
    user_time: u64,
    system_time: u64,
    pkg_idle_wkups: u64,
    interrupt_wkups: u64,
    pageins: u64,
    wired_size: u64,
    resident_size: u64,
    phys_footprint: u64,
    proc_start_abstime: u64,
    proc_exit_abstime: u64,
    child_user_time: u64,
    child_system_time: u64,
    child_pkg_idle_wkups: u64,
    child_interrupt_wkups: u64,
    child_pageins: u64,
    child_elapsed_abstime: u64,
    diskio_bytesread: u64,
    diskio_byteswritten: u64,
    qos: [u64; 7],
    billed_system_time: u64,
    serviced_system_time: u64,
    logical_writes: u64,
    lifetime_max_phys_footprint: u64,
    instructions: u64,
    cycles: u64,
    billed_energy: u64,
    serviced_energy: u64,
    interval_max_phys_footprint: u64,
    runnable_time: u64,
}

#[repr(C)]
struct Timebase {
    numer: u32,
    denom: u32,
}

extern "C" {
    fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut RusageV4) -> i32;
    fn mach_timebase_info(info: *mut Timebase) -> i32;
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Usage {
    /// Память, МБ.
    pub mb: f64,
    /// Самое большое значение памяти за жизнь процесса, МБ.
    pub peak_mb: f64,
    /// Процессорное время процесса, с.
    pub cpu: f64,
    /// Процессорное время завершившихся дочерних процессов (ffmpeg), с.
    pub child_cpu: f64,
    /// Записано процессом на диск, МБ.
    pub written_mb: f64,
}

pub(crate) fn usage() -> Usage {
    let mut r = RusageV4::default();
    let mut tb = Timebase { numer: 0, denom: 0 };
    // SAFETY: структура совпадает с rusage_info_v4 (sys/resource.h), буфер наш
    unsafe {
        assert_eq!(proc_pid_rusage(std::process::id() as i32, 4, &mut r), 0);
        mach_timebase_info(&mut tb);
    }
    let secs = |t: u64| t as f64 * tb.numer as f64 / tb.denom as f64 / 1e9;
    let mb = |b: u64| b as f64 / 1_048_576.0;
    Usage {
        mb: mb(r.phys_footprint),
        peak_mb: mb(r.lifetime_max_phys_footprint),
        cpu: secs(r.user_time + r.system_time),
        child_cpu: secs(r.child_user_time + r.child_system_time),
        written_mb: mb(r.logical_writes),
    }
}

// ---------------------------------------------------------------------------
// Журнал: стадии старта и стопа, предупреждения с числом повторов

static LOG: Mutex<(Vec<String>, BTreeMap<String, u32>)> = Mutex::new((Vec::new(), BTreeMap::new()));

struct BenchLog;
impl log::Log for BenchLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Info
    }
    fn log(&self, r: &log::Record) {
        let text = r.args().to_string();
        let mut l = LOG.lock().unwrap_or_else(|e| e.into_inner());
        if text.starts_with("[START]") || text.starts_with("[STOP]") || text.contains("Successfully merged") {
            l.0.push(text);
        } else if r.level() <= log::Level::Warn {
            // Числа заменены, чтобы одинаковые предупреждения сложились
            let key: String = text.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).take(160).collect();
            *l.1.entry(key).or_default() += 1;
        }
    }
    fn flush(&self) {}
}

fn bench_log() {
    static L: BenchLog = BenchLog;
    if log::set_logger(&L).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
}

// ---------------------------------------------------------------------------
// Приложение без окна

pub(crate) type App = tauri::App<tauri::test::MockRuntime>;

fn env(name: &str, default: &str) -> String {
    std::env::var(name).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| default.to_string())
}

/// Папка прогона. `None`: прогон не настроен. Домашний каталог обязан быть внутри неё, иначе
/// запись легла бы в настоящую `~/Movies/Shade`.
pub(crate) fn bench_dir() -> Option<PathBuf> {
    let dir = std::fs::canonicalize(std::env::var("SHADE_BENCH_DIR").ok()?).expect("SHADE_BENCH_DIR");
    let home = std::fs::canonicalize(std::env::var("HOME").expect("HOME")).expect("HOME");
    assert!(home.starts_with(&dir), "HOME must be inside SHADE_BENCH_DIR (scripts/bench-recording.sh)");
    Some(dir)
}

/// Приложение с базой в `data`, без окна и трея.
pub(crate) async fn app_at(data: Option<&std::path::Path>) -> App {
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = "com.aidbeisembin.shade.bench".into();
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_store::Builder::default().build())
        .build(context)
        .expect("app");
    let data = data.map_or_else(|| app.path().app_data_dir().expect("data dir"), |d| d.to_path_buf());
    std::fs::create_dir_all(&data).expect("data dir");
    let db = data.join("meeting_minutes.sqlite");
    let db_manager = crate::database::manager::DatabaseManager::new(db.to_str().unwrap(), "").await.expect("db");
    app.manage(crate::state::AppState { db_manager });
    app
}

/// Приложение прогона: база, модели и настройки в домашнем каталоге прогона.
async fn app(provider: &str, model: &str, lang: &str) -> App {
    let app = app_at(None).await;
    let state = app.state::<crate::state::AppState>();
    crate::database::repositories::setting::SettingsRepository::save_transcript_config(state.db_manager.pool(), provider, model)
        .await
        .expect("transcript config");
    crate::whisper_engine::commands::set_models_directory(app.handle());
    crate::parakeet_engine::commands::set_models_directory(app.handle());
    crate::set_language_for_bench(lang);
    app
}

// ---------------------------------------------------------------------------
// WER

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// Доля ошибок в словах, %: замены, вставки и пропуски к числу слов эталона.
pub(crate) fn wer(reference: &str, hypothesis: &str) -> f64 {
    let (r, h) = (words(reference), words(hypothesis));
    let mut row: Vec<u32> = (0..=h.len() as u32).collect();
    for (i, rw) in r.iter().enumerate() {
        let mut diag = row[0];
        row[0] = i as u32 + 1;
        for (j, hw) in h.iter().enumerate() {
            let up = row[j + 1];
            row[j + 1] = (diag + u32::from(rw != hw)).min(up + 1).min(row[j] + 1);
            diag = up;
        }
    }
    row[h.len()] as f64 / r.len().max(1) as f64 * 100.0
}

#[test]
fn wer_counts_substitutions_insertions_and_gaps() {
    assert_eq!(wer("раз два три четыре", "Раз, два три четыре."), 0.0);
    assert_eq!(wer("раз два три четыре", "раз два пять четыре"), 25.0);
    assert_eq!(wer("раз два три четыре", "раз два четыре"), 25.0);
    assert_eq!(wer("ёлка", "елка"), 0.0);
}

// ---------------------------------------------------------------------------
// Прогон

#[derive(Default)]
struct Heard {
    lines: Vec<(f64, f64, String)>,
    /// Через сколько секунд после конца фразы пришёл её текст.
    lag: Vec<f64>,
}

fn percentile(values: &mut Vec<f64>, p: f64) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    values.get(((values.len() as f64 - 1.0) * p).round().max(0.0) as usize).copied().unwrap_or(0.0)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "scripts/bench-recording.sh"]
async fn bench_recording_session() {
    let Some(dir) = bench_dir() else {
        eprintln!("SHADE_BENCH_DIR is not set: bench skipped");
        return;
    };
    bench_log();
    let minutes: u64 = env("SHADE_BENCH_MINUTES", "60").parse().expect("minutes");
    let speed: f64 = env("SHADE_BENCH_SPEED", "1").parse().expect("speed");
    let settle: u64 = env("SHADE_BENCH_SETTLE", "60").parse().expect("settle");
    let (provider, model) = (env("SHADE_BENCH_PROVIDER", "localWhisper"), env("SHADE_BENCH_MODEL", "large-v3-turbo"));
    let lang = env("SHADE_BENCH_LANG", "ru-en");
    let out = dir.join("out").join(env("SHADE_BENCH_TAG", "run"));
    std::fs::create_dir_all(&out).expect("out");
    let audio = dir.join("audio").join(env("SHADE_BENCH_AUDIO", "speech-60"));

    let app = app(&provider, &model, &lang).await;
    let handle = app.handle().clone();
    let mut table = String::from("point\tmb\tpeak_mb\tcpu_pct\tffmpeg_pct\twritten_mb\n");
    let mut last = (Instant::now(), usage());
    let mut point = |name: &str, last: &mut (Instant, Usage)| -> Usage {
        let (now, u) = (Instant::now(), usage());
        let secs = (now - last.0).as_secs_f64().max(1e-6);
        let line = format!(
            "{name}\t{:.1}\t{:.1}\t{:.1}\t{:.1}\t{:.1}\n",
            u.mb,
            u.peak_mb,
            (u.cpu - last.1.cpu) / secs * 100.0,
            (u.child_cpu - last.1.child_cpu) / secs * 100.0,
            u.written_mb - last.1.written_mb
        );
        print!("{line}");
        table.push_str(&line);
        // Прерванный прогон тоже оставляет цифры
        let _ = std::fs::write(out.join("timeline.tsv"), &table);
        *last = (now, u);
        u
    };

    tokio::time::sleep(Duration::from_secs(settle.min(20))).await;
    let idle = point("idle", &mut last);

    let stats = Arc::new(file_mic::Stats::default());
    file_mic::set(Some(file_mic::Source { wav: audio.with_extension("wav"), speed, stats: stats.clone() }));

    let heard = Arc::new(Mutex::new(Heard::default()));
    let (heard_in, stats_in) = (heard.clone(), stats.clone());
    app.listen("transcript-update", move |e| {
        let u: commands::TranscriptUpdate = serde_json::from_str(e.payload()).expect("update");
        let mut h = heard_in.lock().unwrap();
        h.lag.push(stats_in.seconds() - u.audio_end_time);
        h.lines.push((u.audio_start_time, u.audio_end_time, u.text));
    });
    let folder = Arc::new(Mutex::new(None::<String>));
    let folder_in = folder.clone();
    app.listen("recording-stopped", move |e| {
        let v: serde_json::Value = serde_json::from_str(e.payload()).unwrap();
        *folder_in.lock().unwrap() = v["folder_path"].as_str().map(str::to_string);
    });

    let pressed = Instant::now();
    commands::start_recording_with_meeting_name(handle.clone(), Some("Замер".into())).await.expect("start");
    let start_ms = pressed.elapsed().as_millis();
    let first_frame_ms = stats.first_frame.lock().unwrap().map(|t| (t - pressed).as_millis());
    point("started", &mut last);

    let mut marks: BTreeMap<u64, Usage> = BTreeMap::new();
    for minute in 1..=minutes {
        while stats.seconds() < minute as f64 * 60.0 {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        marks.insert(minute, point(&format!("min{minute}"), &mut last));
    }

    let stopping = Instant::now();
    commands::stop_recording(handle.clone(), commands::RecordingArgs { save_path: String::new() }).await.expect("stop");
    let stop_ms = stopping.elapsed().as_millis();
    let fed = stats.seconds();
    file_mic::set(None);
    let stopped = point("stopped", &mut last);
    tokio::time::sleep(Duration::from_secs(settle)).await;
    let after = point(&format!("stopped+{settle}s"), &mut last);

    // Что осталось на диске
    let folder = PathBuf::from(folder.lock().unwrap().clone().expect("folder"));
    let ffmpeg = super::ffmpeg::find_ffmpeg_path().expect("ffmpeg");
    let saved = super::checkpoint_merge::decode_exact(&ffmpeg, &folder.join("audio.mp4"), 48_000).map(|s| s.len() as f64 / 48_000.0);
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("transcripts.json")).expect("transcripts.json")).unwrap();
    let on_disk = json["segments"].as_array().map_or(0, Vec::len);

    let mut heard = std::mem::take(&mut *heard.lock().unwrap());
    heard.lines.sort_by(|a, b| a.0.total_cmp(&b.0));
    let hyp: String = heard.lines.iter().map(|(a, b, t)| format!("{a:.2}\t{b:.2}\t{t}\n")).collect();
    std::fs::write(out.join("hyp.tsv"), &hyp).unwrap();
    let text = heard.lines.iter().map(|l| l.2.as_str()).collect::<Vec<_>>().join(" ");
    let reference: String = std::fs::read_to_string(audio.with_extension("tsv"))
        .expect("reference")
        .lines()
        .filter_map(|l| {
            let mut c = l.split('\t');
            let (_, end, _, text) = (c.next()?, c.next()?.parse::<f64>().ok()?, c.next()?, c.next()?);
            (end <= minutes as f64 * 60.0).then(|| format!("{text} "))
        })
        .collect();

    let callbacks = stats.callbacks.load(Ordering::Relaxed).max(1);
    let mut summary = format!(
        "{provider} {model} {lang}, {minutes} min, speed {speed}\n\
         start: {start_ms} ms (first frame {first_frame_ms:?} ms), without output wake and microphone check\n\
         stop: {stop_ms} ms\n\
         memory: idle {:.1}, stopped {:.1}, +{settle} s {:.1} MB, peak {:.1} MB\n\
         audio: fed {fed:.2} s, saved {saved:?} s\n\
         segments: heard {}, in transcripts.json {on_disk}\n\
         text lag: median {:.2} s, p95 {:.2} s\n\
         mic callback: mean {:.0} us, max {} us (budget 10667 us)\n\
         WER: {:.2} % ({} reference words)\n",
        idle.mb,
        stopped.mb,
        after.mb,
        after.peak_mb,
        heard.lines.len(),
        percentile(&mut heard.lag.clone(), 0.5),
        percentile(&mut heard.lag, 0.95),
        stats.total_callback_us.load(Ordering::Relaxed) as f64 / callbacks as f64,
        stats.max_callback_us.load(Ordering::Relaxed),
        wer(&reference, &text),
        words(&reference).len(),
    );
    if let (Some(a), Some(b)) = (marks.get(&10), marks.get(&minutes)) {
        summary += &format!("growth: min 10 -> min {minutes}: {:+.1} MB\n", b.mb - a.mb);
    }
    let log = LOG.lock().unwrap();
    summary += &log.0.join("\n");
    summary += "\n";
    for (text, n) in &log.1 {
        summary += &format!("warn x{n}: {text}\n");
    }
    println!("{summary}");
    std::fs::write(out.join("summary.txt"), &summary).unwrap();
}

// ---------------------------------------------------------------------------
// От начала речи до текста (30.12.2026)

/// Текст, пришедший интерфейсу: когда (секунда звука), начало и конец куска, сам текст.
type Shown = Arc<Mutex<Vec<(f64, f64, f64, String)>>>;

/// Сколько ждать первые слова: холодный старт (модель читается с диска впервые в процессе) и
/// тёплый (вторая запись подряд). Звук идёт в настоящем темпе, путь настоящий: старт записи,
/// смешивание, детектор речи, очередь, модель, событие интерфейсу. Запуск:
/// `scripts/bench-recording.sh <бинарник> <метка> first-text`, звук: `tests/fixtures/asr-bench/latency.py`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "scripts/bench-recording.sh"]
async fn bench_first_text() {
    let Some(dir) = bench_dir() else {
        eprintln!("SHADE_BENCH_DIR is not set: bench skipped");
        return;
    };
    bench_log();
    let (provider, model) = (env("SHADE_BENCH_PROVIDER", "gigaam"), env("SHADE_BENCH_MODEL", "gigaam-v3-e2e-rnnt"));
    let app = app(&provider, &model, &env("SHADE_BENCH_LANG", "ru")).await;
    let handle = app.handle().clone();
    let stats_now: Arc<Mutex<Arc<file_mic::Stats>>> = Arc::default();
    let shown: Shown = Arc::default();
    let (stats_in, shown_in) = (stats_now.clone(), shown.clone());
    app.listen("transcript-update", move |e| {
        let u: commands::TranscriptUpdate = serde_json::from_str(e.payload()).expect("update");
        let at = stats_in.lock().unwrap().seconds();
        shown_in.lock().unwrap().push((at, u.audio_start_time, u.audio_end_time, u.text));
    });
    // Черновик: когда слово впервые показано и сколько раз менялся экран
    let draft: Arc<Mutex<(Vec<(f64, f64, f64)>, usize)>> = Arc::default();
    let (stats_draft, draft_in) = (stats_now.clone(), draft.clone());
    app.listen("transcript-draft", move |e| {
        let u: serde_json::Value = serde_json::from_str(e.payload()).expect("draft");
        let at = stats_draft.lock().unwrap().seconds();
        let mut d = draft_in.lock().unwrap();
        d.1 += 1;
        if std::env::var_os("SHADE_BENCH_DRAFT_LOG").is_some() {
            let text: Vec<&str> = u["words"].as_array().expect("words").iter().filter_map(|w| w["text"].as_str()).collect();
            println!("draft {at:.2} | {}", text.join(" "));
        }
        for w in u["words"].as_array().expect("words") {
            d.0.push((at, w["start"].as_f64().unwrap(), w["end"].as_f64().unwrap()));
        }
    });

    let mut table = String::from(
        "| звук | старт | черновик после начала речи, с | черновик каждой фразы: медиана / худшее, с | обновлений черновика | «Записать» до первого кадра, мс | первый текст после начала речи, с | первый текст каждой фразы: медиана / худшее, с | самое старое слово куска ждёт: медиана / худшее, с | текст после конца куска: медиана, с | кусков | WER, % | процессор, % | память, МБ |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n",
    );
    for name in env("SHADE_BENCH_AUDIO", "lat-pauses,lat-solid").split(',') {
        let audio = dir.join("audio").join(name);
        let rows = std::fs::read_to_string(audio.with_extension("tsv")).expect("reference");
        let phrases: Vec<(f64, f64, String)> = rows
            .lines()
            .map(|l| {
                let c: Vec<&str> = l.split('\t').collect();
                (c[0].parse().unwrap(), c[1].parse().unwrap(), c[3].to_string())
            })
            .collect();
        let end = phrases.last().expect("phrases").1 + 1.5;
        for start in ["холодный", "тёплый"] {
            let stats = Arc::new(file_mic::Stats::default());
            *stats_now.lock().unwrap() = stats.clone();
            shown.lock().unwrap().clear();
            *draft.lock().unwrap() = Default::default();
            file_mic::set(Some(file_mic::Source { wav: audio.with_extension("wav"), speed: 1.0, stats: stats.clone() }));
            let (pressed, before) = (Instant::now(), usage());
            commands::start_recording_with_meeting_name(handle.clone(), Some("Замер".into())).await.expect("start");
            while stats.seconds() < end {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let (secs, after) = (pressed.elapsed().as_secs_f64(), usage());
            commands::stop_recording(handle.clone(), commands::RecordingArgs { save_path: String::new() }).await.expect("stop");
            file_mic::set(None);
            let first_frame = stats.first_frame.lock().unwrap().map_or(0, |t| (t - pressed).as_millis());
            let lines = shown.lock().unwrap().clone();
            let first = lines.iter().map(|l| l.0).fold(f64::INFINITY, f64::min) - phrases[0].0;
            // Первый текст, который относится к фразе, а не к хвосту предыдущей
            let mut each: Vec<f64> = phrases
                .iter()
                .filter_map(|p| lines.iter().filter(|l| l.2 > p.0 + 0.5 && l.1 < p.1).map(|l| l.0 - p.0).min_by(|a, b| a.total_cmp(b)))
                .collect();
            let mut oldest: Vec<f64> = lines.iter().map(|l| l.0 - l.1).collect();
            let mut lag: Vec<f64> = lines.iter().map(|l| l.0 - l.2).collect();
            let (drafted, updates) = draft.lock().unwrap().clone();
            let mut early: Vec<f64> = phrases
                .iter()
                .filter_map(|p| drafted.iter().filter(|w| w.2 > p.0 && w.1 < p.1).map(|w| w.0 - p.0).min_by(|a, b| a.total_cmp(b)))
                .collect();
            let early_first = early.first().copied().unwrap_or(f64::NAN);
            let early_missed = phrases.len() - early.len();
            if early_missed > 0 {
                println!("{name}, {start}: фраз без черновика {early_missed} из {}", phrases.len());
            }
            let reference = phrases.iter().map(|p| p.2.as_str()).collect::<Vec<_>>().join(" ");
            let text = lines.iter().map(|l| l.3.as_str()).collect::<Vec<_>>().join(" ");
            let row = format!(
                "| {name} | {start} | {early_first:.2} | {:.1} / {:.1} | {updates} | {first_frame} | {first:.2} | {:.1} / {:.1} | {:.1} / {:.1} | {:.2} | {} | {:.1} | {:.0} | {:.0} |\n",
                percentile(&mut early, 0.5),
                percentile(&mut early, 1.0),
                percentile(&mut each, 0.5),
                percentile(&mut each, 1.0),
                percentile(&mut oldest, 0.5),
                percentile(&mut oldest, 1.0),
                percentile(&mut lag, 0.5),
                lines.len(),
                wer(&reference, &text),
                (after.cpu - before.cpu) / secs * 100.0,
                after.mb,
            );
            print!("{row}");
            table.push_str(&row);
        }
    }
    let out = dir.join("out").join(env("SHADE_BENCH_TAG", "first-text"));
    std::fs::create_dir_all(&out).expect("out");
    std::fs::write(out.join("first-text.md"), &table).expect("table");
}
