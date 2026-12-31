//! Диагностика Shade: журнал установленной сборки в файл и версия macOS для отзыва.
//!
//! Журнал: `~/Library/Logs/<identifier>/shade.log` (папка журналов приложения в macOS), уровень
//! info и выше. Ротация по размеру: больше `MAX_BYTES` - файл становится `shade.1.log`, прежний
//! `shade.1.log` становится `shade.2.log`, `shade.2.log` удаляется; всего не больше трёх файлов.
//! В консоль (stderr) пишется то же, что раньше писал env_logger.
//!
//! Без текста встреч: в файл идут только записи Shade (`app_lib::*`) и предупреждения и ошибки
//! библиотек. Путь сокращается до имени файла, потому что папка записи названа по встрече
//! (`audio_processing.rs`, `sanitize_filename`), а имя файла, который выбрал человек, не пишется.
//! Из текстов ошибок убирается цитата: serde показывает строку, которую не разобрал, а провайдер
//! итогов может повторить запрос. Вызовы журнала в коде пишут длины и id вместо текста и названий;
//! за этим следит `shade_diag_guard.rs` (сканирует исходники, идёт в CI).
//!
//! До 31.12.2026 текст в журнал попадал, поэтому прежние файлы один раз удаляются
//! (`purge_old_logs`). Таблица случаев: docs/isolation.md, раздел 29.

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use log::{Level, LevelFilter, Log, Metadata, Record};
use once_cell::sync::Lazy;
use regex::Regex;

/// Тот же `identifier`, что в tauri.conf.json (проверяет тест).
pub const APP_IDENTIFIER: &str = "com.aidbeisembin.shade";
pub const LOG_FILE: &str = "shade.log";
pub const MAX_BYTES: u64 = 1024 * 1024;
pub const KEEP_FILES: usize = 3;

/// Папка журналов приложения: та же, что `app.path().app_log_dir()` у Tauri на macOS.
pub fn log_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Logs").join(APP_IDENTIFIER))
}

pub fn log_path() -> Option<PathBuf> {
    log_dir().map(|d| d.join(LOG_FILE))
}

// В названии встречи бывают пробелы и апострофы («Bob's review»), поэтому путь идёт до конца строки.
// Раньше он кончается, только если открыт двойной кавычкой (`{:?}`): тогда до закрывающей, внутри
// которой кавычка экранирована. Текст после пути без кавычек тоже уходит, это цена приватности.
static ABS_PATH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(")?(?:/Users|/var/folders|/private|/Volumes)/[^\n]*"#).unwrap()
});
// Имена, которые дают сама Shade и файлы моделей. Файл человека («ACME_review.mp4») сюда не входит.
static FILE_NAME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^(?:[A-Za-z0-9_.+-]{1,64}\.(?:gguf|bin|onnx|sqlite|wasm)|(?:audio(?:_chunk_\d+)?|transcripts|metadata|title|vocab|config|shade(?:\.\d)?)\.(?:mp4|m4a|wav|mp3|webm|json|txt|log))$",
    )
    .unwrap()
});
// serde: `invalid type: string "текст", expected f64`. До последнего `, expected `: в самом тексте
// такая же запись возможна.
static SERDE_VALUE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)(invalid (?:type|value): string ).*(, expected )").unwrap());
// Ответ сервера после кода: `failed with status 400 Bad Request: {…}`. Код остаётся.
static SERVER_REPLY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)(failed with status \d{3}[^:\n]*: ).+").unwrap());

/// Строка для файла журнала: без цитат из ошибок и без папок и имён файлов, по которым видно встречу.
/// Путь становится `~/…/имя.расширение`, если имя своё (`FILE_NAME`), иначе `~/…`.
pub fn scrub(line: &str) -> String {
    let line = SERDE_VALUE.replace_all(line, "$1…$2");
    let line = SERVER_REPLY.replace_all(&line, "$1…");
    ABS_PATH.replace_all(&line, |caps: &regex::Captures| scrub_path(&caps[0], caps.get(1).is_some())).into_owned()
}

fn scrub_path(found: &str, quoted: bool) -> String {
    // В кавычках: до первой неэкранированной, остаток строки проверяется заново
    let (path, rest) = match quoted.then(|| closing_quote(&found[1..])).flatten() {
        Some(end) => (&found[1..=end], Some(&found[end + 2..])),
        None => (found, None),
    };
    let last = path.rsplit('/').next().unwrap_or("");
    let word = last.split_whitespace().next().unwrap_or("").trim_end_matches(['.', ',', ':', ';', '\'', ')']);
    let short = if FILE_NAME.is_match(word) { format!("~/…/{word}") } else { "~/…".to_string() };
    match rest {
        Some(rest) => format!("\"{short}\"{}", scrub(rest)),
        None if quoted => format!("\"{short}"),
        None => short,
    }
}

/// Место закрывающей кавычки в записи `{:?}`: `\"` внутри имени её не закрывает.
fn closing_quote(s: &str) -> Option<usize> {
    let mut escaped = false;
    for (i, c) in s.char_indices() {
        match c {
            '\\' if !escaped => escaped = true,
            '"' if !escaped => return Some(i),
            _ => escaped = false,
        }
    }
    None
}

/// Отметка в папке журналов: файлы, где был текст встреч, уже удалены.
const PURGED_MARK: &str = ".no-meeting-text";

fn numbered(dir: &Path, n: usize) -> PathBuf {
    if n == 0 { dir.join(LOG_FILE) } else { dir.join(format!("shade.{n}.log")) }
}

/// Один раз удаляет журналы прежних версий: в них текст реплик и названия встреч. Трогает только
/// свои файлы (`shade.log`, `shade.1.log`, `shade.2.log`), встречи и записи лежат в других папках.
/// `None`: уже сделано раньше. Файл не удалился - он обнуляется; не вышло и это - отметки нет,
/// следующий запуск повторит.
pub fn purge_old_logs(dir: &Path) -> std::io::Result<Option<usize>> {
    let mark = dir.join(PURGED_MARK);
    if mark.exists() {
        return Ok(None);
    }
    fs::create_dir_all(dir)?;
    let mut purged = 0;
    let mut failed = None;
    for path in (0..KEEP_FILES).map(|n| numbered(dir, n)).filter(|p| p.exists()) {
        match fs::remove_file(&path).or_else(|_| OpenOptions::new().write(true).truncate(true).open(&path).map(drop)) {
            Ok(()) => purged += 1,
            Err(e) => failed = Some(e),
        }
    }
    match failed {
        Some(e) => Err(e),
        None => fs::write(&mark, "").map(|()| Some(purged)),
    }
}

/// Файл журнала с ротацией по размеру.
pub struct RotatingFile {
    dir: PathBuf,
    file: Option<File>,
    size: u64,
}

impl RotatingFile {
    pub fn open(dir: &Path) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = dir.join(LOG_FILE);
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self { dir: dir.to_path_buf(), file: Some(file), size })
    }

    fn rotate(&mut self) -> std::io::Result<()> {
        self.file = None;
        let _ = fs::remove_file(numbered(&self.dir, KEEP_FILES - 1));
        for n in (0..KEEP_FILES - 1).rev() {
            let from = numbered(&self.dir, n);
            if from.exists() {
                fs::rename(&from, numbered(&self.dir, n + 1))?;
            }
        }
        self.file = Some(OpenOptions::new().create(true).append(true).open(numbered(&self.dir, 0))?);
        self.size = 0;
        Ok(())
    }

    pub fn write_line(&mut self, line: &str) -> std::io::Result<()> {
        if self.size + line.len() as u64 + 1 > MAX_BYTES && self.size > 0 {
            self.rotate()?;
        }
        if let Some(f) = self.file.as_mut() {
            f.write_all(line.as_bytes())?;
            f.write_all(b"\n")?;
            self.size += line.len() as u64 + 1;
        }
        Ok(())
    }
}

/// Записи, которые идут в файл: свои (app_lib) от info, чужие только предупреждения и ошибки.
pub fn goes_to_file(target: &str, level: Level) -> bool {
    if target.starts_with("app_lib") || target.starts_with("shade") {
        level <= Level::Info
    } else {
        level <= Level::Warn
    }
}

struct ShadeLogger {
    console: env_logger::Logger,
    file: Option<Mutex<RotatingFile>>,
}

impl Log for ShadeLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        self.console.enabled(metadata) || metadata.level() <= Level::Info
    }

    fn log(&self, record: &Record) {
        if self.console.matches(record) {
            self.console.log(record);
        }
        let Some(file) = &self.file else { return };
        if !goes_to_file(record.target(), record.level()) {
            return;
        }
        let line = format!(
            "{} {:<5} {} {}",
            chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"),
            record.level(),
            record.target().trim_start_matches("app_lib::"),
            scrub(&record.args().to_string())
        );
        if let Ok(mut f) = file.lock() {
            let _ = f.write_line(&line);
        }
    }

    fn flush(&self) {
        self.console.flush();
    }
}

/// Вместо `env_logger::init()`: консоль как раньше плюс файл журнала. Файл не открылся (нет
/// прав, диск): журнал только в консоль, приложение работает. Старые журналы с текстом встреч
/// удаляются до открытия файла; не вышло - запуск идёт дальше, попытка повторится в следующий раз.
pub fn init_logging() {
    let console = env_logger::Builder::from_default_env().build();
    let purged = log_dir().map(|dir| purge_old_logs(&dir));
    let file = log_dir().and_then(|dir| RotatingFile::open(&dir).ok()).map(Mutex::new);
    let logger = ShadeLogger { console, file };
    if log::set_boxed_logger(Box::new(logger)).is_ok() {
        log::set_max_level(LevelFilter::Info);
    }
    match purged {
        Some(Ok(Some(n))) if n > 0 => log::info!("[shade] журналы прежних версий удалены: {n}"),
        Some(Err(e)) => log::warn!("[shade] журналы прежних версий не удалены, повтор при следующем запуске: {e}"),
        _ => {}
    }
}

/// Версия macOS для отзыва и статистики: окно (WebKit) знает только замороженную 10.15.7.
#[tauri::command]
pub fn shade_system_info() -> serde_json::Value {
    serde_json::json!({ "macos": sysinfo::System::os_version() })
}

/// «Показать журнал» в «О программе»: файл журнала в Finder.
#[tauri::command]
pub fn shade_show_log() -> Result<(), String> {
    let path = log_path().ok_or("no HOME")?;
    if !path.exists() {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        File::create(&path).map_err(|e| e.to_string())?;
    }
    std::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    log::info!("Журнал открыт в Finder");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifier_matches_tauri_conf() {
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains(&format!("\"identifier\": \"{APP_IDENTIFIER}\"")));
    }

    #[test]
    fn scrub_drops_meeting_folders_and_home() {
        let line = "Saving transcript to: /Users/anna/Movies/Shade/Встреча с Олегом_2026-12-10_14-30/audio.mp4 done";
        assert_eq!(scrub(line), "Saving transcript to: ~/…/audio.mp4");
        assert_eq!(scrub("dir /Users/anna/Movies/Shade/Планёрка v2.3 релиз"), "dir ~/…");
        assert_eq!(scrub("dir /Users/anna/Movies/Shade/Планёрка_1"), "dir ~/…");
        assert_eq!(
            scrub("Model file not found: /Users/anna/Library/Application Support/com.aidbeisembin.shade/models/summary/Qwen3.5-4B-Q4_K_M.gguf. Please download the model 'qwen3.5:4b' first."),
            "Model file not found: ~/…/Qwen3.5-4B-Q4_K_M.gguf"
        );
        assert_eq!(scrub("tmp \"/var/folders/vd/x/T/.tmpA/audio.wav\" ok"), "tmp \"~/…/audio.wav\" ok");
        assert_eq!(scrub("no paths here"), "no paths here");
    }

    #[test]
    fn scrub_survives_quotes_in_meeting_names() {
        assert_eq!(scrub("saved: /Users/anna/Movies/Shade/Bob's review_2026/audio.mp4"), "saved: ~/…/audio.mp4");
        assert_eq!(scrub("open '/Users/anna/Movies/Shade/Bob's review': No such file"), "open '~/…");
        assert_eq!(scrub("from /Users/anna/Downloads/Разбор \"ACME\" итог.mp4"), "from ~/…");
        assert_eq!(scrub(r#"p: Some("/Users/anna/Разбор \"ACME\" итог.mp4"), ok: true"#), r#"p: Some("~/…"), ok: true"#);
        assert_eq!(
            scrub(r#"["/Users/anna/Bob's/audio.mp4", "/Volumes/Диск/Оля.mp4"] end"#),
            r#"["~/…/audio.mp4", "~/…"] end"#
        );
        assert_eq!(scrub("broken \"/Users/anna/Оля"), "broken \"~/…");
    }

    #[test]
    fn scrub_drops_names_of_files_the_person_chose() {
        assert_eq!(scrub("Starting import from /Users/anna/Downloads/ACME_layoffs.mp4"), "Starting import from ~/…");
        assert_eq!(scrub("Validating /Users/anna/plan-2027.txt"), "Validating ~/…");
        assert_eq!(scrub("/Users/anna/x/.checkpoints/audio_chunk_012.mp4"), "~/…/audio_chunk_012.mp4");
    }

    /// Настоящая ошибка serde цитирует значение: реплика не там, где ждали число.
    #[test]
    fn scrub_drops_text_quoted_by_errors() {
        let e = serde_json::from_value::<f64>(serde_json::json!("Увольняем \"Олега\", expected в марте")).unwrap_err();
        assert!(e.to_string().contains("Олега"));
        assert_eq!(scrub(&format!("Failed to parse: {e}")), "Failed to parse: invalid type: string …, expected f64");
        assert!(!scrub(&format!("Failed to parse: {e:?}")).contains("Олега"));
        assert_eq!(
            scrub("Processing failed for meeting_id m1: LLM API request failed with status 400 Bad Request: {\n \"message\": \"Увольняем Олега\"\n}"),
            "Processing failed for meeting_id m1: LLM API request failed with status 400 Bad Request: …"
        );
        assert_eq!(scrub("Download failed with status: 503"), "Download failed with status: 503");
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn old_logs_are_purged_once() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["shade.log", "shade.1.log", "shade.2.log", "другой.log"] {
            fs::write(dir.path().join(name), "Увольняем Олега").unwrap();
        }
        assert_eq!(purge_old_logs(dir.path()).unwrap(), Some(3));
        assert_eq!(file_names(dir.path()), vec![PURGED_MARK, "другой.log"]);
        // Второй запуск: свежий журнал остаётся
        RotatingFile::open(dir.path()).unwrap().write_line("свежая строка").unwrap();
        assert_eq!(purge_old_logs(dir.path()).unwrap(), None);
        assert_eq!(fs::read_to_string(dir.path().join(LOG_FILE)).unwrap(), "свежая строка\n");
    }

    #[test]
    fn purge_on_a_new_computer_only_leaves_a_mark() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("Library/Logs/x");
        assert_eq!(purge_old_logs(&logs).unwrap(), Some(0));
        assert_eq!(file_names(&logs), vec![PURGED_MARK]);
    }

    /// Папка не даёт удалить файл: он обнуляется, текста не остаётся. Отметка в такую папку не
    /// пишется, следующий запуск повторит.
    #[cfg(unix)]
    #[test]
    fn purge_empties_what_it_cannot_delete_and_retries() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(LOG_FILE), "Увольняем Олега").unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let first = purge_old_logs(dir.path());
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(first.is_err());
        assert_eq!(fs::read_to_string(dir.path().join(LOG_FILE)).unwrap(), "");
        assert_eq!(purge_old_logs(dir.path()).unwrap(), Some(1));
        assert_eq!(purge_old_logs(dir.path()).unwrap(), None);
    }

    /// Файл заперт целиком (вместо него папка): ошибка, отметки нет, остальные журналы удалены.
    #[test]
    fn purge_failure_leaves_no_mark() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(LOG_FILE)).unwrap();
        fs::write(dir.path().join("shade.1.log"), "Увольняем Олега").unwrap();
        assert!(purge_old_logs(dir.path()).is_err());
        assert_eq!(file_names(dir.path()), vec![LOG_FILE]);
    }

    #[test]
    fn rotation_keeps_three_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut f = RotatingFile::open(dir.path()).unwrap();
        let line = "x".repeat(1000);
        for _ in 0..(3 * 1100) {
            f.write_line(&line).unwrap();
        }
        let names = file_names(dir.path());
        assert_eq!(names, vec!["shade.1.log", "shade.2.log", "shade.log"]);
        for n in &names {
            assert!(fs::metadata(dir.path().join(n)).unwrap().len() <= MAX_BYTES);
        }
    }

    #[test]
    fn file_gets_own_info_and_foreign_warnings() {
        assert!(goes_to_file("app_lib::summary::service", Level::Info));
        assert!(!goes_to_file("app_lib::summary::service", Level::Debug));
        assert!(!goes_to_file("sqlx::query", Level::Info));
        assert!(goes_to_file("reqwest::connect", Level::Warn));
    }
}
