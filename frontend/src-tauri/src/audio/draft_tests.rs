// Таблица случаев черновика: docs/isolation.md, раздел 26.

use super::*;
use tinyasr::{Event, Word};

fn w(text: &str, start: f32) -> Word {
    Word { text: text.into(), start, end: start + 0.4, join: false }
}

fn tail(words: Vec<Word>) -> Event {
    Event::Partial { open: vec![], tail: words }
}

fn shown(view: &View) -> String {
    view.words().iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ")
}

#[test]
fn language_of_the_draft() {
    assert_eq!(draft_language(false, Some("ru")), Some("ru"));
    assert_eq!(draft_language(false, Some("en")), Some("en"));
    assert_eq!(draft_language(false, Some("ru-en")), Some("ru"));
    for other in [Some("kk"), Some("de"), Some("auto"), None] {
        assert_eq!(draft_language(false, other), None, "{other:?}");
        assert_eq!(draft_language(true, other), Some("ru"), "GigaAM пишет только по-русски");
    }
}

/// Кусок получил точный текст: его слова уходят, следующие остаются, порядок прежний.
#[test]
fn exact_text_replaces_its_own_words_only() {
    let mut v = View { now: 9.0, open_from: Some(1.0), ..Default::default() };
    v.apply(Event::Commit(vec![w("раз", 1.0), w("два", 2.0)]));
    v.apply(tail(vec![w("три", 7.2), w("четыре", 8.0)]));
    assert_eq!(shown(&v), "раз два три четыре");
    assert!(v.words().iter().all(|w| w.piece == 1.0));
    // Живая нарезка разрезала речь без паузы: кусок 1-7 с ушёл, речь продолжается
    v.queued.push_back((1.0, 7.0));
    v.open_from = Some(7.0);
    assert_eq!(shown(&v), "раз два три четыре", "пока точного текста нет, черновик на месте");
    assert_eq!(v.words().iter().map(|w| w.piece).collect::<Vec<_>>(), [1.0, 1.0, 7.0, 7.0], "строки те же, что у точного текста");
    v.done(1.0);
    assert_eq!(shown(&v), "три четыре");
    // Второй кусок закрыт паузой и закончен
    v.queued.push_back((7.0, 8.6));
    v.open_from = None;
    v.done(7.0);
    assert_eq!(shown(&v), "");
}

/// Основная модель отстала на кусок: оба куска черновика видны и уходят по очереди.
#[test]
fn queued_pieces_leave_one_by_one() {
    let mut v = View { now: 12.0, queued: [(0.0, 5.0), (6.0, 11.0)].into(), ..Default::default() };
    v.apply(Event::Commit(vec![w("первый", 1.0), w("второй", 7.0)]));
    assert_eq!(shown(&v), "первый второй");
    v.done(0.0);
    assert_eq!(shown(&v), "второй");
    v.done(6.0);
    assert_eq!(shown(&v), "");
}

/// Шум, музыка: детектор речи молчит, и слово TinyASR не показывается. Подтвердил речь позже: слово есть.
#[test]
fn words_outside_speech_are_not_shown() {
    let mut v = View { now: 5.0, ..Default::default() };
    v.apply(tail(vec![w("показалось", 4.5)]));
    assert_eq!(shown(&v), "");
    v.open_from = Some(4.4);
    assert_eq!(shown(&v), "показалось");
    v.open_from = None;
    assert_eq!(shown(&v), "", "речь не подтвердилась, кусок не ушёл");
}

/// Модель на полсекунды услышала ругательство вместо «наше ухо»: на экране его нет, соседи на месте.
#[test]
fn obscene_guess_is_held_back() {
    let mut v = View { now: 5.0, open_from: Some(0.0), ..Default::default() };
    v.apply(tail(vec![w("тому,", 1.0), w("как", 2.0), w("Нахуй,", 3.0), w("слышит", 4.0)]));
    assert_eq!(shown(&v), "тому, как слышит");
    for fine in ["подстрахуй", "психует", "требовать", "хлебать", "EBITDA", "ебитда", "небо", "учебный", "употреблять", "дебет", "хутор", "ухо", "за", "у"] {
        assert!(!is_obscene(fine), "{fine}");
    }
}

#[test]
fn memory_does_not_grow_with_the_meeting() {
    let mut v = View::default();
    for i in 0..30_000 {
        let at = i as f64 * 0.5; // больше четырёх часов
        v.now = at + 0.5;
        v.open_from = Some(at - 2.0);
        v.apply(Event::Commit(vec![w("слово", at as f32)]));
        v.forget();
        assert!(v.committed.len() < 12, "{} слов на {at} с", v.committed.len());
    }
}

const BEHIND_FOR: Duration = Duration::from_millis(40);

type Seen = Arc<Mutex<Vec<DraftUpdate>>>;

/// Поток с подставной моделью: `reply` отвечает на каждую порцию звука.
fn run(
    load: impl FnOnce() -> Result<(), String> + Send + 'static,
    mut reply: impl FnMut(usize) -> Vec<Event> + Send + 'static,
    hot: bool,
) -> (Draft, Seen) {
    let seen: Seen = Default::default();
    let out = seen.clone();
    let draft = spawn(load, move |_, body| {
        let mut n = 0;
        body(&mut |_: Feed| {
            n += 1;
            reply(n)
        });
        Ok(())
    }, "ru", true, Limits { behind_for: BEHIND_FOR, heat_every: Duration::ZERO, hot: move || hot }, move |u| out.lock().unwrap().push(u));
    (draft, seen)
}

fn wait(what: &str, mut ready: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(5);
    while !ready() {
        assert!(Instant::now() < until, "не дождались: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn is_off(d: &Draft) -> bool {
    d.shared.off.load(Ordering::Relaxed)
}

/// Остановка посреди фразы: хвост виден, пока основная модель его не закончит, потом черновик пуст.
#[test]
fn stop_keeps_the_tail_until_the_exact_text() {
    let (d, seen) = run(|| Ok(()), |_| vec![tail(vec![w("хвост", 0.1)])], false);
    d.audio(vec![0.0; 16_000], Some(0.0));
    wait("слово", || !seen.lock().unwrap().is_empty());
    d.sent(0.0, 1.0);
    d.audio(vec![0.0; 160], None);
    d.done(0.0);
    wait("черновик убран", || seen.lock().unwrap().last().unwrap().words.is_empty());
    assert_eq!(seen.lock().unwrap().iter().filter(|u| !u.words.is_empty()).count(), 1, "черновик не мигает");
    assert!(!is_off(&d));
    drop(d);
}

#[test]
fn model_that_did_not_load_leaves_the_recording_alone() {
    let (d, seen) = run(|| Err("файлы повреждены".into()), |_| vec![], false);
    wait("выключен", || is_off(&d));
    wait("экран очищен", || seen.lock().unwrap().len() == 1);
    // Конвейер и работник зовут ручку как раньше: ничего не падает и не копится
    for i in 0..1000 {
        d.audio(vec![0.0; 9600], Some(0.0));
        d.sent(i as f64, i as f64 + 1.0);
        d.done(i as f64);
    }
    assert_eq!(d.shared.waiting.load(Ordering::Relaxed), 0);
}

#[test]
fn crash_of_the_model_clears_the_draft_only() {
    let (d, seen) = run(|| Ok(()), |n| if n == 1 { vec![tail(vec![w("слово", 0.1)])] } else { panic!("сбой модели, так задумано") }, false);
    d.audio(vec![0.0; 9600], Some(0.0));
    d.audio(vec![0.0; 9600], Some(0.0));
    wait("выключен", || is_off(&d));
    wait("экран очищен", || seen.lock().unwrap().last().is_some_and(|u| u.words.is_empty()));
    d.audio(vec![0.0; 9600], Some(0.0));
    d.done(0.0);
}

#[test]
fn slow_mac_turns_the_draft_off() {
    // Каждая порция в 200 мс распознаётся 30 мс, а приходит вся минута сразу
    let (d, seen) = run(|| Ok(()), |_| { std::thread::sleep(Duration::from_millis(30)); vec![] }, false);
    for _ in 0..100 {
        d.audio(vec![0.0; 3200], Some(0.0));
    }
    wait("выключен", || is_off(&d));
    wait("экран очищен", || seen.lock().unwrap().last().is_some_and(|u| u.words.is_empty()));
}

#[test]
fn main_model_falling_behind_turns_the_draft_off() {
    let (d, _) = run(|| Ok(()), |_| vec![], false);
    for i in 0..4 {
        d.sent(i as f64, i as f64 + 1.0);
    }
    d.audio(vec![0.0; 160], None);
    std::thread::sleep(BEHIND_FOR * 2);
    d.audio(vec![0.0; 160], None);
    wait("выключен", || is_off(&d));
}

#[test]
fn hot_mac_turns_the_draft_off() {
    let (d, _) = run(|| Ok(()), |_| vec![], true);
    d.audio(vec![0.0; 160], None);
    wait("выключен", || is_off(&d));
}

/// Язык черновика идёт за точным текстом; одно слово и смесь его не дёргают.
#[test]
fn language_follows_the_exact_text() {
    assert_eq!(language_of("We ship it on Friday."), Some("en"));
    assert_eq!(language_of("Давайте обсудим релиз"), Some("ru"));
    assert_eq!(language_of("Давайте откроем Figma и посмотрим ещё раз"), Some("ru"));
    for unclear in ["", "Okay.", "Figma, Slack", "это называется product market fit"] {
        assert_eq!(language_of(unclear), None, "{unclear}");
    }
    assert!(language_follows(true, Some("ru")) && language_follows(false, Some("ru-en")));
    assert!(!language_follows(false, Some("ru")) && !language_follows(false, Some("en")));
}

/// Заговорили по-английски: сказанное до этого остаётся на экране, дальше слушает новый проход.
#[test]
fn switching_the_language_keeps_the_words_said_before() {
    let seen: Seen = Default::default();
    let (out, switched) = (seen.clone(), Arc::new(AtomicUsize::new(0)));
    let count = switched.clone();
    let limits = Limits { behind_for: BEHIND_FOR, heat_every: Duration::from_secs(60), hot: || false };
    let d = spawn(|| Ok(()), move |_, body| {
        let mut english = false;
        body(&mut |feed| match feed {
            Feed::Audio(_) if english => vec![tail(vec![w("hello", 1.2)])],
            Feed::Audio(_) => vec![tail(vec![w("привет", 0.2)])],
            Feed::Switch(lang) => {
                assert_eq!(lang, "en");
                english = true;
                count.fetch_add(1, Ordering::Relaxed);
                vec![]
            }
        });
        Ok(())
    }, "ru", true, limits, move |u| out.lock().unwrap().push(u));
    let words = || seen.lock().unwrap().last().map(|u| u.words.iter().map(|w| w.text.clone()).collect::<Vec<_>>().join(" ")).unwrap_or_default();
    d.audio(vec![0.0; 16_000], Some(0.0));
    d.exact("We ship it on Friday");
    d.exact("And we test it on Monday");
    d.exact("Okay");
    d.audio(vec![0.0; 16_000], Some(0.0));
    wait("оба слова", || words() == "привет hello");
    assert_eq!(switched.load(Ordering::Relaxed), 1);
}

#[test]
fn a_new_pass_counts_time_from_the_start_of_the_recording() {
    let Event::Commit(words) = later(Event::Commit(vec![w("слово", 1.0)]), 60.0) else { panic!() };
    assert_eq!((words[0].start, words[0].end), (61.0, 61.4));
}

/// Модель грузится дольше минуты: звук не копится без предела.
#[test]
fn waiting_audio_is_bounded_while_the_model_loads() {
    let (go, gate) = channel::<()>();
    let (d, _) = run(move || { let _ = gate.recv(); Ok(()) }, |_| vec![], false);
    for _ in 0..200 {
        d.audio(vec![0.0; 16_000], None);
    }
    assert!(is_off(&d));
    assert!(d.shared.waiting.load(Ordering::Relaxed) as f64 <= (MAX_WAITING_S + 1.0) * RATE);
    drop(go);
}

/// Система отвечает на вопрос о нагреве и не роняет приложение.
#[test]
fn heat_question_is_answered() {
    let _ = overheated();
}

/// Файл записи и история реплик слушают только `transcript-update`: черновик туда не попадает.
#[test]
fn draft_event_is_not_a_transcript() {
    let update = DraftUpdate { words: vec![DraftWord { text: "слово".into(), start: 0.0, end: 0.4, join: false, piece: 0.0 }], until: 0.0 };
    let json = serde_json::to_string(&update).unwrap();
    assert!(serde_json::from_str::<crate::audio::transcription::TranscriptUpdate>(&json).is_err());
    for (file, text) in [
        ("recording_commands.rs", include_str!("recording_commands.rs")),
        ("recording_saver.rs", include_str!("recording_saver.rs")),
        ("worker.rs", include_str!("transcription/worker.rs")),
    ] {
        assert!(!text.contains("transcript-draft"), "{file} не должен знать о событии черновика");
    }
}

/// Ручная проверка на настоящей модели: тишина, шум, музыка, два голоса, эхо, час подряд.
/// `SHADE_DRAFT_MODEL` папка модели, `SHADE_DRAFT_AUDIO` папка файлов .f32 (48 кГц, моно, f32le).
/// Печатает, что было на экране к концу каждого куска, долю времени процессора и память по десяти минутам.
#[test]
#[ignore]
fn check_on_real_model() {
    use crate::audio::vad::{ContinuousVadProcessor, LiveLimits};
    let dir = |name| PathBuf::from(std::env::var(name).unwrap_or_else(|_| panic!("нужна {name}")));
    let models = crate::tinyasr_engine::load_models(&dir("SHADE_DRAFT_MODEL")).unwrap();
    let mut files: Vec<_> = std::fs::read_dir(dir("SHADE_DRAFT_AUDIO")).unwrap().map(|f| f.unwrap().path()).collect();
    files.retain(|f| f.extension().is_some_and(|e| e == "f32"));
    files.sort();
    for file in files {
        let audio: Vec<f32> = std::fs::read(&file).unwrap().chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
        let name = file.file_stem().unwrap().to_string_lossy().into_owned();
        let mut vad = ContinuousVadProcessor::new(48_000, 500).unwrap().with_live_limits(LiveLimits::DEFAULT).with_tap();
        let mut session = tinyasr::Session::new(&models, "ru", tinyasr::Options { beam: 1, low_cpu: true, ..Default::default() }).unwrap();
        let mut v = View::default();
        let (mut pieces, mut spent, mut slowest, mut unshown) = (0, Duration::ZERO, Duration::ZERO, 0);
        for (i, window) in audio.chunks(9_600).enumerate() {
            let segments = vad.process_audio(window).unwrap();
            let heard = vad.take_16k();
            v.now += heard.len() as f64 / RATE;
            v.open_from = vad.open_piece_start_ms().map(|ms| ms / 1000.0);
            let at = Instant::now();
            for event in session.push(&heard) {
                if let Event::Commit(ws) = &event {
                    unshown += ws.len();
                }
                v.apply(event);
            }
            slowest = slowest.max(at.elapsed());
            spent += at.elapsed();
            for s in segments {
                let (start, end) = (s.start_timestamp_ms / 1000.0, s.end_timestamp_ms / 1000.0);
                v.queued.push_back((start, end));
                let words: Vec<_> = v.words().into_iter().filter(|w| (w.piece - start).abs() < 0.01).map(|w| w.text).collect();
                println!("PIECE\t{name}\t{start:.1}\t{end:.1}\t{}", words.join(" "));
                pieces += 1;
                v.done(start);
            }
            v.forget();
            if (i + 1) % 3_000 == 0 || (i + 1) * 9_600 >= audio.len() {
                println!(
                    "TIME\t{name}\t{:.0} с\tмодель {:.1} % ядра\tхудшая порция {} мс\tслов помнит {}\tпамять {} МБ",
                    v.now, spent.as_secs_f64() / v.now * 100.0, slowest.as_millis(), v.committed.len(), footprint_mb()
                );
            }
        }
        println!("TOTAL\t{name}\tкусков {pieces}\tслов у модели {unshown}");
    }
}

/// Память процесса, как её считает «Мониторинг системы».
fn footprint_mb() -> u64 {
    let out = std::process::Command::new("footprint").args(["-p", &std::process::id().to_string(), "-f", "bytes"]).output().unwrap();
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let bytes = text.split("Footprint: ").nth(1).and_then(|t| t.split(' ').next()).and_then(|n| n.parse::<u64>().ok());
    bytes.unwrap_or(0) / 1_048_576
}
