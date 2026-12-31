//! Когда предлагать запись созвона. Чистая логика: снимок сигналов и время на входе, действия
//! на выходе. Ни звука, ни окон, ни часов здесь нет, поэтому каждый случай проверяется тестом.
//!
//! Запись отсюда не начинается никогда. Модуль решает только, показать ли плашку.
//!
//! Время в миллисекундах от любого начала. Во сне Mac оно должно стоять (`Instant` на macOS
//! стоит): тогда сон не считается ни молчанием человека, ни концом звонка.

use super::apps::{self, App, Kind};
use super::signals::AppSignal;
use std::collections::{BTreeMap, BTreeSet};

/// Микрофон и звук (или пометка) держатся столько: это звонок, а не проверка звука.
pub const HOLD_MS: u64 = 5_000;
/// Safari и Firefox звонок не помечают: ждём дольше.
pub const HOLD_UNMARKED_BROWSER_MS: u64 = 8_000;
/// Микрофон отпущен меньше этого: звонок тот же, второй раз не спрашиваем.
pub const SAME_CALL_MS: u64 = 60_000;
/// Без ответа плашка уходит.
pub const PILL_MS: u64 = 12_000;
/// Звонка не видно столько при открытой плашке: он кончился. Одно чтение может промахнуться
/// на смене наушников.
pub const PILL_GONE_MS: u64 = 1_500;
/// Столько отказов или молчаний подряд: дальше только точка у значка.
pub const QUIET_AFTER: u32 = 2;
/// Нажали «Записать», а запись не началась и отказ не пришёл: перестаём ждать.
/// Предел старта у ядра 30 с.
pub const START_LIMIT_MS: u64 = 45_000;

/// Ни микрофона, ни пометки столько: созвон закончился. Обрыв связи обычно короче.
pub const END_MS: u64 = 20_000;
/// После вопроса «Созвон закончился» запись ждёт ответа столько.
pub const END_ASK_MS: u64 = 10_000;

/// Что человек решил про плашку. Лежит на диске (`prefs.rs`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Rules {
    pub enabled: bool,
    /// «Не спрашивать для …»
    pub muted: BTreeSet<String>,
    /// Отказы и молчания подряд по программам.
    pub misses: BTreeMap<String, u32>,
}

impl Default for Rules {
    fn default() -> Self {
        Self { enabled: true, muted: BTreeSet::new(), misses: BTreeMap::new() }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gone {
    /// Закрыли крестиком.
    Closed,
    /// 12 секунд без ответа.
    Silent,
    /// Звонок кончился раньше ответа.
    CallEnded,
    /// Запись началась (из плашки или из окна).
    Recording,
    /// «Не спрашивать для …» или общий выключатель.
    TurnedOff,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Show(&'static str),
    Hide(Gone),
    /// Точка у значка и пункт «Записать созвон»: программа или ничего.
    Menu(Option<&'static str>),
    /// Правила изменились, их надо сохранить.
    SaveRules,
    /// «Созвон закончился», «Остановлю через 10 с».
    AskEnd,
    /// Созвон вернулся: вопрос снят, запись идёт.
    EndCancelled,
    /// Ответа не было: остановить запись обычным путём, с сохранением.
    Stop,
}

#[derive(Debug, Default)]
struct Call {
    /// С какого момента условия звонка выполнены без перерыва.
    ready_since: Option<u64>,
    /// Последний раз, когда звонок был виден.
    alive_at: u64,
    alive: bool,
    /// Условия продержались нужный срок: это точно звонок.
    confirmed: bool,
    /// Про этот звонок уже спросили (или записали его).
    asked: bool,
}

/// Запись, начатая из плашки или из меню: только её Shade предлагает остановить.
#[derive(Debug)]
struct Follow {
    app: &'static App,
    gone_since: Option<u64>,
    /// Микрофон занят или стоит пометка, по последнему чтению. Берётся прямо из сигналов: память о
    /// звонке (`calls`) короче долгого молчания с выключенным микрофоном.
    held: bool,
    /// Пометка у этого звонка была.
    marked: bool,
    /// Сколько осталось до остановки; `None`, пока не спросили.
    left_ms: Option<u64>,
    hover: bool,
    /// Ответили «Продолжить» или уже остановили: больше не спрашиваем.
    done: bool,
}

#[derive(Debug)]
struct Pill {
    app: &'static str,
    left_ms: u64,
    hover: bool,
}

#[derive(Debug)]
pub struct Engine {
    rules: Rules,
    calls: BTreeMap<&'static str, Call>,
    pill: Option<Pill>,
    recording: bool,
    /// Нажали «Записать», запись ещё не началась.
    starting: Option<(&'static str, u64)>,
    menu: Option<&'static str>,
    follow: Option<Follow>,
    last_tick: Option<u64>,
}

impl Engine {
    pub fn new(rules: Rules) -> Self {
        Self {
            rules,
            calls: BTreeMap::new(),
            pill: None,
            recording: false,
            starting: None,
            menu: None,
            follow: None,
            last_tick: None,
        }
    }

    pub fn rules(&self) -> &Rules {
        &self.rules
    }

    pub fn pill(&self) -> Option<&'static str> {
        self.pill.as_ref().map(|p| p.app)
    }

    /// Один шаг. `reading`: снимок сигналов; `None`, если прочитать не вышло. Сбой чтения
    /// не звонок и не конец звонка: сроки начинаются заново, открытая плашка доживает своё.
    pub fn tick(&mut self, now: u64, reading: Option<&[AppSignal]>, recording: bool) -> Vec<Action> {
        let mut out = Vec::new();
        let passed = now.saturating_sub(self.last_tick.unwrap_or(now));
        self.last_tick = Some(now);

        match reading {
            Some(list) => self.see(now, list),
            None => {
                for call in self.calls.values_mut() {
                    call.ready_since = None;
                    call.alive_at = now;
                }
            }
        }
        self.watch_recording(now, recording, &mut out);
        self.watch_pill(now, passed, &mut out);
        self.watch_end(now, passed, reading.is_some(), &mut out);
        self.calls.retain(|_, c| c.alive || now.saturating_sub(c.alive_at) < SAME_CALL_MS);
        self.offer(&mut out);
        self.refresh_menu(&mut out);
        out
    }

    fn see(&mut self, now: u64, list: &[AppSignal]) {
        // У программы бывает несколько имён (Teams, Telegram): сигналы складываем
        let mut seen: BTreeMap<&'static str, (&'static App, bool, bool, bool)> = BTreeMap::new();
        for s in list {
            let Some(app) = apps::find(&s.bundle_id) else { continue };
            let e = seen.entry(app.id).or_insert((app, false, false, false));
            e.1 |= s.mic;
            e.2 |= s.output;
            e.3 |= s.mark.is_some();
        }
        if let Some(f) = self.follow.as_mut() {
            let (mic, mark) = seen.get(f.app.id).map_or((false, false), |(_, mic, _, mark)| (*mic, *mark));
            f.held = mic || mark;
            f.marked |= mark;
        }
        for (id, (app, mic, output, mark)) in &seen {
            let ready = match app.kind {
                Kind::Calls => *mic && *output,
                Kind::Chromium => *mic && *mark,
                Kind::OtherBrowser => *mic && *output,
            };
            // Выключенный микрофон страница может и отпустить: пока соединение живо и слышно
            // собеседников, звонок тот же. Висящая без звука вкладка звонком не считается.
            let alive = *mic || (*mark && *output);
            if !ready && !alive && !self.calls.contains_key(id) {
                continue;
            }
            let call = self.calls.entry(id).or_default();
            call.alive = alive;
            if alive {
                call.alive_at = now;
            }
            if ready {
                let since = *call.ready_since.get_or_insert(now);
                call.confirmed |= now.saturating_sub(since) >= hold_ms(app.kind);
            } else {
                call.ready_since = None;
            }
        }
        for (id, call) in self.calls.iter_mut() {
            if !seen.contains_key(id) {
                call.alive = false;
                call.ready_since = None;
            }
        }
    }

    fn watch_recording(&mut self, now: u64, recording: bool, out: &mut Vec<Action>) {
        if recording {
            // Идёт запись: про звонки, которые идут вместе с ней, больше не спрашиваем
            for call in self.calls.values_mut().filter(|c| c.confirmed) {
                call.asked = true;
            }
        }
        if recording && !self.recording {
            let mut heard: BTreeSet<&'static str> =
                self.calls.iter().filter(|(_, c)| c.confirmed && c.alive).map(|(id, _)| *id).collect();
            if let Some((app, _)) = self.starting.take() {
                heard = BTreeSet::from([app]);
                self.follow = apps::by_id(app).map(|app| Follow {
                    app,
                    gone_since: None,
                    held: true,
                    marked: false,
                    left_ms: None,
                    hover: false,
                    done: false,
                });
            }
            let before = self.rules.misses.len();
            self.rules.misses.retain(|id, _| !heard.contains(id.as_str()));
            if self.rules.misses.len() != before {
                out.push(Action::SaveRules);
            }
            self.hide(Gone::Recording, out);
        }
        if self.starting.is_some_and(|(_, at)| now.saturating_sub(at) >= START_LIMIT_MS) {
            self.starting = None;
        }
        if !recording {
            self.follow = None;
        }
        self.recording = recording;
    }

    /// Конец созвона. Сбой чтения не конец: срок начинается заново, отсчёт стоит.
    fn watch_end(&mut self, now: u64, passed: u64, read: bool, out: &mut Vec<Action>) {
        let Some(f) = self.follow.as_mut().filter(|f| !f.done && f.app.end_is_known()) else { return };
        if !read {
            f.gone_since = None;
            return;
        }
        if f.held {
            f.gone_since = None;
            if f.left_ms.take().is_some() {
                out.push(Action::EndCancelled);
            }
            return;
        }
        // Пометки не было ни разу: по чему судить о конце, неизвестно
        if !f.marked {
            return;
        }
        let since = *f.gone_since.get_or_insert(now);
        match f.left_ms {
            None if now.saturating_sub(since) >= END_MS => {
                f.left_ms = Some(END_ASK_MS);
                out.push(Action::AskEnd);
            }
            Some(_) if f.hover => {}
            Some(left) => {
                let left = left.saturating_sub(passed);
                f.left_ms = Some(left);
                if left == 0 {
                    f.left_ms = None;
                    f.done = true;
                    out.push(Action::Stop);
                }
            }
            None => {}
        }
    }

    /// Секунд до остановки, пока вопрос на экране.
    pub fn end_left(&self) -> Option<u64> {
        self.follow.as_ref()?.left_ms.map(|ms| ms.div_ceil(1_000))
    }

    /// «Продолжить»: в этой записи больше не спрашиваем. Прежнее правило про 10 минут тишины живёт
    /// отдельно и остаётся.
    pub fn keep_recording(&mut self) {
        if let Some(f) = self.follow.as_mut() {
            f.left_ms = None;
            f.done = true;
        }
    }

    fn watch_pill(&mut self, now: u64, passed: u64, out: &mut Vec<Action>) {
        let Some(pill) = self.pill.as_mut() else { return };
        let gone = self
            .calls
            .get(pill.app)
            .is_none_or(|c| !c.alive && now.saturating_sub(c.alive_at) >= PILL_GONE_MS);
        if gone {
            return self.hide(Gone::CallEnded, out);
        }
        if pill.hover {
            return;
        }
        pill.left_ms = pill.left_ms.saturating_sub(passed);
        if pill.left_ms == 0 {
            self.miss(out);
            self.hide(Gone::Silent, out);
        }
    }

    /// Плашка одна. Второй звонок ждёт, пока ответят про первый.
    fn offer(&mut self, out: &mut Vec<Action>) {
        if !self.rules.enabled || self.recording || self.starting.is_some() || self.pill.is_some() {
            return;
        }
        let next = self.calls.iter().find(|(id, c)| {
            c.confirmed && c.alive && !c.asked && !self.rules.muted.contains(**id) && !quiet(&self.rules, id)
        });
        let Some(app) = next.map(|(id, _)| *id) else { return };
        if let Some(call) = self.calls.get_mut(app) {
            call.asked = true;
        }
        self.pill = Some(Pill { app, left_ms: PILL_MS, hover: false });
        out.push(Action::Show(app));
    }

    fn refresh_menu(&mut self, out: &mut Vec<Action>) {
        let menu = if !self.rules.enabled || self.recording || self.starting.is_some() {
            None
        } else {
            self.calls
                .iter()
                .find(|(id, c)| {
                    c.confirmed && c.alive && !self.rules.muted.contains(**id) && quiet(&self.rules, id)
                        && self.pill.is_none()
                })
                .map(|(id, _)| *id)
        };
        if menu != self.menu {
            self.menu = menu;
            out.push(Action::Menu(menu));
        }
    }

    fn miss(&mut self, out: &mut Vec<Action>) {
        if let Some(pill) = &self.pill {
            *self.rules.misses.entry(pill.app.to_string()).or_default() += 1;
            out.push(Action::SaveRules);
        }
    }

    fn hide(&mut self, why: Gone, out: &mut Vec<Action>) {
        if self.pill.take().is_some() {
            out.push(Action::Hide(why));
        }
    }

    // ---- Ответы человека ----

    pub fn hover(&mut self, on: bool) {
        if let Some(pill) = self.pill.as_mut() {
            pill.hover = on;
        }
        if let Some(f) = self.follow.as_mut() {
            f.hover = on;
        }
    }

    pub fn close(&mut self) -> Vec<Action> {
        let mut out = Vec::new();
        self.miss(&mut out);
        self.hide(Gone::Closed, &mut out);
        self.refresh_menu(&mut out);
        out
    }

    /// «Записать» на плашке или «Записать созвон» в меню. Возвращает программу, если есть
    /// что записывать: саму запись начинает тот, кто вызвал.
    pub fn record(&mut self, now: u64) -> Option<&'static str> {
        if self.recording || self.starting.is_some() {
            return None;
        }
        let app = self.pill.take().map(|p| p.app).or(self.menu)?;
        self.starting = Some((app, now));
        if let Some(call) = self.calls.get_mut(app) {
            call.asked = true;
        }
        Some(app)
    }

    /// Запись не началась: снова можно спрашивать про другие звонки, про этот уже спросили.
    pub fn start_failed(&mut self) {
        self.starting = None;
    }

    pub fn is_starting(&self) -> bool {
        self.starting.is_some()
    }

    /// Плашку не удалось показать: человек её не видел, отказом это не считаем.
    pub fn drop_pill(&mut self) {
        self.pill = None;
    }

    pub fn set_enabled(&mut self, on: bool) -> Vec<Action> {
        let mut out = Vec::new();
        if self.rules.enabled != on {
            self.rules.enabled = on;
            out.push(Action::SaveRules);
        }
        if !on {
            self.hide(Gone::TurnedOff, &mut out);
        }
        self.refresh_menu(&mut out);
        out
    }

    /// «Не спрашивать для …» и возврат из настроек. Возврат обнуляет и счёт отказов: иначе
    /// человек вернул бы программу, а плашки всё равно не увидел.
    pub fn set_muted(&mut self, id: &str, on: bool) -> Vec<Action> {
        let mut out = Vec::new();
        let Some(app) = apps::by_id(id) else { return out };
        let changed = if on {
            self.rules.muted.insert(app.id.to_string())
        } else {
            self.rules.misses.remove(app.id);
            self.rules.muted.remove(app.id)
        };
        if changed {
            out.push(Action::SaveRules);
        }
        if on && self.pill() == Some(app.id) {
            self.hide(Gone::TurnedOff, &mut out);
        }
        self.refresh_menu(&mut out);
        out
    }
}

fn hold_ms(kind: Kind) -> u64 {
    match kind {
        Kind::Calls | Kind::Chromium => HOLD_MS,
        Kind::OtherBrowser => HOLD_UNMARKED_BROWSER_MS,
    }
}

fn quiet(rules: &Rules, id: &str) -> bool {
    rules.misses.get(id).copied().unwrap_or(0) >= QUIET_AFTER
}

#[cfg(test)]
mod tests {
    use super::super::signals::CallMark;
    use super::*;

    const ZOOM: &str = "us.zoom.xos";
    const TELEGRAM: &str = "ru.keepcoder.Telegram";
    const CHROME: &str = "com.google.Chrome";
    const SAFARI: &str = "com.apple.Safari";

    fn app(id: &str, mic: bool, output: bool, mark: bool) -> AppSignal {
        AppSignal { bundle_id: id.into(), mic, output, mark: mark.then_some(CallMark::WebRtc) }
    }
    fn call(id: &str) -> AppSignal {
        app(id, true, true, id == CHROME)
    }

    /// Опрос раз в секунду, как при открытой плашке.
    struct Sim {
        e: Engine,
        now: u64,
        on: Vec<AppSignal>,
        broken: bool,
        recording: bool,
        log: Vec<(u64, Action)>,
    }

    impl Sim {
        fn new() -> Self {
            Self::with(Rules::default())
        }
        fn with(rules: Rules) -> Self {
            Self { e: Engine::new(rules), now: 0, on: vec![], broken: false, recording: false, log: vec![] }
        }
        fn on(&mut self, list: &[AppSignal]) -> &mut Self {
            self.on = list.to_vec();
            self
        }
        fn run(&mut self, secs: u64) -> &mut Self {
            for _ in 0..secs {
                self.now += 1_000;
                let reading = (!self.broken).then_some(self.on.as_slice());
                for a in self.e.tick(self.now, reading, self.recording) {
                    self.log.push((self.now / 1_000, a));
                }
            }
            self
        }
        fn did(&mut self, actions: Vec<Action>) -> &mut Self {
            let t = self.now / 1_000;
            self.log.extend(actions.into_iter().map(|a| (t, a)));
            self
        }
        fn close(&mut self) -> &mut Self {
            let a = self.e.close();
            self.did(a)
        }
        /// Звонок закончился и забыт.
        fn end_call(&mut self) -> &mut Self {
            self.on(&[]).run(70)
        }
        fn shows(&self) -> Vec<u64> {
            self.log.iter().filter(|(_, a)| matches!(a, Action::Show(_))).map(|(t, _)| *t).collect()
        }
        fn hides(&self) -> Vec<(u64, Gone)> {
            self.log.iter().filter_map(|(t, a)| if let Action::Hide(g) = a { Some((*t, *g)) } else { None }).collect()
        }
        fn menu(&self) -> Option<&'static str> {
            self.e.menu
        }
    }

    // ---- Когда показывать ----

    #[test]
    fn call_app_shows_after_five_seconds() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(5);
        assert!(s.shows().is_empty());
        s.run(1);
        assert_eq!(s.log, vec![(6, Action::Show("zoom"))]);
    }

    #[test]
    fn mic_check_shorter_than_five_seconds_is_silent() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(5).on(&[]).run(300);
        assert!(s.log.is_empty(), "{:?}", s.log);
    }

    #[test]
    fn voice_message_has_no_sound_and_is_silent() {
        let mut s = Sim::new();
        s.on(&[app(TELEGRAM, true, false, false)]).run(120);
        assert!(s.log.is_empty());
    }

    #[test]
    fn voice_input_in_chromium_has_no_mark_and_is_silent() {
        let mut s = Sim::new();
        s.on(&[app(CHROME, true, true, false)]).run(120);
        assert!(s.log.is_empty());
    }

    #[test]
    fn waiting_room_without_mic_is_silent_until_mic_is_on() {
        // Зал ожидания и вход с выключенным микрофоном: звук и пометка есть, микрофона нет
        let mut s = Sim::new();
        s.on(&[app(CHROME, false, true, true)]).run(600);
        assert!(s.log.is_empty());
        s.on(&[call(CHROME)]).run(6);
        assert_eq!(s.shows(), vec![606]);
    }

    #[test]
    fn idle_webrtc_tab_without_mic_is_silent() {
        let mut s = Sim::new();
        s.on(&[app(CHROME, false, false, true)]).run(3_600);
        assert!(s.log.is_empty());
    }

    #[test]
    fn idle_webrtc_tab_does_not_hide_the_next_call() {
        let mut s = Sim::new();
        s.on(&[call(CHROME)]).run(6).close();
        s.on(&[app(CHROME, false, false, true)]).run(61).on(&[call(CHROME)]).run(6);
        assert_eq!(s.shows().len(), 2);
    }

    #[test]
    fn safari_waits_eight_seconds() {
        let mut s = Sim::new();
        s.on(&[call(SAFARI)]).run(8);
        assert!(s.shows().is_empty());
        s.run(1);
        assert_eq!(s.shows(), vec![9]);
    }

    #[test]
    fn unknown_app_is_never_offered() {
        let mut s = Sim::new();
        s.on(&[app("com.obsproject.obs-studio", true, true, true)]).run(600);
        assert!(s.log.is_empty());
    }

    #[test]
    fn call_already_running_at_launch_is_offered_once() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(3_600);
        assert_eq!(s.shows(), vec![6]);
    }

    // ---- Один раз за звонок ----

    #[test]
    fn headphones_swap_is_the_same_call() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).close();
        s.on(&[]).run(20).on(&[call(ZOOM)]).run(600);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn one_missed_reading_does_not_hide_the_pill() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).on(&[]).run(1).on(&[call(ZOOM)]).run(3);
        assert!(s.hides().is_empty());
        assert_eq!(s.e.pill(), Some("zoom"));
    }

    #[test]
    fn mic_free_for_59_seconds_is_the_same_call_and_60_is_a_new_one() {
        for (free, shows) in [(59, 1), (60, 2)] {
            let mut s = Sim::new();
            s.on(&[call(ZOOM)]).run(6).close();
            s.on(&[]).run(free).on(&[call(ZOOM)]).run(10);
            assert_eq!(s.shows().len(), shows, "микрофон свободен {free} с");
        }
    }

    #[test]
    fn long_mute_in_chromium_is_the_same_call() {
        // Страница отпустила микрофон, соединение живо, собеседников слышно
        let mut s = Sim::new();
        s.on(&[call(CHROME)]).run(6).close();
        s.on(&[app(CHROME, false, true, true)]).run(1_800).on(&[call(CHROME)]).run(60);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn two_calls_are_offered_one_after_another() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM), call(CHROME)]).run(6);
        assert_eq!(s.e.pill(), Some("chrome"));
        s.close().run(1);
        assert_eq!(s.e.pill(), Some("zoom"));
        s.close().run(600);
        assert_eq!(s.shows().len(), 2);
    }

    // ---- Когда уходит ----

    #[test]
    fn leaves_after_twelve_seconds_without_answer() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(60);
        assert_eq!(s.hides(), vec![(18, Gone::Silent)]);
        assert_eq!(s.e.rules().misses["zoom"], 1);
    }

    #[test]
    fn hover_stops_the_countdown() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6 + 5);
        s.e.hover(true);
        s.run(300);
        assert!(s.hides().is_empty());
        s.e.hover(false);
        s.run(6);
        assert!(s.hides().is_empty());
        s.run(1);
        assert_eq!(s.hides().len(), 1);
    }

    #[test]
    fn call_that_ends_first_takes_the_pill_away_without_a_miss() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(8).on(&[]).run(2);
        assert_eq!(s.hides(), vec![(10, Gone::CallEnded)]);
        assert!(s.e.rules().misses.is_empty());
    }

    // ---- Два раза подряд ----

    #[test]
    fn after_two_misses_only_the_menu_offers() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).close().end_call(); // отказ
        s.on(&[call(ZOOM)]).run(20).end_call(); // молчание
        s.log.clear();
        s.on(&[call(ZOOM)]).run(6);
        assert_eq!(s.log, vec![(s.now / 1_000, Action::Menu(Some("zoom")))]);
        s.end_call();
        assert_eq!(s.menu(), None);
        // другую программу это не касается
        s.on(&[call(TELEGRAM)]).run(6);
        assert_eq!(s.e.pill(), Some("telegram"));
    }

    #[test]
    fn recording_from_the_menu_resets_the_count() {
        let rules = Rules { misses: BTreeMap::from([("zoom".into(), 2), ("telegram".into(), 2)]), ..Default::default() };
        let mut s = Sim::with(rules);
        s.on(&[call(ZOOM)]).run(6);
        assert_eq!(s.e.record(s.now), Some("zoom"));
        s.recording = true;
        s.run(30);
        assert_eq!(s.menu(), None);
        assert_eq!(s.e.rules().misses, BTreeMap::from([("telegram".into(), 2)]));
        s.recording = false;
        s.end_call().on(&[call(ZOOM)]).run(6);
        assert_eq!(s.e.pill(), Some("zoom"));
    }

    #[test]
    fn misses_must_be_in_a_row() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).close().end_call();
        s.on(&[call(ZOOM)]).run(6);
        s.e.record(s.now);
        s.recording = true;
        s.run(5);
        s.recording = false;
        s.end_call();
        s.on(&[call(ZOOM)]).run(6).close().end_call();
        s.on(&[call(ZOOM)]).run(6);
        assert_eq!(s.e.pill(), Some("zoom"));
    }

    // ---- Запись ----

    #[test]
    fn silent_while_recording_and_after_it_in_the_same_call() {
        let mut s = Sim::new();
        s.recording = true;
        s.on(&[call(ZOOM)]).run(600);
        s.recording = false;
        s.run(600);
        assert!(s.shows().is_empty(), "{:?}", s.log);
    }

    #[test]
    fn recording_from_the_window_takes_the_pill_away() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(8);
        s.recording = true;
        s.run(1);
        assert_eq!(s.hides(), vec![(9, Gone::Recording)]);
        assert!(s.e.rules().misses.is_empty());
    }

    #[test]
    fn nothing_records_without_a_press() {
        // Плашка сама записи не просит: действий «начать запись» у логики нет, а `record`
        // без плашки и без пункта меню ничего не возвращает
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(3);
        assert_eq!(s.e.record(s.now), None);
        s.run(3).close();
        assert_eq!(s.e.record(s.now), None);
    }

    #[test]
    fn failed_start_does_not_ask_again_about_this_call() {
        // Модель не скачана или нет доступа к микрофону
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6);
        assert_eq!(s.e.record(s.now), Some("zoom"));
        assert_eq!(s.e.record(s.now), None, "второе нажатие");
        s.e.start_failed();
        s.run(600);
        assert_eq!(s.shows().len(), 1);
        s.on(&[call(ZOOM), call(TELEGRAM)]).run(6);
        assert_eq!(s.e.pill(), Some("telegram"));
    }

    #[test]
    fn lost_start_answer_does_not_silence_forever() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6);
        s.e.record(s.now);
        s.on(&[call(ZOOM), call(TELEGRAM)]).run(44);
        assert_eq!(s.e.pill(), None);
        s.run(1);
        assert_eq!(s.e.pill(), Some("telegram"));
    }

    #[test]
    fn pill_nobody_saw_is_not_a_miss() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6);
        s.e.drop_pill();
        s.run(60);
        assert!(s.e.rules().misses.is_empty());
        assert_eq!(s.shows().len(), 1);
    }

    // ---- Правила человека ----

    #[test]
    fn muted_app_is_silent_until_returned() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6);
        let a = s.e.set_muted("zoom", true);
        s.did(a);
        assert_eq!(s.hides(), vec![(6, Gone::TurnedOff)]);
        s.end_call().on(&[call(ZOOM)]).run(60).end_call();
        assert_eq!((s.shows().len(), s.menu()), (1, None));
        let a = s.e.set_muted("zoom", false);
        s.did(a).on(&[call(ZOOM)]).run(6);
        assert_eq!(s.shows().len(), 2);
    }

    #[test]
    fn returned_app_starts_with_a_clean_count() {
        let rules = Rules { muted: BTreeSet::from(["zoom".into()]), misses: BTreeMap::from([("zoom".into(), 2)]), ..Default::default() };
        let mut s = Sim::with(rules);
        s.e.set_muted("zoom", false);
        s.on(&[call(ZOOM)]).run(6);
        assert_eq!(s.e.pill(), Some("zoom"));
    }

    #[test]
    fn main_switch_hides_everything() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6);
        let a = s.e.set_enabled(false);
        s.did(a).run(600);
        assert_eq!(s.hides(), vec![(6, Gone::TurnedOff)]);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn unknown_name_is_not_saved() {
        let mut s = Sim::new();
        assert!(s.e.set_muted("нет такой", true).is_empty());
        assert!(s.e.rules().muted.is_empty());
    }

    // ---- Сбои и сон ----

    #[test]
    fn broken_reading_is_silent() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(4);
        s.broken = true;
        s.run(600);
        assert!(s.log.is_empty());
        s.broken = false;
        s.run(5);
        assert!(s.log.is_empty(), "срок после сбоя с начала");
        s.run(1);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn broken_reading_is_not_the_end_of_a_call() {
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).close();
        s.broken = true;
        s.run(300);
        s.broken = false;
        s.run(60);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn sleep_is_the_same_call() {
        // Во сне время стоит: после пробуждения микрофон несколько секунд свободен
        let mut s = Sim::new();
        s.on(&[call(ZOOM)]).run(6).close();
        s.on(&[]).run(10).on(&[call(ZOOM)]).run(300);
        assert_eq!(s.shows().len(), 1);
    }

    #[test]
    fn rules_survive_a_round_trip_and_old_files() {
        let rules = Rules { enabled: false, muted: BTreeSet::from(["zoom".into()]), misses: BTreeMap::from([("chrome".into(), 1)]) };
        let json = serde_json::to_string(&rules).unwrap();
        assert_eq!(serde_json::from_str::<Rules>(&json).unwrap(), rules);
        assert_eq!(serde_json::from_str::<Rules>("{}").unwrap(), Rules::default());
    }

    // ---- Конец созвона ----

    /// Запись созвона, начатая с плашки, идёт `secs` секунд.
    fn recorded(id: &str, secs: u64) -> Sim {
        let mut s = Sim::new();
        s.on(&[call(id)]).run(10);
        assert!(s.e.record(s.now).is_some());
        s.recording = true;
        s.run(secs);
        s.log.clear();
        s
    }
    fn end_log(s: &Sim) -> Vec<Action> {
        s.log.iter().map(|(_, a)| *a).filter(|a| matches!(a, Action::AskEnd | Action::EndCancelled | Action::Stop)).collect()
    }

    #[test]
    fn finished_call_asks_after_twenty_seconds_and_stops_after_ten_more() {
        let mut s = recorded(CHROME, 30);
        let end = s.now / 1_000;
        s.on(&[]).run(60);
        let at: Vec<_> = s.log.iter().map(|(t, a)| (t - end, *a)).collect();
        assert_eq!(at, vec![(21, Action::AskEnd), (31, Action::Stop)]);
    }

    #[test]
    fn muted_mic_is_not_the_end_while_the_mark_is_there() {
        let mut s = recorded(CHROME, 30);
        s.on(&[app(CHROME, false, true, true)]).run(1_800);
        s.on(&[app(CHROME, false, false, true)]).run(1_800);
        assert_eq!(end_log(&s), vec![]);
    }

    #[test]
    fn reconnect_within_twenty_seconds_is_not_the_end() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(19);
        s.on(&[call(CHROME)]).run(5);
        s.on(&[]).run(19);
        assert_eq!(end_log(&s), vec![]);
    }

    #[test]
    fn call_that_returns_during_the_countdown_cancels_it() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(25);
        assert_eq!(s.e.end_left(), Some(6));
        s.on(&[call(CHROME)]).run(60);
        assert_eq!(end_log(&s), vec![Action::AskEnd, Action::EndCancelled]);
        // Второй конец снова спрашивает с полным сроком
        s.on(&[]).run(21);
        assert_eq!(s.e.end_left(), Some(10));
    }

    #[test]
    fn keep_recording_is_asked_once() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(24);
        s.e.keep_recording();
        s.run(3_600);
        s.on(&[call(CHROME)]).run(60);
        s.on(&[]).run(600);
        assert_eq!(end_log(&s), vec![Action::AskEnd]);
    }

    #[test]
    fn pointer_over_the_question_stops_the_countdown() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(23);
        s.e.hover(true);
        s.run(120);
        assert_eq!(end_log(&s), vec![Action::AskEnd]);
        s.e.hover(false);
        s.run(10);
        assert_eq!(end_log(&s), vec![Action::AskEnd, Action::Stop]);
    }

    #[test]
    fn recording_started_from_the_window_is_never_stopped() {
        let mut s = Sim::new();
        s.on(&[call(CHROME)]).run(3);
        s.recording = true;
        s.run(60);
        s.on(&[]).run(600);
        assert_eq!(end_log(&s), vec![]);
    }

    #[test]
    fn apps_without_a_measured_end_are_never_stopped() {
        for id in [ZOOM, TELEGRAM, SAFARI] {
            let mut s = recorded(id, 30);
            s.on(&[]).run(600);
            assert_eq!(end_log(&s), vec![], "{id}");
        }
    }

    #[test]
    fn broken_reading_is_not_the_end_of_the_recorded_call() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(15);
        s.broken = true;
        s.run(600);
        assert_eq!(end_log(&s), vec![]);
        // Чтение вернулось: 20 с считаются заново
        s.broken = false;
        s.run(20);
        assert_eq!(end_log(&s), vec![]);
        s.run(1);
        assert_eq!(end_log(&s), vec![Action::AskEnd]);
    }

    #[test]
    fn stopping_by_hand_ends_the_question() {
        let mut s = recorded(CHROME, 30);
        s.on(&[]).run(24);
        s.recording = false;
        s.run(60);
        assert_eq!(end_log(&s), vec![Action::AskEnd]);
        assert_eq!(s.e.end_left(), None);
    }
}
