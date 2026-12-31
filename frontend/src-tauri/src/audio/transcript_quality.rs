//! Качество текста распознавания (Shade): служебные метки, язык реплики, «подозрительные» реплики.
//!
//! Зачем: Parakeet сам выбирает язык каждого куска речи и ошибается на коротких и
//! неразборчивых (польские и английские обрывки в русской встрече), а в слова
//! попадает служебная метка `<unk>` («Вс<unk>»). Здесь чистые функции без ввода-вывода:
//! их зовут живая запись, «Распознать заново», импорт и добор чистовика после «Стоп».
//!
//! Правила (подробно: `docs/ui/settings.md`, `docs/case/decisions.md`):
//! - служебные метки (`<unk>`, `<pad>`, `<s>` и подобные) в текст не попадают никогда;
//! - реплика на языке вне языков встречи в текст встречи не попадает (в журнал, без текста);
//! - при сомнении реплика остаётся: отбрасывается только то, что язык-вне-встречи по
//!   нескольким признакам сразу, а короткие и неразборчивые помечаются «подозрительными»
//!   для второго прохода, но не удаляются.

use std::collections::HashSet;

/// Язык реплики, как его видит чистка. Это не распознавание языка по звуку, а оценка текста.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    /// Кириллица (русский, в том числе с английскими терминами внутри).
    Ru,
    /// Латиница, узнаются английские служебные слова.
    En,
    /// Латиница, узнаются польские буквы или слова.
    Pl,
    /// Латиница, язык не узнан (одно-два слова вроде «Scour»).
    LatinOther,
    /// Другая письменность (иероглифы, арабица) или нет букв.
    Other,
}

/// Значение языка встреч для варианта «Русский и английский»: Whisper выбирает язык каждого куска
/// только из `ru` и `en` (`WhisperLang::RuEn`). Новое значение `primaryLanguage`, прежние не менялись.
pub const RU_EN: &str = "ru-en";

/// Язык встречи из настроек: «Русский (с английскими словами)», «English», «Определять сам»,
/// «Русский и английский».
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MeetingLang {
    /// Код `ru`: русский, английские слова внутри фраз остаются.
    RuMixed,
    /// Код `en`.
    En,
    /// Код `ru-en`: русская и английская речь вперемешку (урок языка). Оба языка встречи,
    /// английская фраза остаётся любой длины; польский, португальский и другие письменности нет.
    RuEn,
    /// Код `auto` и `auto-translate`: язык не ограничен, ничего не отбрасывается по языку.
    Auto,
    /// Любой другой код ISO 639-1 из списка оригинала (`de`, `kk`): Whisper получает его,
    /// чистка по языку не отбрасывает (знаний о других алфавитах у неё нет).
    Other(String),
}

impl MeetingLang {
    /// Из значения настройки (`primaryLanguage` оригинала, команда `set_language_preference`).
    pub fn from_pref(code: Option<&str>) -> Self {
        match code.map(|c| c.trim().to_lowercase()).as_deref() {
            Some("ru") => MeetingLang::RuMixed,
            Some("en") => MeetingLang::En,
            Some(RU_EN) => MeetingLang::RuEn,
            None | Some("") | Some("auto") | Some("auto-translate") => MeetingLang::Auto,
            Some(other) => MeetingLang::Other(other.to_string()),
        }
    }

    /// Какой язык отдать движку Whisper: явный код или `None` (определять самому). `ru-en` движок
    /// разбирает сам (`WhisperLang`): до whisper.cpp доходит `ru` или `en` куска.
    pub fn whisper_code(&self) -> Option<String> {
        match self {
            MeetingLang::RuMixed => Some("ru".into()),
            MeetingLang::En => Some("en".into()),
            MeetingLang::RuEn => Some(RU_EN.into()),
            MeetingLang::Auto => None,
            MeetingLang::Other(c) => Some(c.clone()),
        }
    }

    /// Язык одной реплики: в русской встрече английская фраза услышана точно, и короткую
    /// («What is it?») не выбрасываем, как в «Русском и английском».
    pub fn hearing(self, english: bool) -> Self {
        if english && self == MeetingLang::RuMixed { MeetingLang::RuEn } else { self }
    }

    /// Фильтр по языку включён.
    pub fn filters(&self) -> bool {
        matches!(self, MeetingLang::RuMixed | MeetingLang::En | MeetingLang::RuEn)
    }
}

/// Что движок Whisper делает с языком из настройки или задачи. Значение `ru-en` до whisper.cpp не
/// доходит: на незнакомый код он отвечает ошибкой, и кусок пропал бы. Прежние значения как раньше.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WhisperLang {
    /// `auto` или ничего: Whisper определяет язык сам из всех.
    Auto,
    /// `auto-translate`: определяет сам и переводит на английский (оригинал).
    AutoTranslate,
    /// `ru-en`: язык куска из двух, по вероятностям Whisper (`pick_ru_en`).
    RuEn,
    /// Любой другой код отдаётся как есть (`ru`, `en`, `de`).
    Fixed(String),
}

impl WhisperLang {
    pub fn from_pref(code: Option<&str>) -> Self {
        match code {
            None | Some("auto") => WhisperLang::Auto,
            Some("auto-translate") => WhisperLang::AutoTranslate,
            Some(RU_EN) => WhisperLang::RuEn,
            Some(other) => WhisperLang::Fixed(other.to_string()),
        }
    }
}

/// Прежнее правило «Русского и английского» (до PR Б): больший из двух. Равенство и нечисла дают
/// `ru`. Осталось для замера «до и после» (`RuEnRules::Before`).
pub fn pick_ru_en(p_ru: f32, p_en: f32) -> &'static str {
    if p_en > p_ru {
        "en"
    } else {
        "ru"
    }
}

/// Доля `en` в сумме `ru` и `en`, с которой часть считается английской. Ниже: русская (при сомнении
/// русский). Подобрана замером на записи 04.12 и FLEURS (описание PR Б).
pub const EN_PICK_SHARE: f32 = 0.8;
/// И сама вероятность `en` не ниже этого: на неясной речи Whisper размазывает вероятность по многим
/// языкам, и доля `en` среди двух бывает высокой при `en` 0,3 (запись 04.12: выдуманная английская
/// фраза из 12 слов, `en` 0,30). Настоящий английский FLEURS: от 0,96 у 95 % кусков.
pub const EN_MIN_P: f32 = 0.5;
/// Часть короче этого (мс) английской не считается: на короткой части Whisper угадывает язык плохо и
/// на `en` переводит русскую речь. Длина, а не речь по VAD: повторный VAD на вырезанной части часто
/// не слышит речи (FLEURS: 24 английских куска с вероятностью `en` 1,0 ушли бы в `ru`).
pub const EN_MIN_PART_MS: usize = 1_000;

/// Язык части «Русского и английского» (Shade, PR Б). Без опоры английского: `en` только при доле
/// `en` от `EN_PICK_SHARE`, вероятности `en` от `EN_MIN_P` и части от `EN_MIN_PART_MS`, иначе `ru`.
/// `english_around`: свежая опора английского (`EnglishContext`, урок): как до PR Б, больший из двух.
/// Нечисла: `ru`.
pub fn choose_ru_en(p_ru: f32, p_en: f32, english_around: bool, part_ms: usize) -> &'static str {
    if rules() == RuEnRules::Before || english_around {
        return pick_ru_en(p_ru, p_en);
    }
    let sum = p_ru + p_en;
    if sum > 0.0 && sum.is_finite() && p_en / sum >= EN_PICK_SHARE && p_en >= EN_MIN_P && part_ms >= EN_MIN_PART_MS {
        "en"
    } else {
        "ru"
    }
}

/// Английский отрезок короче этого числа слов получает второе мнение: тот же кусок по-русски. На
/// записи 04.12 все английские кандидаты были до 6 слов; английская фраза от 7 слов остаётся как есть.
pub const EN_OPINION_MIN_WORDS: usize = 7;

/// Нужно ли второе мнение по-русски для английского отрезка.
pub fn needs_russian_opinion(text: &str) -> bool {
    rules() != RuEnRules::Before && !text.trim().is_empty() && word_count(text) < EN_OPINION_MIN_WORDS
}

/// Опора английского: английский отрезок от `EN_OPINION_MIN_WORDS` слов, прошедший выбор языка
/// (`choose_ru_en`). Пока опора свежая, короткая английская фраза остаётся английской без второго
/// мнения: на уроке короткие ответы идут среди длинных английских фраз, а на русской встрече опор нет
/// (записи 04.12: на встрече 0 опор; на уроке 20, и у 76 из 81 короткой английской фразы опора была в
/// 20 предыдущих кусках). Второе мнение на уроке не годится: настоящую короткую английскую фразу
/// Whisper по-русски тоже переводит кириллицей.
pub const EN_CONTEXT_PIECES: u32 = 20;
/// Опора старше этого не действует: следующая встреча начинается без неё.
pub const EN_CONTEXT_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(300);

/// Свежесть опоры английского: кусков и времени с последней опоры.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnglishContext {
    last: Option<(u32, std::time::Instant)>,
    pieces: u32,
}

impl EnglishContext {
    pub const EMPTY: Self = Self { last: None, pieces: 0 };

    /// Новый кусок; `true`, если опора свежая (не дальше `EN_CONTEXT_PIECES` кусков назад и не
    /// старше `EN_CONTEXT_MAX_AGE`).
    pub fn next_piece(&mut self, now: std::time::Instant) -> bool {
        self.pieces = self.pieces.saturating_add(1);
        matches!(self.last, Some((at, t)) if self.pieces - at <= EN_CONTEXT_PIECES && now.saturating_duration_since(t) <= EN_CONTEXT_MAX_AGE)
    }

    /// Отрезок распознан; английский от `EN_OPINION_MIN_WORDS` слов становится опорой.
    pub fn note_run(&mut self, lang: &str, text: &str, now: std::time::Instant) {
        if lang == "en" && word_count(text) >= EN_OPINION_MIN_WORDS {
            self.last = Some((self.pieces, now));
        }
    }
}

/// Доля латиницы среди букв текста; `None`, если букв нет.
pub fn latin_share(text: &str) -> Option<f32> {
    let latin = text.chars().filter(|c| c.is_alphabetic() && is_latin(*c)).count();
    let cyrillic = text.chars().filter(|c| is_cyrillic(*c)).count();
    (latin + cyrillic > 0).then(|| latin as f32 / (latin + cyrillic) as f32)
}

/// Короткий английский отрезок: оставить английский текст (`true`) или взять русский того же куска.
/// Судья: письменность русского варианта. Русскую речь Whisper с `ru` пишет кириллицей, а с `en`
/// уверенно переводит на английский (запись 04.12: у 111 из 115 английских кандидатов русский
/// вариант кириллицей). Английскую речь Whisper и с `ru` пишет латиницей («Hello.»). Уверенности
/// двух текстов не сравниваются: перевод в обе стороны тоже уверенный (английская фраза из 8 слов
/// 0,9986, её русский перевод 0,9999; описание PR Б).
/// Одно слово английским не остаётся: на записи 04.12 все такие были русскими словами и
/// междометиями. Русский вариант не распознался или без букв: английский (при сомнении текст остаётся).
pub fn keep_short_english(en_text: &str, ru_text: Option<&str>) -> bool {
    if rules() == RuEnRules::Before {
        return true;
    }
    if word_count(en_text) < 2 {
        return false;
    }
    match ru_text.and_then(latin_share) {
        Some(latin) => latin > 0.5,
        None => true,
    }
}

/// Речь в отрезке по VAD (мс, с полями), меньше которой отрезок считается тишиной: столько же VAD
/// требует от отрезка речи (`min_speech_time` в audio/vad.rs, `PAD_MIN_SPEECH_MS`).
pub const SILENCE_SPEECH_MS: usize = 250;
/// Текст, в котором Whisper совсем не уверен (средняя вероятность токенов ниже), не текст встречи.
pub const UNSURE_P: f32 = 0.3;

/// Что делать с распознанным отрезком «Русского и английского» до записи в базу.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PartFate {
    Keep,
    /// VAD не слышит речи в отрезке, а текст короткий: выдумка на паузе («Thank you», «Продолжение следует»).
    Silence,
    /// Whisper не уверен в тексте.
    Unsure,
}

/// Решение по отрезку (чистая функция). Сигнал неизвестен (`None`): по нему не отбрасываем, при
/// сомнении текст сохраняется. Решение по всему отрезку, английские слова внутри русского не трогаются.
/// Вероятность тишины Whisper здесь не используется: у Turbo метка «нет речи» не обучена (1e-10 и на
/// шуме, и на речи; замер, описание PR Б).
pub fn part_fate(speech_ms: Option<usize>, avg_p: Option<f32>, text: &str) -> PartFate {
    if rules() == RuEnRules::Before || text.trim().is_empty() {
        return PartFate::Keep;
    }
    if matches!(speech_ms, Some(ms) if ms < SILENCE_SPEECH_MS) && word_count(text) < EN_KEEP_MIN_WORDS {
        return PartFate::Silence;
    }
    if matches!(avg_p, Some(p) if p < UNSURE_P) {
        return PartFate::Unsure;
    }
    PartFate::Keep
}

/// Правила «Русского и английского»: нынешние или прежние (только для замера «до и после»).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuEnRules {
    Current,
    Before,
}

/// Только для замера: 0 нынешние, 1 прежние (до PR Б).
#[cfg(test)]
pub(crate) static RU_EN_RULES_OVERRIDE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// Действуют прежние правила (только в замере «до»).
pub fn ru_en_rules_before() -> bool {
    rules() == RuEnRules::Before
}

fn rules() -> RuEnRules {
    #[cfg(test)]
    if RU_EN_RULES_OVERRIDE.load(std::sync::atomic::Ordering::SeqCst) == 1 {
        return RuEnRules::Before;
    }
    RuEnRules::Current
}

/// Сколько слов должно быть в английской реплике, чтобы остаться в русской встрече.
/// Меньше: «What is it?», «Scour», «Okay»: обрывки, которые Parakeet дописывает на тишине
/// и музыке. Столько и больше при узнанных английских служебных словах: цитата или
/// фраза на английском целиком, её терять нельзя.
pub const EN_KEEP_MIN_WORDS: usize = 6;
/// Доля английских служебных слов, с которой латиница считается английским.
const EN_STOP_RATIO: f32 = 0.25;
/// Реплика из такого числа слов и короче считается «короткой» (кандидат на второй проход).
pub const SHORT_WORDS: usize = 3;
/// Ниже этой уверенности движок (если он её даёт) реплика подозрительна.
pub const LOW_CONFIDENCE: f32 = 0.4;

const SPECIAL_TOKENS: &[&str] = &["<unk>", "<pad>", "<s>", "</s>", "<blank>", "<eos>", "<bos>", "[unk]"];

/// Слова, из которых состоят короткие ответы русской речи. Реплика только из них
/// не «бессмыслица», а настоящий ответ («да», «угу»).
const RU_SHORT_OK: &[&str] = &[
    "да", "нет", "угу", "ага", "ну", "ок", "окей", "ладно", "хорошо", "понятно", "ясно", "так", "точно", "конечно",
    "спасибо", "привет", "пока", "давай", "отлично", "супер", "класс", "классно", "понял", "поняла", "согласен",
    "согласна", "здорово", "стоп", "да-да", "нет-нет", "ммм", "мм", "эм", "эээ", "аа", "а", "и", "о", "ой", "ах", "ох",
    "хм", "ладно-ладно", "верно", "правильно", "именно", "слушаю", "алло", "всё", "все", "да,", "вот", "итак",
    "смотри", "смотрите", "минуту", "секунду", "подожди", "подождите", "извини", "извините", "прости", "простите",
];

/// Короткие английские ответы, которые в русской встрече остаются как есть.
const EN_SHORT_OK: &[&str] = &["ok", "okay", "yes", "no", "hi", "hello", "bye", "thanks", "thank", "you", "wow", "cool", "nice", "sure", "great"];

const EN_STOP: &[&str] = &[
    "the", "is", "are", "was", "were", "be", "been", "am", "i", "i'm", "im", "you", "he", "she", "it", "we", "they", "my",
    "your", "his", "her", "our", "their", "this", "that", "these", "those", "and", "or", "but", "if", "so", "of", "to",
    "in", "on", "at", "for", "with", "from", "by", "about", "as", "do", "does", "did", "have", "has", "had", "will",
    "would", "can", "could", "should", "not", "no", "what", "which", "who", "when", "where", "why", "how", "going",
    "gonna", "just", "like", "really", "very", "there", "here", "me", "us", "them", "a", "an", "it's", "that's", "don't",
    "can't", "let's", "okay", "yeah", "thank", "please", "practice", "know", "think", "want", "need",
];

/// Польские слова, которых нет в английском и русском (латиницей). Дополняют польские буквы.
const PL_STOP: &[&str] = &[
    "się", "nie", "jest", "że", "dla", "ale", "już", "czy", "jak", "tak", "ten", "tego", "który", "która", "bardzo",
    "tylko", "proszę", "dzięki", "dobrze", "dobra", "dobrze", "więc", "po", "przez", "też", "mam", "masz", "jestem",
    "żeby", "będzie", "było", "tutaj", "teraz", "dziękuję", "cześć", "no", "to", "ja", "ty", "my", "wy", "co", "gdzie",
    "kiedy", "dlaczego", "jeszcze", "wszystko", "nic", "coś", "mnie", "ciebie", "naprawdę", "ponieważ", "dobry",
];

const PL_LETTERS: &[char] = &['ą', 'ć', 'ę', 'ł', 'ń', 'ś', 'ź', 'ż'];

/// Результат чистки одной реплики.
#[derive(Debug, Clone, PartialEq)]
pub struct Cleaned {
    /// Текст без служебных меток, с одиночными пробелами.
    pub text: String,
    /// Метки были (слово могло быть повреждено: реплика подозрительна).
    pub had_special: bool,
}

/// Убирает служебные метки. Метка внутри слова склеивает его части («Вс<unk>ё» → «Всё»),
/// метка между словами просто пропадает, пробелы схлопываются.
pub fn strip_special(text: &str) -> Cleaned {
    let mut out = text.to_string();
    let mut had = false;
    for tok in SPECIAL_TOKENS {
        // Без учёта регистра: «<UNK>» тоже метка
        loop {
            let lower = out.to_lowercase();
            let Some(idx) = lower.find(tok) else { break };
            // to_lowercase может сдвинуть байты у экзотических символов: ищем по символам
            if lower.len() != out.len() {
                out = out.replace(tok, "");
                had = true;
                break;
            }
            out.replace_range(idx..idx + tok.len(), "");
            had = true;
        }
    }
    // Пробелы и пробел перед знаками препинания после выпавшей метки
    let mut collapsed = String::with_capacity(out.len());
    let mut prev_space = true;
    for ch in out.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                collapsed.push(' ');
            }
            prev_space = true;
        } else {
            if matches!(ch, '.' | ',' | '!' | '?' | ';' | ':') && collapsed.ends_with(' ') && had {
                collapsed.pop();
            }
            collapsed.push(ch);
            prev_space = false;
        }
    }
    Cleaned { text: collapsed.trim().to_string(), had_special: had }
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !(c.is_alphabetic() || c == '\'' || c == '’' || c == '-' || c.is_numeric()))
        .map(|w| w.trim_matches(|c: char| c == '\'' || c == '’' || c == '-').to_string())
        .filter(|w| !w.is_empty())
        .collect()
}

/// Число слов реплики.
pub fn word_count(text: &str) -> usize {
    words(text).len()
}

fn is_cyrillic(c: char) -> bool {
    ('\u{0400}'..='\u{052F}').contains(&c)
}

fn is_latin(c: char) -> bool {
    c.is_alphabetic() && (c.is_ascii_alphabetic() || ('\u{00C0}'..='\u{024F}').contains(&c))
}

/// Определяет язык текста реплики по письменности и служебным словам.
pub fn detect_lang(text: &str) -> Lang {
    let ws = words(text);
    let letters: Vec<char> = text.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.is_empty() {
        return Lang::Other;
    }
    let cyr_words = ws.iter().filter(|w| w.chars().any(is_cyrillic)).count();
    if cyr_words > 0 && (cyr_words as f32 / ws.len().max(1) as f32) >= 0.34 {
        return Lang::Ru;
    }
    let latin = letters.iter().filter(|c| is_latin(**c)).count();
    let cyr = letters.iter().filter(|c| is_cyrillic(**c)).count();
    if cyr > latin {
        return Lang::Ru;
    }
    if latin * 2 < letters.len() {
        return Lang::Other;
    }
    let lower = text.to_lowercase();
    let low_words: Vec<String> = words(&lower);
    let pl_letters = lower.chars().any(|c| PL_LETTERS.contains(&c));
    let pl_set: HashSet<&str> = PL_STOP.iter().copied().collect();
    let en_set: HashSet<&str> = EN_STOP.iter().copied().collect();
    let n = low_words.len().max(1) as f32;
    let pl_hits = low_words.iter().filter(|w| pl_set.contains(w.as_str()) && !en_set.contains(w.as_str())).count();
    let en_hits = low_words.iter().filter(|w| en_set.contains(w.as_str())).count();
    if pl_letters || (pl_hits > 0 && pl_hits >= en_hits) {
        return Lang::Pl;
    }
    if (en_hits as f32 / n) >= EN_STOP_RATIO {
        return Lang::En;
    }
    Lang::LatinOther
}

/// Реплика целиком из коротких ответов (русских или английских), без смысловой нагрузки.
fn is_short_ack(words: &[String]) -> bool {
    !words.is_empty()
        && words.iter().all(|w| {
            let l = w.to_lowercase();
            RU_SHORT_OK.contains(&l.as_str()) || EN_SHORT_OK.contains(&l.as_str())
        })
}

/// Все буквы латиницы без диакритики (a-z): так пишется английский, а не португальский или испанский.
fn plain_latin(text: &str) -> bool {
    text.chars().filter(|c| c.is_alphabetic()).all(|c| c.is_ascii_alphabetic())
}

/// Слово похоже на аббревиатуру или имя собственное: `PR`, `API`, `GitHub`, `iOS`.
fn looks_like_term(w: &str) -> bool {
    let letters: Vec<char> = w.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() < 2 || !letters.iter().all(|c| is_latin(*c)) {
        return false;
    }
    let upper = letters.iter().filter(|c| c.is_uppercase()).count();
    // PR, API, SaaS (две заглавных и больше), iOS; «Scour» (одна заглавная в начале) не термин
    upper >= 2
}

/// Фразы, которые Whisper дописывает на тишине и музыке (следы обучающих субтитров).
/// Реплика целиком из такой фразы не текст встречи.
const HALLUCINATIONS: &[&str] = &[
    "субтитры сделал",
    "субтитры создавал",
    "субтитры подогнал",
    "редактор субтитров",
    "корректор",
    "продолжение следует",
    "спасибо за просмотр",
    "подписывайтесь на канал",
    "thanks for watching",
    "thank you for watching",
    "subtitles by",
    "dimatorzok",
];

/// Реплика состоит из известной «галлюцинации» второго распознавания.
pub fn is_known_hallucination(text: &str) -> bool {
    let low = text.to_lowercase();
    HALLUCINATIONS.iter().any(|h| low.contains(h)) && word_count(&low) <= 12
}

/// Множество слов из словаря «Частые слова» в нижнем регистре.
pub fn dictionary_set(dictionary: &[String]) -> HashSet<String> {
    dictionary
        .iter()
        .flat_map(|w| words(w))
        .map(|w| w.to_lowercase())
        .collect()
}

/// Почему реплику стоит распознать второй раз (чистовик гибрида).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    /// Язык вне языков встречи.
    Language,
    /// В реплике была служебная метка.
    SpecialToken,
    /// Одно-три слова, не похожие на настоящий короткий ответ.
    ShortNonsense,
    /// Движок сам сомневается (если даёт уверенность).
    LowConfidence,
}

/// Вердикт по реплике.
#[derive(Debug, Clone, PartialEq)]
pub struct Verdict {
    pub text: String,
    pub lang: Lang,
    pub words: usize,
    /// Показывать как текст встречи.
    pub keep: bool,
    pub reasons: Vec<Reason>,
}

/// Проверка реплики: очистка, язык, решение «показывать или нет», причины подозрения.
///
/// Решение `keep` (в текст встречи) и список `reasons` (стоит перераспознать) независимы:
/// короткая «бессмыслица» остаётся в тексте (при сомнении данные сохраняются), но
/// попадает в второй проход; а реплика на польском не показывается и тоже идёт во второй проход,
/// чтобы Whisper с языком встречи мог вернуть настоящий текст на её месте.
pub fn check(raw: &str, meeting: &MeetingLang, dictionary: &HashSet<String>, confidence: Option<f32>) -> Verdict {
    let cleaned = strip_special(raw);
    let text = cleaned.text;
    let ws = words(&text);
    let lang = detect_lang(&text);
    let n = ws.len();
    let mut reasons = Vec::new();
    let mut keep = !text.is_empty();

    if cleaned.had_special {
        reasons.push(Reason::SpecialToken);
    }

    if keep && meeting.filters() {
        let allowed = match (meeting, lang) {
            // «Русский и английский»: оба языка встречи, английская фраза любой длины
            (MeetingLang::RuEn, Lang::Ru | Lang::En) => true,
            // Латиница без узнанного языка: английская, если без диакритики (ã, ç, é дают
            // португальский и испанский), иначе как в русской встрече: словарь, аббревиатуры, ответы
            (MeetingLang::RuEn, Lang::LatinOther) => {
                plain_latin(&text)
                    || is_short_ack(&ws)
                    || ws.iter().all(|w| dictionary.contains(&w.to_lowercase()) || looks_like_term(w))
            }
            (MeetingLang::RuMixed, Lang::Ru) => true,
            (MeetingLang::En, Lang::En) => true,
            // Английская реплика в русской встрече: остаётся, если это фраза целиком
            (MeetingLang::RuMixed, Lang::En) => n >= EN_KEEP_MIN_WORDS || is_short_ack(&ws),
            // Латиница без узнанного языка: только слова из словаря, аббревиатуры и короткие ответы
            (_, Lang::LatinOther) => {
                is_short_ack(&ws)
                    || ws.iter().all(|w| dictionary.contains(&w.to_lowercase()) || looks_like_term(w))
            }
            // Английский в английской встрече и русский в английской: кириллица в «English» встрече
            // не отбрасывается по языку (двуязычная речь), остаётся
            (MeetingLang::En, Lang::Ru) => true,
            _ => false,
        };
        if !allowed {
            keep = false;
            reasons.push(Reason::Language);
        }
    }

    if !text.is_empty() && n <= SHORT_WORDS && !is_short_ack(&ws) && lang != Lang::Other {
        let all_dict = ws.iter().all(|w| dictionary.contains(&w.to_lowercase()) || looks_like_term(w));
        if !all_dict && !reasons.contains(&Reason::Language) {
            reasons.push(Reason::ShortNonsense);
        }
    }
    if let Some(c) = confidence {
        if c < LOW_CONFIDENCE && !text.is_empty() {
            reasons.push(Reason::LowConfidence);
        }
    }
    Verdict { text, lang, words: n, keep, reasons }
}

/// Язык и «Частые слова», с которыми идёт распознавание. Изменение во время записи не
/// применяется сразу, а ждёт начала следующей записи: идущая запись остаётся с тем,
/// с чем началась. Чистая логика; живое хранилище в `lib.rs`.
#[derive(Debug, Clone)]
pub struct RecognitionPrefs {
    language: String,
    vocabulary: Vec<String>,
    pending_language: Option<String>,
    pending_vocabulary: Option<Vec<String>>,
}

impl RecognitionPrefs {
    /// До первой синхронизации с интерфейсом: язык «определять и переводить», слов нет
    /// (как было у ядра оригинала).
    pub fn new() -> Self {
        RecognitionPrefs {
            language: "auto-translate".to_string(),
            vocabulary: Vec::new(),
            pending_language: None,
            pending_vocabulary: None,
        }
    }

    /// `recording`: запись идёт. Тогда значение откладывается.
    pub fn set_language(&mut self, language: String, recording: bool) {
        if recording {
            self.pending_language = Some(language);
        } else {
            self.language = language;
            self.pending_language = None;
        }
    }

    pub fn set_vocabulary(&mut self, words: Vec<String>, recording: bool) {
        if recording {
            self.pending_vocabulary = Some(words);
        } else {
            self.vocabulary = words;
            self.pending_vocabulary = None;
        }
    }

    /// Начало новой записи: отложенное становится действующим.
    pub fn begin_recording(&mut self) {
        if let Some(l) = self.pending_language.take() {
            self.language = l;
        }
        if let Some(v) = self.pending_vocabulary.take() {
            self.vocabulary = v;
        }
    }

    /// Для идущей записи: то, с чем она началась.
    pub fn language_live(&self) -> String {
        self.language.clone()
    }

    pub fn vocabulary_live(&self) -> Vec<String> {
        self.vocabulary.clone()
    }

    /// Для задач не от записи («Распознать заново», импорт): настройка на сейчас, с отложенной правкой.
    pub fn language_now(&self) -> String {
        self.pending_language.clone().unwrap_or_else(|| self.language.clone())
    }

    pub fn vocabulary_now(&self) -> Vec<String> {
        self.pending_vocabulary.clone().unwrap_or_else(|| self.vocabulary.clone())
    }
}

/// Итог чистки реплики перед тем, как она станет текстом встречи.
#[derive(Debug, Clone, PartialEq)]
pub struct Finalized {
    /// Текст встречи; пусто: реплику показывать не нужно.
    pub text: String,
    /// Отброшена потому, что язык вне языков встречи или это «галлюцинация» распознавания.
    pub dropped: bool,
    /// Реплика осталась, но стоит её перераспознать (короткая, были метки).
    pub suspicious: bool,
}

/// Всё, что делается с текстом реплики между движком и текстом встречи: метки, язык,
/// «галлюцинации», написание слов словаря. Один вход для живой записи, «Распознать заново»
/// и импорта. В журнал идёт только причина и число слов, текст реплики не пишется.
pub fn finalize_text(raw: &str, meeting: &MeetingLang, dictionary: &[String], confidence: Option<f32>) -> Finalized {
    if raw.trim().is_empty() {
        return Finalized { text: String::new(), dropped: false, suspicious: false };
    }
    let dict = dictionary_set(dictionary);
    let v = check(raw, meeting, &dict, confidence);
    if v.text.is_empty() {
        log::info!("[shade] реплика из одних служебных меток отброшена");
        return Finalized { text: String::new(), dropped: true, suspicious: false };
    }
    if is_known_hallucination(&v.text) {
        log::info!("[shade] реплика-галлюцинация отброшена ({} слов)", v.words);
        return Finalized { text: String::new(), dropped: true, suspicious: false };
    }
    if !v.keep {
        log::info!("[shade] реплика вне языка встречи отброшена: язык {:?}, слов {}", v.lang, v.words);
        return Finalized { text: String::new(), dropped: true, suspicious: false };
    }
    Finalized { text: apply_dictionary_case(&v.text, dictionary), dropped: false, suspicious: !v.reasons.is_empty() }
}

/// Живая запись: язык и слова, действующие для идущей записи. `english`: в реплике есть английские
/// фразы, подтверждённые определителем (`tinyasr_engine/english.rs`).
pub fn finalize_live(raw: &str, confidence: Option<f32>, english: bool) -> Finalized {
    let meeting = MeetingLang::from_pref(crate::get_language_preference_internal().as_deref()).hearing(english);
    finalize_text(raw, &meeting, &crate::get_vocabulary_internal(), confidence)
}

/// Пакетные задачи («Распознать заново», импорт): язык и слова по настройке на сейчас.
/// `language`: язык, который задан задаче явно, иначе настройка.
pub fn finalize_batch(raw: &str, language: Option<&str>, confidence: Option<f32>, english: bool) -> Finalized {
    let pref = language.map(|l| l.to_string()).or_else(crate::get_language_setting_now);
    let meeting = MeetingLang::from_pref(pref.as_deref()).hearing(english);
    finalize_text(raw, &meeting, &crate::get_vocabulary_setting_now(), confidence)
}

/// Приводит написание слов из словаря к виду из словаря: «figma» → «Figma», «github» → «GitHub».
/// Только латиница и только целые слова, остальной текст не трогается.
pub fn apply_dictionary_case(text: &str, dictionary: &[String]) -> String {
    let terms: Vec<String> = dictionary
        .iter()
        .flat_map(|t| words(t))
        .filter(|w| w.chars().all(|c| is_latin(c) || c.is_numeric() || c == '-'))
        .collect();
    if terms.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut String| {
        if cur.is_empty() {
            return;
        }
        let low = cur.to_lowercase();
        match terms.iter().find(|t| t.to_lowercase() == low) {
            Some(t) => out.push_str(t),
            None => out.push_str(cur),
        }
        cur.clear();
    };
    for ch in text.chars() {
        if is_latin(ch) || ch.is_numeric() || ch == '-' {
            cur.push(ch);
        } else {
            flush(&mut cur, &mut out);
            out.push(ch);
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Подсказка Whisper (`initial_prompt`): словарь через запятую в начале связной русской фразы.
/// Пусто, если словаря нет: пустая подсказка не передаётся (её отсутствие не вредит).
/// Лимит whisper.cpp на подсказку около 224 токенов, режем по словам с запасом.
pub fn build_initial_prompt(dictionary: &[String], meeting: &MeetingLang) -> Option<String> {
    let terms: Vec<&str> = dictionary.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).collect();
    let mut joined = String::new();
    for t in terms {
        if joined.chars().count() + t.chars().count() + 2 > 480 {
            break;
        }
        if !joined.is_empty() {
            joined.push_str(", ");
        }
        joined.push_str(t);
    }
    if joined.is_empty() {
        return None;
    }
    Some(match meeting {
        MeetingLang::En => format!("Meeting notes. Terms: {}.", joined),
        _ => format!("Рабочая встреча. Термины: {}.", joined),
    })
}

/// Подсказка для куска «Русского и английского», когда язык куска уже выбран. Английский кусок:
/// английская фраза и только термины без кириллицы (кириллица в подсказке тянет Whisper писать
/// английскую речь русскими буквами). Русский: русская фраза и весь словарь, как у `ru`.
pub fn chunk_prompt(dictionary: &[String], chunk_lang: &str) -> Option<String> {
    if chunk_lang == "en" {
        let latin: Vec<String> = dictionary.iter().filter(|t| !t.chars().any(is_cyrillic)).cloned().collect();
        build_initial_prompt(&latin, &MeetingLang::En)
    } else {
        build_initial_prompt(dictionary, &MeetingLang::RuMixed)
    }
}

/// Разбор поля «Частые слова»: через запятую, точку с запятой и перевод строки.
pub fn parse_dictionary(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw.split(|c| c == ',' || c == ';' || c == '\n')
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && t.chars().count() <= 60)
        .filter(|t| seen.insert(t.to_lowercase()))
        .take(80)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dict(words: &[&str]) -> HashSet<String> {
        dictionary_set(&words.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    fn ru() -> MeetingLang {
        MeetingLang::RuMixed
    }

    // Случай «<unk>» в начале, в середине и в конце слова, и отдельным словом
    #[test]
    fn unk_at_start_middle_end_and_alone() {
        assert_eq!(strip_special("<unk>ешь это").text, "ешь это");
        assert_eq!(strip_special("Вс<unk>ё готово").text, "Всё готово");
        assert_eq!(strip_special("Вс<unk>").text, "Вс");
        assert_eq!(strip_special("давай <unk> сделаем").text, "давай сделаем");
        assert_eq!(strip_special("<unk>").text, "");
        assert!(strip_special("Вс<unk>").had_special);
        assert!(!strip_special("Всё").had_special);
        assert_eq!(strip_special("слово <UNK>, дальше").text, "слово, дальше");
        assert_eq!(strip_special("a<unk><unk>b").text, "ab");
    }

    #[test]
    fn unk_never_survives_check() {
        let v = check("Вс<unk>ё <unk> готово <unk>", &ru(), &dict(&[]), None);
        assert!(!v.text.contains("unk"));
        assert!(v.reasons.contains(&Reason::SpecialToken));
        assert!(v.keep);
    }

    // Случай «да» / «угу»: короткий настоящий ответ остаётся и не подозрителен
    #[test]
    fn short_replies_stay_and_are_not_suspicious() {
        for s in ["Да.", "угу", "Угу, да", "Ага", "Ну да", "Ок"] {
            let v = check(s, &ru(), &dict(&[]), None);
            assert!(v.keep, "{s}");
            assert!(v.reasons.is_empty(), "{s}: {:?}", v.reasons);
        }
    }

    // Случай «бессмыслица из 1-3 слов»: остаётся (данные сохраняются), но идёт на второй проход
    #[test]
    fn short_nonsense_is_kept_but_suspicious() {
        let v = check("Дворец шейх", &ru(), &dict(&[]), None);
        assert!(v.keep);
        assert!(v.reasons.contains(&Reason::ShortNonsense));
    }

    // Случай «польская реплика»
    #[test]
    fn polish_is_dropped_in_russian_meeting() {
        let v = check("Dwijm się dań", &ru(), &dict(&[]), None);
        assert_eq!(v.lang, Lang::Pl);
        assert!(!v.keep);
        assert!(v.reasons.contains(&Reason::Language));
        let v2 = check("Dziękuję bardzo za uwagę", &ru(), &dict(&[]), None);
        assert!(!v2.keep);
    }

    // Случай «реплика целиком на английском во встрече с языком Русский (с английскими словами)»
    #[test]
    fn english_only_replica_in_russian_meeting() {
        // Обрывок: не показываем
        assert!(!check("What is it?", &ru(), &dict(&[]), None).keep);
        assert!(!check("Scour", &ru(), &dict(&[]), None).keep);
        // Фраза целиком (6 слов и больше при узнанном английском): оставляем
        let long = check("I'm going to practice it every single day", &ru(), &dict(&[]), None);
        assert_eq!(long.lang, Lang::En);
        assert!(long.keep);
        // Пять слов уже подозрительны: не оставляем (граница EN_KEEP_MIN_WORDS)
        assert!(!check("I'm going to practice it", &ru(), &dict(&[]), None).keep);
    }

    // Случай «англицизм внутри фразы»
    #[test]
    fn anglicism_inside_russian_phrase_is_kept() {
        for s in [
            "Сделай пуш и открой PR до обеда",
            "Макет в Figma обновили, нужен бизнес-эффект",
            "Давай в Slack напишем",
        ] {
            let v = check(s, &ru(), &dict(&[]), None);
            assert_eq!(v.lang, Lang::Ru, "{s}");
            assert!(v.keep, "{s}");
        }
    }

    #[test]
    fn latin_terms_from_dictionary_and_acronyms_survive() {
        assert!(check("Figma", &ru(), &dict(&["Figma"]), None).keep);
        assert!(check("PR", &ru(), &dict(&[]), None).keep);
        assert!(!check("Figma", &ru(), &dict(&[]), None).keep);
        assert!(check("ok", &ru(), &dict(&[]), None).keep);
    }

    #[test]
    fn auto_language_filters_nothing() {
        let v = check("Dwijm się dań", &MeetingLang::Auto, &dict(&[]), None);
        assert!(v.keep);
        let v = check("Scour", &MeetingLang::from_pref(Some("de")), &dict(&[]), None);
        assert!(v.keep);
    }

    #[test]
    fn english_meeting_keeps_english_drops_polish() {
        let en = MeetingLang::En;
        assert!(check("What is it?", &en, &dict(&[]), None).keep);
        assert!(check("Это нормально, давай продолжим", &en, &dict(&[]), None).keep);
        assert!(!check("Dziękuję bardzo", &en, &dict(&[]), None).keep);
    }

    #[test]
    fn low_confidence_is_suspicious_only_when_engine_gives_it() {
        let v = check("нормальная длинная фраза про планы на неделю", &ru(), &dict(&[]), Some(0.2));
        assert!(v.reasons.contains(&Reason::LowConfidence));
        let v = check("нормальная длинная фраза про планы на неделю", &ru(), &dict(&[]), None);
        assert!(v.reasons.is_empty());
    }

    #[test]
    fn pref_codes_map_to_policy() {
        assert_eq!(MeetingLang::from_pref(Some("ru")), MeetingLang::RuMixed);
        assert_eq!(MeetingLang::from_pref(Some("en")), MeetingLang::En);
        assert_eq!(MeetingLang::from_pref(Some("auto")), MeetingLang::Auto);
        assert_eq!(MeetingLang::from_pref(Some("auto-translate")), MeetingLang::Auto);
        assert_eq!(MeetingLang::from_pref(None), MeetingLang::Auto);
        assert_eq!(MeetingLang::RuMixed.whisper_code().as_deref(), Some("ru"));
        assert_eq!(MeetingLang::Auto.whisper_code(), None);
    }

    // «Русский и английский»: новое значение, прежние не меняются
    #[test]
    fn ru_en_code_maps_to_its_own_policy_and_never_reaches_whisper_as_is() {
        assert_eq!(MeetingLang::from_pref(Some(RU_EN)), MeetingLang::RuEn);
        assert_eq!(MeetingLang::from_pref(Some(" RU-EN ")), MeetingLang::RuEn);
        assert!(MeetingLang::RuEn.filters());
        assert_eq!(WhisperLang::from_pref(Some(RU_EN)), WhisperLang::RuEn);
        assert_eq!(WhisperLang::from_pref(Some("ru")), WhisperLang::Fixed("ru".into()));
        assert_eq!(WhisperLang::from_pref(Some("de")), WhisperLang::Fixed("de".into()));
        assert_eq!(WhisperLang::from_pref(Some("auto")), WhisperLang::Auto);
        assert_eq!(WhisperLang::from_pref(None), WhisperLang::Auto);
        assert_eq!(WhisperLang::from_pref(Some("auto-translate")), WhisperLang::AutoTranslate);
        use crate::whisper_engine::whisper_engine::whisper_lang_params;
        assert_eq!(whisper_lang_params(&WhisperLang::RuEn, Some("en")), (Some("en"), false));
        // Язык части не выбран (не должно случаться): русский, а не «ru-en»
        assert_eq!(whisper_lang_params(&WhisperLang::RuEn, None), (Some("ru"), false));
        assert_eq!(whisper_lang_params(&WhisperLang::AutoTranslate, None), (None, true));
    }

    #[test]
    fn ru_en_picks_the_larger_of_two_and_russian_on_doubt() {
        assert_eq!(pick_ru_en(0.9, 0.05), "ru");
        assert_eq!(pick_ru_en(0.01, 0.98), "en");
        assert_eq!(pick_ru_en(0.3, 0.3), "ru");
        assert_eq!(pick_ru_en(f32::NAN, 0.5), "ru");
        assert_eq!(pick_ru_en(0.5, f32::NAN), "ru");
        assert_eq!(pick_ru_en(f32::NAN, f32::NAN), "ru");
    }

    // PR Б, случай 1: язык части. Без опоры английский только с запасом и на части от секунды; при
    // сомнении русский. С опорой (урок) как до PR Б
    #[test]
    fn ru_en_choice_needs_margin_and_length() {
        // Уверенно английская часть
        assert_eq!(choose_ru_en(0.05, 0.9, false, 2_000), "en");
        // Доля en 0,79 (ниже запаса): русский, хотя en больше ru
        assert_eq!(choose_ru_en(0.21, 0.79, false, 2_000), "ru");
        // Часть короче секунды: русский
        assert_eq!(choose_ru_en(0.05, 0.9, false, EN_MIN_PART_MS - 1), "ru");
        // Доля en 0,9, но сама вероятность en 0,30 (вероятность размазана по другим языкам): русский
        assert_eq!(choose_ru_en(0.034, 0.30, false, 2_000), "ru");
        assert_eq!(choose_ru_en(0.01, EN_MIN_P, false, 2_000), "en");
        // Свежая опора английского (урок): больший из двух, длина не важна
        assert_eq!(choose_ru_en(0.30, 0.45, true, 2_000), "en");
        assert_eq!(choose_ru_en(0.45, 0.30, true, 2_000), "ru");
        assert_eq!(choose_ru_en(0.05, 0.9, true, 500), "en");
        // Не числа и нули: русский
        assert_eq!(choose_ru_en(f32::NAN, 0.9, false, 2_000), "ru");
        assert_eq!(choose_ru_en(0.0, 0.0, false, 2_000), "ru");
        assert_eq!(choose_ru_en(0.0, 0.0, true, 2_000), "ru");
    }

    // PR Б, случай 2: короткая английская реплика остаётся, если Whisper и по-русски пишет её
    // латиницей; русский вариант кириллицей значит русскую речь (фразы придуманы)
    #[test]
    fn short_english_stays_when_russian_decode_is_latin() {
        // Русский вариант кириллицей: русская речь, берётся русский текст
        assert!(!keep_short_english("Open the second page", Some("Откройте вторую страницу")));
        // Русский вариант латиницей: английская речь
        assert!(keep_short_english("Open the second page", Some("Open the second page.")));
        // Смесь: решает большинство букв
        assert!(keep_short_english("Open the file please", Some("Open the file, пожалуйста")));
        assert!(!keep_short_english("Open the page", Some("Открой page")));
        // Одно слово английским не остаётся
        assert!(!keep_short_english("Okay.", Some("Okay.")));
        // Русский вариант не распознался, пустой или без букв: английский остаётся
        assert!(keep_short_english("good morning everyone", None));
        assert!(keep_short_english("good morning everyone", Some("")));
        assert!(keep_short_english("good morning everyone", Some("10, 20.")));
        assert_eq!(latin_share("Ёж and"), Some(0.6));
    }

    // PR Б, случай 3а: опора английского (фраза от 7 слов) держится 20 кусков и 5 минут
    #[test]
    fn english_context_lasts_twenty_pieces_and_five_minutes() {
        let t0 = std::time::Instant::now();
        let mut c = EnglishContext::default();
        assert!(!c.next_piece(t0), "без опоры");
        c.note_run("en", "Open the second page", t0);
        assert!(!c.next_piece(t0), "короткая фраза не опора");
        c.note_run("ru", "Откройте, пожалуйста, вторую страницу учебника сейчас", t0);
        assert!(!c.next_piece(t0), "русская фраза не опора");
        c.note_run("en", "I have been living here for ten years", t0);
        for i in 1..=EN_CONTEXT_PIECES {
            assert!(c.next_piece(t0 + std::time::Duration::from_secs(i as u64)), "кусок {i} после опоры");
        }
        assert!(!c.next_piece(t0), "21-й кусок после опоры");
        let mut c = EnglishContext::default();
        c.next_piece(t0);
        c.note_run("en", "I have been living here for ten years", t0);
        assert!(!c.next_piece(t0 + EN_CONTEXT_MAX_AGE + std::time::Duration::from_secs(1)), "опора старше 5 минут");
    }

    // PR Б, случай 3: второе мнение только у английского отрезка короче 7 слов
    #[test]
    fn russian_opinion_for_short_english() {
        assert!(needs_russian_opinion("Open the second page"));
        assert!(needs_russian_opinion("we will open the second page"));
        assert!(!needs_russian_opinion("I have been living here for ten years"));
        assert!(!needs_russian_opinion("  "));
    }

    // PR Б, случай 4: тишина и неуверенный текст до записи в базу; при сомнении текст остаётся
    #[test]
    fn silence_and_unsure_text_are_left_out_doubt_keeps_text() {
        // VAD не слышит речи, текст короткий: выдумка на паузе
        assert_eq!(part_fate(Some(0), Some(0.99), "Thank you."), PartFate::Silence);
        // VAD не слышит, но фраза длинная: остаётся (тихая речь)
        assert_eq!(part_fate(Some(100), Some(0.9), "давай вернёмся к плану и посмотрим сроки ещё раз"), PartFate::Keep);
        // VAD не сработал: не отбрасываем
        assert_eq!(part_fate(None, Some(0.9), "Thank you."), PartFate::Keep);
        // Whisper не уверен: не текст встречи
        assert_eq!(part_fate(Some(2_000), Some(UNSURE_P - 0.01), "что-то невнятное"), PartFate::Unsure);
        // Уверенность неизвестна: остаётся
        assert_eq!(part_fate(Some(2_000), None, "нормальная фраза"), PartFate::Keep);
        // Пусто: решать нечего
        assert_eq!(part_fate(Some(0), Some(0.1), ""), PartFate::Keep);
    }

    // Чистка в «Русском и английском» включена для обоих языков
    #[test]
    fn ru_en_cleaning_keeps_both_languages_and_drops_the_rest() {
        let m = MeetingLang::RuEn;
        // Русская и английская реплики любой длины остаются (в «ru» короткая английская ушла бы)
        assert!(check("Повторяйте за мной", &m, &dict(&[]), None).keep);
        assert!(check("What is it?", &m, &dict(&[]), None).keep);
        assert!(check("Good morning", &m, &dict(&[]), None).keep);
        // Польский, португальский, другие письменности не попадают
        assert!(!check("Dwijm się dań", &m, &dict(&[]), None).keep);
        assert!(!check("Obrigado pela atenção", &m, &dict(&[]), None).keep);
        assert!(!check("Muchas gracias, señor", &m, &dict(&[]), None).keep);
        assert!(!check("谢谢大家", &m, &dict(&[]), None).keep);
        // Латиница с диакритикой из словаря остаётся
        assert!(check("Café", &m, &dict(&["Café"]), None).keep);
        // Метки и галлюцинации как у других языков
        assert_eq!(finalize_text("Вс<unk>ё готово", &m, &[], None).text, "Всё готово");
        assert!(finalize_text("Продолжение следует...", &m, &[], None).dropped);
        assert!(finalize_text("Субтитры сделал DimaTorzok", &m, &[], None).dropped);
        // В «Определять сам» чистки по языку нет: польский оставался (повод задачи)
        assert!(check("Dwijm się dań", &MeetingLang::Auto, &dict(&[]), None).keep);
    }

    // Подсказка «Частых слов» под язык куска, словарь с латиницей и кириллицей
    #[test]
    fn ru_en_prompt_follows_the_language_of_the_piece() {
        let d: Vec<String> = ["Present Perfect", "Ольга Сергеевна", "Zoom"].iter().map(|s| s.to_string()).collect();
        assert_eq!(chunk_prompt(&d, "en").as_deref(), Some("Meeting notes. Terms: Present Perfect, Zoom."));
        assert_eq!(chunk_prompt(&d, "ru").as_deref(), Some("Рабочая встреча. Термины: Present Perfect, Ольга Сергеевна, Zoom."));
        // Только кириллица в словаре: английскому куску подсказки нет
        let only_ru: Vec<String> = vec!["Ольга Сергеевна".into()];
        assert_eq!(chunk_prompt(&only_ru, "en"), None);
        assert_eq!(chunk_prompt(&[], "ru"), None);
        // Написание слов словаря после распознавания: «present perfect» → «Present Perfect»
        assert_eq!(finalize_text("Let's practice the present perfect", &MeetingLang::RuEn, &d, None).text, "Let's practice the Present Perfect");
    }

    // Смена языка и слов во время записи: идущая запись как была, со следующей встречи новое
    #[test]
    fn language_and_words_change_applies_from_next_meeting() {
        let mut p = RecognitionPrefs::new();
        p.set_language("ru".into(), false);
        p.set_vocabulary(vec!["Figma".into()], false);
        p.begin_recording();
        // идёт запись: меняют язык и слова
        p.set_language("en".into(), true);
        p.set_vocabulary(vec!["Slack".into()], true);
        assert_eq!(p.language_live(), "ru");
        assert_eq!(p.vocabulary_live(), vec!["Figma"]);
        // «Распознать заново» в это время видит новое
        assert_eq!(p.language_now(), "en");
        assert_eq!(p.vocabulary_now(), vec!["Slack"]);
        // следующая запись начинается с новым
        p.begin_recording();
        assert_eq!(p.language_live(), "en");
        assert_eq!(p.vocabulary_live(), vec!["Slack"]);
        // без записи значение применяется сразу и снимает отложенное
        p.set_language("auto".into(), true);
        p.set_language("ru".into(), false);
        p.begin_recording();
        assert_eq!(p.language_live(), "ru");
    }

    #[test]
    fn known_hallucinations_are_recognized() {
        assert!(is_known_hallucination("Продолжение следует..."));
        assert!(is_known_hallucination("Субтитры сделал DimaTorzok"));
        assert!(!is_known_hallucination("Давай продолжим, это следует сделать завтра"));
    }

    #[test]
    fn dictionary_case_and_prompt() {
        let d = vec!["Figma".to_string(), "GitHub".to_string(), "бизнес-эффект".to_string()];
        assert_eq!(apply_dictionary_case("открой figma и github.", &d), "открой Figma и GitHub.");
        assert_eq!(apply_dictionary_case("фигма", &d), "фигма");
        let p = build_initial_prompt(&d, &ru()).unwrap();
        assert!(p.contains("Figma, GitHub, бизнес-эффект"));
        assert!(build_initial_prompt(&[], &ru()).is_none());
        assert_eq!(parse_dictionary(" Figma, github ;\n Figma, , Slack"), vec!["Figma", "github", "Slack"]);
    }
}
