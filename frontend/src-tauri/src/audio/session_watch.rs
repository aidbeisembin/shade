//! Сторож записи и счётчик тишины (Shade, задача «надёжность записи»).
//!
//! Раз в секунду смотрит на идущую запись и решает, что делать. Сам ничего не трогает:
//! отдаёт действия, их выполняет `recording_commands.rs`. Поэтому логика проверяется
//! тестами без звука и без часов.
//!
//! Два вопроса:
//! 1. Идёт ли звук. Счётчики кадров микрофона и звука компьютера растут, пока поток жив;
//!    тишина в комнате это кадры с нулями, а не их отсутствие (звук компьютера в тишине
//!    отдаёт ~48 000 нулевых отсчётов в секунду, замер `start_stop_bench.rs`). Источник
//!    молчит кадрами: попытка открыть его заново. Молчат все: честная остановка с
//!    сохранением записанного.
//! 2. Нужна ли запись. Речь слышит детектор (VAD) на смеси микрофона и звука компьютера,
//!    поэтому «тишина» значит «нет речи ни там, ни там». Десять минут без речи: вопрос.
//!    Ещё пять без ответа и без речи: обычная остановка.
//!
//! Время считается тиками, а не часами: во сне Mac тики не идут, и сон не считается
//! ни тишиной, ни обрывом. На паузе не считается ничего.

/// Шаг сторожа, секунды.
pub const TICK_SECS: u64 = 1;
/// Источник не даёт кадров столько секунд: попытка открыть его заново. Монитор устройств
/// замечает пропавший микрофон за 4-6 с (2-3 опроса по 2 с); пять секунд не опережают его
/// на живом устройстве и не тянут на мёртвом.
pub const SOURCE_STALL_SECS: u64 = 5;
/// Сколько раз пробовать вернуть один источник за один обрыв.
pub const MAX_RECOVERY_ATTEMPTS: u32 = 2;
/// Ни одного кадра ни с одного источника столько секунд: честная остановка. Успевают две
/// попытки вернуть источник (5-я и 10-я секунды); дольше таймер не должен идти без звука.
pub const ALL_STALL_SECS: u64 = 15;
/// То же, пока с начала записи не пришло ни одного кадра: Bluetooth-гарнитура может
/// просыпаться дольше, чем обрывается живой поток.
pub const START_GRACE_SECS: u64 = 30;
/// Без речи столько секунд: вопрос «Запись ещё нужна?». Десять минут дольше любой
/// рабочей паузы внутри встречи (перерыв, ожидание опоздавших обычно 3-5 минут).
pub const IDLE_ASK_SECS: u64 = 600;
/// После вопроса без ответа и без речи: остановка. Пять минут хватает, чтобы вернуться
/// к компьютеру на системное уведомление; всего тихий хвост не длиннее 15 минут.
pub const IDLE_STOP_AFTER_ASK_SECS: u64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Microphone,
    System,
}

impl Source {
    pub fn as_str(&self) -> &'static str {
        match self {
            Source::Microphone => "microphone",
            Source::System => "system",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    /// 15 минут без речи, на вопрос не ответили.
    Silence,
    /// Кадры перестали приходить со всех источников, вернуть не удалось.
    NoAudio,
    /// С начала записи не пришло ни одного кадра.
    NeverStarted,
    /// Поток звука сообщил о неустранимой ошибке.
    StreamError,
    /// Модель распознавания не загрузилась уже после начала записи.
    ModelFailed,
}

impl StopReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            StopReason::Silence => "silence",
            StopReason::NoAudio => "no-audio",
            StopReason::NeverStarted => "never-started",
            StopReason::StreamError => "stream-error",
            StopReason::ModelFailed => "model-failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Открыть источник заново.
    Recover(Source),
    /// Источник вернуть не удалось, запись идёт на втором.
    SourceLost(Source),
    /// Потерянный источник снова даёт кадры.
    SourceBack(Source),
    /// Показать «Запись ещё нужна?».
    AskIdle,
    /// Вопрос снят: появилась речь.
    IdleCleared,
    /// Честная остановка с сохранением.
    Stop(StopReason),
}

/// Что видно за один тик. Счётчики накопительные, от начала записи.
#[derive(Debug, Clone, Copy, Default)]
pub struct Observation {
    pub paused: bool,
    pub mic_frames: u64,
    pub system_frames: u64,
    /// Сколько кусков речи детектор отдал на распознавание.
    pub speech_marks: u64,
    /// Микрофон в этой записи есть (запись «только звук компьютера»: нет).
    pub mic_expected: bool,
    pub system_expected: bool,
}

#[derive(Debug, Default)]
struct SourceWatch {
    last_frames: u64,
    stalled_secs: u64,
    attempts: u32,
    lost: bool,
}

impl SourceWatch {
    /// Один тик без паузы. Возвращает действие для этого источника, если оно есть.
    fn tick(&mut self, source: Source, frames: u64) -> Option<Action> {
        if frames != self.last_frames {
            self.last_frames = frames;
            self.stalled_secs = 0;
            self.attempts = 0;
            if self.lost {
                self.lost = false;
                return Some(Action::SourceBack(source));
            }
            return None;
        }
        self.stalled_secs += TICK_SECS;
        if self.stalled_secs % SOURCE_STALL_SECS != 0 {
            return None;
        }
        if self.attempts < MAX_RECOVERY_ATTEMPTS {
            self.attempts += 1;
            return Some(Action::Recover(source));
        }
        if !self.lost {
            self.lost = true;
            return Some(Action::SourceLost(source));
        }
        None
    }
}

#[derive(Debug, Default)]
pub struct SessionWatch {
    mic: SourceWatch,
    system: SourceWatch,
    /// Хоть один кадр с любого источника за запись.
    ever_heard: bool,
    last_speech_marks: u64,
    idle_secs: u64,
    asked: bool,
    stopped: bool,
}

impl SessionWatch {
    pub fn new() -> Self {
        Self::default()
    }

    /// Секунд без речи (для события и журнала).
    pub fn idle_secs(&self) -> u64 {
        self.idle_secs
    }

    /// Человек ответил «Продолжить»: счёт тишины с нуля, следующий вопрос через те же 10 минут.
    pub fn keep_going(&mut self) {
        self.idle_secs = 0;
        self.asked = false;
    }

    /// Один тик. После `Stop` сторож молчит: остановка одна.
    pub fn tick(&mut self, o: Observation) -> Vec<Action> {
        let mut actions = Vec::new();
        if self.stopped {
            return actions;
        }
        if o.paused {
            // Пауза не тишина и не обрыв: точки отсчёта подтягиваются, счётчики стоят
            self.mic.last_frames = o.mic_frames;
            self.system.last_frames = o.system_frames;
            self.last_speech_marks = o.speech_marks;
            return actions;
        }

        if o.mic_frames != self.mic.last_frames || o.system_frames != self.system.last_frames {
            self.ever_heard = true;
        }
        let mic = if o.mic_expected { self.mic.tick(Source::Microphone, o.mic_frames) } else { None };
        let system = if o.system_expected { self.system.tick(Source::System, o.system_frames) } else { None };

        // Молчат все источники, что есть в записи: остановка важнее всего остального
        let mic_silent = !o.mic_expected || self.mic.stalled_secs > 0;
        let system_silent = !o.system_expected || self.system.stalled_secs > 0;
        let silent_for = match (o.mic_expected, o.system_expected) {
            (true, true) => self.mic.stalled_secs.min(self.system.stalled_secs),
            (true, false) => self.mic.stalled_secs,
            (false, true) => self.system.stalled_secs,
            (false, false) => 0,
        };
        let limit = if self.ever_heard { ALL_STALL_SECS } else { START_GRACE_SECS };
        if (o.mic_expected || o.system_expected) && mic_silent && system_silent && silent_for >= limit {
            self.stopped = true;
            actions.push(Action::Stop(if self.ever_heard { StopReason::NoAudio } else { StopReason::NeverStarted }));
            return actions;
        }
        // «Источник потерян» имеет смысл, только пока второй жив: иначе это остановка выше
        for action in [mic, system].into_iter().flatten() {
            let both_silent = mic_silent && system_silent;
            if matches!(action, Action::SourceLost(_)) && both_silent {
                continue;
            }
            actions.push(action);
        }

        if o.speech_marks != self.last_speech_marks {
            self.last_speech_marks = o.speech_marks;
            self.idle_secs = 0;
            if self.asked {
                self.asked = false;
                actions.push(Action::IdleCleared);
            }
            return actions;
        }
        self.idle_secs += TICK_SECS;
        if !self.asked && self.idle_secs >= IDLE_ASK_SECS {
            self.asked = true;
            actions.push(Action::AskIdle);
        } else if self.asked && self.idle_secs >= IDLE_ASK_SECS + IDLE_STOP_AFTER_ASK_SECS {
            self.stopped = true;
            actions.push(Action::Stop(StopReason::Silence));
        }
        actions
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Запись с живыми источниками: кадры идут каждый тик, речь по требованию.
    struct Sim {
        watch: SessionWatch,
        o: Observation,
        mic_alive: bool,
        system_alive: bool,
        log: Vec<(u64, Action)>,
        now: u64,
    }

    impl Sim {
        fn new(mic: bool, system: bool) -> Self {
            Self {
                watch: SessionWatch::new(),
                o: Observation { mic_expected: mic, system_expected: system, ..Default::default() },
                mic_alive: mic,
                system_alive: system,
                log: Vec::new(),
                now: 0,
            }
        }

        fn run(&mut self, secs: u64) -> &mut Self {
            for _ in 0..secs {
                self.now += 1;
                if self.mic_alive {
                    self.o.mic_frames += 100;
                }
                if self.system_alive {
                    self.o.system_frames += 47;
                }
                for a in self.watch.tick(self.o) {
                    self.log.push((self.now, a));
                }
            }
            self
        }

        fn speech(&mut self) -> &mut Self {
            self.o.speech_marks += 1;
            self
        }

        fn actions(&self) -> Vec<Action> {
            self.log.iter().map(|(_, a)| *a).collect()
        }

        fn at(&self, action: Action) -> Option<u64> {
            self.log.iter().find(|(_, a)| *a == action).map(|(t, _)| *t)
        }
    }

    // ---- Счётчик тишины (шаг 6) ----

    #[test]
    fn silence_asks_at_10_minutes_and_stops_at_15() {
        let mut s = Sim::new(true, true);
        s.run(899);
        assert_eq!(s.actions(), vec![Action::AskIdle]);
        assert_eq!(s.at(Action::AskIdle), Some(600));
        s.run(1);
        assert_eq!(s.at(Action::Stop(StopReason::Silence)), Some(900));
        // после остановки сторож молчит
        s.run(600);
        assert_eq!(s.actions().len(), 2);
    }

    #[test]
    fn speech_on_minute_9_resets_the_count() {
        let mut s = Sim::new(true, true);
        s.run(9 * 60).speech().run(9 * 60);
        assert!(s.actions().is_empty(), "вопроса нет: {:?}", s.log);
        // тик с речью обнуляет счёт; десять минут тишины идут после него
        s.run(61);
        assert_eq!(s.at(Action::AskIdle), Some(9 * 60 + 1 + 600));
    }

    #[test]
    fn speech_between_question_and_stop_cancels_the_stop() {
        let mut s = Sim::new(true, true);
        s.run(600 + 120).speech().run(1);
        assert_eq!(s.actions(), vec![Action::AskIdle, Action::IdleCleared]);
        // остановки на 15-й минуте нет, новый вопрос через те же 10 минут тишины
        s.run(599);
        assert_eq!(s.actions().len(), 2);
        s.run(1);
        assert_eq!(s.log.last(), Some(&(600 + 120 + 1 + 600, Action::AskIdle)));
    }

    #[test]
    fn keep_going_resets_and_asks_again_after_10_minutes() {
        let mut s = Sim::new(true, true);
        s.run(600 + 30);
        s.watch.keep_going();
        s.run(599);
        assert_eq!(s.actions(), vec![Action::AskIdle]);
        s.run(1);
        assert_eq!(s.actions(), vec![Action::AskIdle, Action::AskIdle]);
        s.run(300);
        assert_eq!(s.log.last().map(|(_, a)| *a), Some(Action::Stop(StopReason::Silence)));
    }

    #[test]
    fn pause_does_not_count_as_silence() {
        let mut s = Sim::new(true, true);
        s.run(9 * 60);
        s.o.paused = true;
        s.run(3 * 3600);
        s.o.paused = false;
        assert!(s.actions().is_empty());
        s.run(59);
        assert!(s.actions().is_empty());
        s.run(1);
        assert_eq!(s.actions(), vec![Action::AskIdle]);
    }

    #[test]
    fn pause_after_question_holds_the_stop() {
        let mut s = Sim::new(true, true);
        s.run(600 + 200);
        s.o.paused = true;
        s.run(3600);
        s.o.paused = false;
        s.run(99);
        assert_eq!(s.actions(), vec![Action::AskIdle]);
        s.run(1);
        assert_eq!(s.log.last().map(|(_, a)| *a), Some(Action::Stop(StopReason::Silence)));
    }

    #[test]
    fn speech_in_computer_audio_only_resets_too() {
        // Микрофон молчит (кадры с нулями идут), говорит только собеседник в звуке компьютера:
        // детектор слушает смесь, метка речи одна на оба источника
        let mut s = Sim::new(true, true);
        for _ in 0..30 {
            s.run(60).speech();
        }
        assert!(s.actions().is_empty());
    }

    #[test]
    fn system_only_recording_counts_silence_the_same_way() {
        let mut s = Sim::new(false, true);
        s.run(900);
        assert_eq!(s.actions(), vec![Action::AskIdle, Action::Stop(StopReason::Silence)]);
        // и речь в ней так же сбрасывает
        let mut s = Sim::new(false, true);
        s.run(500).speech().run(500);
        assert!(s.actions().is_empty());
    }

    // ---- Сторож кадров (шаг 2) ----

    #[test]
    fn silent_room_is_not_a_dead_stream() {
        // Кадры идут, речи нет: до вопроса о тишине сторож ничего не делает
        let mut s = Sim::new(true, true);
        s.run(599);
        assert!(s.actions().is_empty());
    }

    #[test]
    fn dead_mic_is_reopened_twice_then_reported_lost() {
        let mut s = Sim::new(true, true);
        s.run(10);
        s.mic_alive = false;
        s.run(20);
        assert_eq!(
            s.log,
            vec![
                (15, Action::Recover(Source::Microphone)),
                (20, Action::Recover(Source::Microphone)),
                (25, Action::SourceLost(Source::Microphone)),
            ]
        );
        // звук компьютера жив: запись не останавливается
        s.run(120);
        assert_eq!(s.actions().len(), 3);
    }

    #[test]
    fn recovered_mic_reports_back_and_gets_a_fresh_budget() {
        let mut s = Sim::new(true, true);
        s.run(10);
        s.mic_alive = false;
        s.run(15);
        s.mic_alive = true;
        s.run(1);
        assert_eq!(s.log.last(), Some(&(26, Action::SourceBack(Source::Microphone))));
        s.mic_alive = false;
        s.run(5);
        assert_eq!(s.log.last(), Some(&(31, Action::Recover(Source::Microphone))));
    }

    #[test]
    fn recovery_that_works_is_silent() {
        let mut s = Sim::new(true, true);
        s.run(10);
        s.mic_alive = false;
        s.run(5);
        s.mic_alive = true;
        s.run(60);
        assert_eq!(s.actions(), vec![Action::Recover(Source::Microphone)]);
    }

    #[test]
    fn all_sources_dead_stops_honestly_after_15_seconds() {
        let mut s = Sim::new(true, true);
        s.run(60);
        s.mic_alive = false;
        s.system_alive = false;
        s.run(30);
        assert_eq!(s.at(Action::Stop(StopReason::NoAudio)), Some(75));
        // «источник потерян» не шлём: это уже остановка
        assert!(!s.actions().iter().any(|a| matches!(a, Action::SourceLost(_))));
        assert_eq!(s.actions().iter().filter(|a| matches!(a, Action::Stop(_))).count(), 1);
    }

    #[test]
    fn system_only_recording_stops_when_its_single_source_dies() {
        let mut s = Sim::new(false, true);
        s.run(60);
        s.system_alive = false;
        s.run(15);
        assert_eq!(s.at(Action::Stop(StopReason::NoAudio)), Some(75));
        assert!(!s.actions().iter().any(|a| matches!(a, Action::Recover(Source::Microphone))));
    }

    #[test]
    fn recording_that_never_got_a_frame_stops_after_grace() {
        let mut s = Sim::new(true, true);
        s.mic_alive = false;
        s.system_alive = false;
        s.run(29);
        assert!(!s.actions().iter().any(|a| matches!(a, Action::Stop(_))));
        s.run(1);
        assert_eq!(s.at(Action::Stop(StopReason::NeverStarted)), Some(30));
    }

    #[test]
    fn pause_does_not_count_as_dead_stream() {
        let mut s = Sim::new(true, true);
        s.run(10);
        s.o.paused = true;
        s.mic_alive = false;
        s.system_alive = false;
        s.run(600);
        assert!(s.actions().is_empty());
    }

    #[test]
    fn stream_dead_since_pause_is_noticed_after_resume() {
        let mut s = Sim::new(true, true);
        s.run(10);
        s.o.paused = true;
        s.mic_alive = false;
        s.run(60);
        s.o.paused = false;
        s.run(5);
        assert_eq!(s.actions(), vec![Action::Recover(Source::Microphone)]);
    }

    #[test]
    fn thresholds_match_the_documented_policy() {
        assert_eq!(IDLE_ASK_SECS, 10 * 60);
        assert_eq!(IDLE_ASK_SECS + IDLE_STOP_AFTER_ASK_SECS, 15 * 60);
        // две попытки вернуть источник укладываются до общей остановки
        assert!(SOURCE_STALL_SECS * MAX_RECOVERY_ATTEMPTS as u64 <= ALL_STALL_SECS);
        assert!(START_GRACE_SECS >= ALL_STALL_SECS);
    }
}
