//! Замер сигналов созвона. Раз в секунду пишет по программам: держит ли микрофон, играет ли
//! звук, есть ли пометка звонка. Звук не читается и не пишется. Отдельно отмечает, пришло ли
//! изменение подписчику Core Audio: по чужим отчётам на macOS 26 такие события теряются.
//!
//! Запуск: `cargo run --release -- <файл.tsv> [секунды]`. Без секунд пишет до Ctrl+C.
//! Сводка: `cargo run --release -- --summary <файл.tsv>`.

#[path = "../../../src/call_detect/signals.rs"]
#[allow(dead_code)]
mod signals;

use cidre::{core_audio as ca, os};
use signals::{AppSignal, CallMark, SignalReader};
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::sync::mpsc::{channel, Sender};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--summary") if args.len() == 2 => summary(&args[1]),
        Some(path) if !path.starts_with("--") => {
            record(path, args.get(1).and_then(|s| s.parse().ok()))
        }
        _ => {
            eprintln!("call-probe <файл.tsv> [секунды] | call-probe --summary <файл.tsv>");
            std::process::exit(2);
        }
    }
}

type Event = (Instant, &'static str);

extern "C-unwind" fn on_change(
    _obj: ca::Obj,
    count: u32,
    addresses: *const ca::PropAddr,
    tx: *mut Sender<Event>,
) -> os::Status {
    let addresses = unsafe { std::slice::from_raw_parts(addresses, count as usize) };
    for a in addresses {
        let what = if a.selector == ca::PropSelector::PROCESS_IS_RUNNING_INPUT {
            "input"
        } else if a.selector == ca::PropSelector::PROCESS_IS_RUNNING_OUTPUT {
            "output"
        } else {
            "list"
        };
        let _ = unsafe { &*tx }.send((Instant::now(), what));
    }
    os::Status::NO_ERR
}

fn record(path: &str, limit: Option<u64>) {
    let mut file = File::create(path).expect("файл замера");
    let (tx, rx) = channel::<Event>();
    // Живёт до конца программы: на него смотрят подписки
    let tx: *mut Sender<Event> = Box::into_raw(Box::new(tx));
    let list = ca::PropSelector::HW_PROCESS_OBJ_LIST.global_addr();
    if let Err(e) = ca::System::OBJ.add_prop_listener(&list, on_change, tx) {
        eprintln!("подписка на список процессов: {e:?}");
    }
    let mut subscribed: HashSet<u32> = HashSet::new();
    let mut reader = SignalReader::new();
    let start = Instant::now();
    let mut read_time = Duration::ZERO;
    let mut ticks: u32 = 0;
    writeln!(file, "sec\tkind\tapp\tmic\toutput\tmark").unwrap();
    println!("macOS {}, пишу в {path}", signals::macos_major());

    loop {
        let sec = start.elapsed().as_secs_f64();
        if limit.is_some_and(|l| sec >= l as f64) {
            break;
        }
        for process in ca::System::processes().unwrap_or_default() {
            if subscribed.insert(process.0 .0) {
                for sel in
                    [ca::PropSelector::PROCESS_IS_RUNNING_INPUT, ca::PropSelector::PROCESS_IS_RUNNING_OUTPUT]
                {
                    let _ = process.add_prop_listener(&sel.global_addr(), on_change, tx);
                }
            }
        }
        let before = Instant::now();
        let read = reader.read();
        read_time += before.elapsed();
        ticks += 1;
        while let Ok((at, what)) = rx.try_recv() {
            writeln!(file, "{:.1}\tevent\t{what}\t\t\t", at.duration_since(start).as_secs_f64()).unwrap();
        }
        match read {
            Ok(apps) if apps.is_empty() => writeln!(file, "{sec:.1}\ttick\t-\t\t\t").unwrap(),
            Ok(apps) => {
                for a in apps {
                    writeln!(file, "{sec:.1}\ttick\t{}", row(&a)).unwrap();
                }
            }
            Err(e) => writeln!(file, "{sec:.1}\terror\t{e:?}\t\t\t").unwrap(),
        }
        file.flush().unwrap();
        std::thread::sleep(Duration::from_secs(1));
    }
    println!("чтение: {:.2} мс в среднем, {ticks} раз", read_time.as_secs_f64() * 1000.0 / ticks.max(1) as f64);
}

fn row(a: &AppSignal) -> String {
    let mark = match a.mark {
        Some(CallMark::WebRtc) => "webrtc",
        Some(CallMark::Teams) => "teams",
        Some(CallMark::Webex) => "webex",
        None => "",
    };
    format!("{}\t{}\t{}\t{mark}", a.bundle_id, a.mic as u8, a.output as u8)
}

/// Отрезки, в которых сигналы программы не менялись.
fn summary(path: &str) {
    let file = BufReader::new(File::open(path).expect("файл замера"));
    let mut open: BTreeMap<String, (f64, f64, String)> = BTreeMap::new();
    let mut done: Vec<(f64, f64, String, String)> = Vec::new();
    let mut events: BTreeMap<String, u32> = BTreeMap::new();
    for line in file.lines().skip(1).map_while(Result::ok) {
        let f: Vec<&str> = line.split('\t').collect();
        let [sec, kind, app, mic, output, mark] = f[..] else { continue };
        let sec: f64 = sec.parse().unwrap_or(0.0);
        if kind == "event" {
            *events.entry(app.to_string()).or_default() += 1;
            continue;
        }
        // Программа пропала из замера больше чем на полторы секунды: отрезок закончился
        let gone: Vec<String> =
            open.iter().filter(|(_, v)| sec - v.1 > 1.6).map(|(k, _)| k.clone()).collect();
        for k in gone {
            let (from, to, state) = open.remove(&k).unwrap();
            done.push((from, to, k, state));
        }
        if app == "-" {
            continue;
        }
        let state = format!("микрофон {mic}, звук {output}, пометка {}", if mark.is_empty() { "-" } else { mark });
        match open.get_mut(app) {
            Some(v) if v.2 == state => v.1 = sec,
            Some(v) => {
                done.push((v.0, sec, app.to_string(), v.2.clone()));
                *v = (sec, sec, state);
            }
            None => {
                open.insert(app.to_string(), (sec, sec, state));
            }
        }
    }
    done.extend(open.into_iter().map(|(k, v)| (v.0, v.1, k, v.2)));
    done.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (from, to, app, state) in done {
        println!("{from:7.1} {to:7.1} {:6.1} с  {app:40} {state}", to - from);
    }
    println!("события подписчикам: {events:?}");
}
