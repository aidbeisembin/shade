//! Связывает чтение сигналов, логику, окно плашки и строку меню. Решений здесь нет: когда
//! показать и убрать, решает `engine`.
//!
//! Запись начинает основное окно своим обычным путём (проверка модели и микрофона, карточки
//! отказа), ядро только просит его событием `call-record`. Окно при этом может быть скрыто.

use super::apps;
use super::engine::{Action, Engine, Gone};
use super::login_item::{self, LoginItem};
use super::panel;
use super::place::Rect;
use super::prefs::{self, Prefs};
use super::signals::{self, AppSignal, SignalReader};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Опрос в покое: подписка Core Audio об изменениях на macOS 27 молчит (`docs/case/metrics.md`).
const READ_IDLE: Duration = Duration::from_secs(2);
/// Опрос при открытой плашке: звонок кончился, плашка уходит сразу.
const READ_PILL: Duration = Duration::from_secs(1);
/// Шаг при открытой плашке: указатель над ней и отсчёт.
const STEP_PILL: Duration = Duration::from_millis(250);
/// Страница плашки не ответила: показывать нечего.
const PAGE_LIMIT: Duration = Duration::from_secs(8);
/// Причина отказа висит столько же, сколько сама плашка.
const FAILED_MS: u64 = super::engine::PILL_MS;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum View {
    /// «Созвон в Zoom», «Записать».
    Offer { app: &'static str },
    /// Нажали «Записать», запись начинается.
    Starting { app: &'static str },
    /// Запись идёт.
    Timer { app: &'static str },
    /// «Созвон закончился», «Остановлю через N с».
    Ending { left: u64 },
    /// Запись не началась: причина из закрытого списка (`strings.ts`).
    Failed { reason: String },
}

struct Inner {
    engine: Engine,
    login_offered: bool,
    dir: PathBuf,
    /// Подпись пункта меню на языке интерфейса, приходит из окна.
    record_label: String,
    view: Option<View>,
    /// Место плашки на экране; `None`, пока страница не нарисовалась.
    frame: Option<Rect>,
    opened: Instant,
    failed_left: u64,
    /// Программа, созвон которой записываем.
    timer_app: &'static str,
    menu_open: bool,
    /// Последнее чтение не удалось: пишем в журнал один раз, а не каждые две секунды.
    broken: bool,
}

struct Calls {
    start: Instant,
    inner: Mutex<Inner>,
}

static CALLS: OnceLock<Calls> = OnceLock::new();

impl Calls {
    fn now(&self) -> u64 {
        // Instant на macOS во сне стоит: это и нужно логике
        self.start.elapsed().as_millis() as u64
    }
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn calls(app: &AppHandle) -> Result<&'static Calls, String> {
    if let Some(c) = CALLS.get() {
        return Ok(c);
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let Prefs { rules, login_offered } = prefs::load(&dir);
    Ok(CALLS.get_or_init(|| Calls {
        start: Instant::now(),
        inner: Mutex::new(Inner {
            engine: Engine::new(rules),
            login_offered,
            dir,
            record_label: String::new(),
            view: None,
            frame: None,
            opened: Instant::now(),
            failed_left: 0,
            timer_app: "",
            menu_open: false,
            broken: false,
        }),
    }))
}

impl Inner {
    fn save(&self) {
        let prefs = Prefs { rules: self.engine.rules().clone(), login_offered: self.login_offered };
        if let Err(e) = prefs::save(&self.dir, &prefs) {
            log::warn!("[calls] настройки не записаны: {e}");
        }
    }

    fn open(&mut self, app: &AppHandle, view: View) {
        self.view = Some(view);
        if self.frame.is_some() {
            return self.tell(app);
        }
        self.opened = Instant::now();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = panel::create(&handle) {
                log::error!("[calls] окно плашки не создано: {e}");
            }
        });
    }

    fn tell(&self, app: &AppHandle) {
        let _ = app.emit_to(panel::LABEL, "call-view", &self.view);
    }

    fn close(&mut self, app: &AppHandle) {
        self.view = None;
        self.frame = None;
        close_window(app);
    }

    fn apply(&mut self, app: &AppHandle, actions: Vec<Action>) {
        for action in actions {
            match action {
                Action::Show(id) => {
                    log::info!("[calls] предлагаем записать созвон");
                    self.open(app, View::Offer { app: id });
                }
                Action::Hide(why) => {
                    log::info!("[calls] плашка ушла: {why:?}");
                    if matches!(why, Gone::Closed | Gone::TurnedOff) {
                        stat(app, "closed");
                    }
                    self.close(app);
                }
                Action::Menu(id) => {
                    let label = id.map(|_| self.record_label.clone()).filter(|l| !l.is_empty());
                    crate::tray::set_call_offer(app, label);
                }
                Action::SaveRules => self.save(),
                Action::AskEnd => {
                    log::info!("[calls] созвон закончился, спрашиваем");
                    self.open(app, View::Ending { left: self.engine.end_left().unwrap_or_default() });
                }
                Action::EndCancelled => {
                    log::info!("[calls] созвон вернулся");
                    self.timer(app);
                }
                Action::Stop => {
                    log::info!("[calls] созвон закончился, останавливаем запись");
                    self.timer(app);
                    let _ = app.emit_to("main", "call-stop", ());
                }
            }
        }
    }
}

/// Счёт для статистики: показана, записали, закрыли. Название программы сюда не попадает.
fn stat(app: &AppHandle, what: &'static str) {
    let _ = app.emit_to("main", "call-stat", what);
}

fn close_window(app: &AppHandle) {
    let _ = app.run_on_main_thread(panel::fade_out);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(panel::LEAVE).await;
        let app = handle.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(w) = handle.get_webview_window(panel::LABEL) else { return };
            // За эти 200 мс могла открыться новая плашка в том же окне
            if CALLS.get().is_some_and(|c| c.lock().view.is_some()) {
                let _ = w.eval("location.reload()");
            } else {
                panel::destroy(&w);
            }
        });
    });
}

fn watch(app: AppHandle, calls: &'static Calls) {
    let mut reader = SignalReader::new();
    let mut last: Option<Vec<AppSignal>> = Some(Vec::new());
    let mut read_at: Option<Instant> = None;
    loop {
        let step = objc::rc::autoreleasepool(|| {
            let (enabled, open) = {
                let i = calls.lock();
                (i.engine.rules().enabled, i.view.is_some())
            };
            let every = if open { READ_PILL } else { READ_IDLE };
            if !enabled {
                last = Some(Vec::new());
            } else if read_at.is_none_or(|t| t.elapsed() >= every) {
                read_at = Some(Instant::now());
                last = match reader.read() {
                    Ok(list) => {
                        calls.lock().broken = false;
                        Some(list)
                    }
                    Err(e) => {
                        let mut i = calls.lock();
                        if !i.broken {
                            log::warn!("[calls] сигналы не читаются, молчим: {e:?}");
                        }
                        i.broken = true;
                        None
                    }
                };
            }
            let recording = crate::audio::recording_commands::is_recording_now();
            let mut i = calls.lock();
            let now = calls.now();
            step(&app, &mut i, now, last.as_deref(), recording);
            if i.view.is_some() { STEP_PILL } else { READ_IDLE }
        });
        std::thread::sleep(step);
    }
}

fn step(app: &AppHandle, i: &mut Inner, now: u64, reading: Option<&[AppSignal]>, recording: bool) {
    // Пока страница не нарисовалась, открыто меню или указатель над плашкой, отсчёт стоит
    let (x, y) = panel::mouse();
    let hover = i.menu_open || i.frame.is_none_or(|f| f.contains(x, y));
    i.engine.hover(hover);

    let starting = match i.view {
        Some(View::Starting { app }) => Some(app),
        _ => None,
    };
    let actions = i.engine.tick(now, reading, recording);
    i.apply(app, actions);
    if let (Some(View::Ending { left }), Some(now)) = (&i.view, i.engine.end_left()) {
        if *left != now {
            i.open(app, View::Ending { left: now });
        }
    }

    match i.view {
        Some(View::Starting { .. }) if recording => {
            stat(app, "recorded");
            i.timer_app = starting.unwrap_or_default();
            i.timer(app);
        }
        Some(View::Starting { .. }) if !i.engine.is_starting() => i.fail(app, "timeout"),
        Some(View::Timer { .. } | View::Ending { .. }) if !recording => {
            i.close(app);
            offer_login_item(app, i);
        }
        // Всё-таки началась (после паузы или из окна): «не началась» стало неправдой
        Some(View::Failed { .. }) if recording => i.close(app),
        Some(View::Failed { .. }) if !hover => {
            i.failed_left = i.failed_left.saturating_sub(STEP_PILL.as_millis() as u64);
            if i.failed_left == 0 {
                i.close(app);
            }
        }
        _ => {}
    }

    if i.view.is_some() && i.frame.is_none() && i.opened.elapsed() > PAGE_LIMIT {
        // Плашку никто не видел: отказом это не считаем
        log::error!("[calls] страница плашки не открылась за {PAGE_LIMIT:?}");
        i.engine.drop_pill();
        // Вопрос о конце не увидели: молча не останавливаем
        i.engine.keep_recording();
        i.close(app);
    }
}

impl Inner {
    fn timer(&mut self, app: &AppHandle) {
        self.open(app, View::Timer { app: self.timer_app });
    }

    fn fail(&mut self, app: &AppHandle, reason: &str) {
        self.engine.start_failed();
        self.failed_left = FAILED_MS;
        self.open(app, View::Failed { reason: reason.to_string() });
    }
}

/// Один раз, после первой записи из плашки. Вопрос стоит в стопке главного окна.
fn offer_login_item(app: &AppHandle, i: &Inner) {
    if !i.login_offered && login_item::status() == LoginItem::Off {
        let _ = app.emit_to("main", "call-login-offer", ());
    }
}

fn record(app: &AppHandle) {
    let Some(calls) = CALLS.get() else { return };
    let mut i = calls.lock();
    let now = calls.now();
    let Some(id) = i.engine.record(now) else { return };
    crate::tray::set_call_offer(app, None);
    i.open(app, View::Starting { app: id });
    let _ = app.emit_to("main", "call-record", ());
}

// ---- Команды главного окна ----

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallSettings {
    /// macOS 14 и новее.
    supported: bool,
    enabled: bool,
    muted: Vec<String>,
    login_item: LoginItem,
}

fn settings(i: &Inner) -> CallSettings {
    let rules = i.engine.rules();
    CallSettings {
        supported: signals::supported(),
        enabled: rules.enabled,
        // Программу могли убрать из списка новой версией: в настройках её не назвать
        muted: rules.muted.iter().filter(|id| apps::by_id(id).is_some()).cloned().collect(),
        login_item: login_item::status(),
    }
}

/// Главное окно готово принимать `call-record`: первый запуск пройден. До этого не наблюдаем.
#[tauri::command]
pub fn calls_ready(app: AppHandle, record_label: String) -> Result<(), String> {
    let first = CALLS.get().is_none();
    let calls = calls(&app)?;
    calls.lock().record_label = record_label;
    if !first || !signals::supported() {
        return Ok(());
    }
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        // «Записать созвон» в строке меню
        app.on_menu_event(|app, event| {
            if event.id.as_ref() == "record_call" {
                record(app);
            }
        });
        let handle = app.clone();
        let spawned = std::thread::Builder::new().name("shade-calls".into()).spawn(move || watch(handle, calls));
        if let Err(e) = spawned {
            log::error!("[calls] поток наблюдения не запущен: {e}");
        }
    });
    Ok(())
}

#[tauri::command]
pub fn calls_settings(app: AppHandle) -> Result<CallSettings, String> {
    Ok(settings(&calls(&app)?.lock()))
}

#[tauri::command]
pub fn calls_set_enabled(app: AppHandle, enabled: bool) -> Result<CallSettings, String> {
    let mut i = calls(&app)?.lock();
    let actions = i.engine.set_enabled(enabled);
    i.apply(&app, actions);
    Ok(settings(&i))
}

#[tauri::command]
pub fn calls_unmute(app: AppHandle, id: String) -> Result<CallSettings, String> {
    let mut i = calls(&app)?.lock();
    let actions = i.engine.set_muted(&id, false);
    i.apply(&app, actions);
    Ok(settings(&i))
}

#[tauri::command]
pub fn calls_start_failed(app: AppHandle, reason: String) -> Result<(), String> {
    let mut i = calls(&app)?.lock();
    if matches!(i.view, Some(View::Starting { .. })) {
        i.fail(&app, &reason);
    }
    Ok(())
}

#[tauri::command]
pub fn calls_set_login_item(app: AppHandle, on: bool) -> Result<CallSettings, String> {
    login_item::set(on)?;
    Ok(settings(&calls(&app)?.lock()))
}

/// Карточку про автозапуск показали: больше не предлагаем, что бы ни ответили.
#[tauri::command]
pub fn calls_login_offered(app: AppHandle) -> Result<(), String> {
    let mut i = calls(&app)?.lock();
    i.login_offered = true;
    i.save();
    Ok(())
}

// ---- Команды плашки ----

#[tauri::command]
pub fn call_view(app: AppHandle) -> Result<serde_json::Value, String> {
    serde_json::to_value(&calls(&app)?.lock().view).map_err(|e| e.to_string())
}

/// Страница нарисовалась или изменила размер.
#[tauri::command]
pub fn call_size(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if !(1.0..=1000.0).contains(&width) || !(1.0..=400.0).contains(&height) {
        return Err("size".into());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(calls) = CALLS.get() else { return };
        let mut i = calls.lock();
        let Some(view) = i.view.clone() else { return };
        i.frame = match i.frame {
            Some(now) => panel::resize(now, width, height),
            None => {
                let app = match view {
                    View::Offer { app } | View::Starting { app } | View::Timer { app } => apps::by_id(app),
                    View::Ending { .. } => apps::by_id(i.timer_app),
                    View::Failed { .. } => None,
                };
                let frame = panel::present(app, width, height);
                if frame.is_some() && matches!(view, View::Offer { .. }) {
                    stat(&handle, "shown");
                }
                frame
            }
        };
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn call_answer(app: AppHandle, answer: String) -> Result<(), String> {
    match answer.as_str() {
        "record" => record(&app),
        // Крестик: у вопроса это отказ, у таймера и причины отказа только убирает плашку
        "close" => {
            let mut i = calls(&app)?.lock();
            if matches!(i.view, Some(View::Offer { .. })) {
                let actions = i.engine.close();
                i.apply(&app, actions);
            } else {
                i.close(&app);
            }
        }
        "keep" => {
            let mut i = calls(&app)?.lock();
            i.engine.keep_recording();
            if matches!(i.view, Some(View::Ending { .. })) {
                i.timer(&app);
            }
        }
        "open" => {
            calls(&app)?.lock().close_if_failed(&app);
            crate::tray::focus_main_window(&app);
        }
        _ => return Err("answer".into()),
    }
    Ok(())
}

impl Inner {
    fn close_if_failed(&mut self, app: &AppHandle) {
        if matches!(self.view, Some(View::Failed { .. })) {
            self.close(app);
        }
    }
}

/// Системное меню у плашки: своё не поместилось бы в маленькое окно. x и y: где его открыть.
#[tauri::command]
pub fn call_menu(app: AppHandle, label: String, x: f64, y: f64) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let Some(calls) = CALLS.get() else { return };
        let (id, frame) = {
            let mut i = calls.lock();
            let (Some(View::Offer { app }), Some(frame)) = (&i.view, i.frame) else { return };
            let found = (*app, frame);
            i.menu_open = true;
            found
        };
        // Блокировку на время меню не держим: наблюдение идёт дальше
        let chosen = panel::menu(&label, frame, x, y);
        let mut i = calls.lock();
        i.menu_open = false;
        if chosen {
            let actions = i.engine.set_muted(id, true);
            i.apply(&handle, actions);
            let _ = handle.emit_to("main", "call-rules", ());
        }
    })
    .map_err(|e| e.to_string())
}
