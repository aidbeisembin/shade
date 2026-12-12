//! Диагностика Shade: журнал установленной сборки в файл и версия macOS для отзыва.
//!
//! Журнал: `~/Library/Logs/<identifier>/shade.log` (папка журналов приложения в macOS), уровень
//! info и выше. Ротация по размеру: больше `MAX_BYTES` - файл становится `shade.1.log`, прежний
//! `shade.1.log` становится `shade.2.log`, `shade.2.log` удаляется; всего не больше трёх файлов.
//! В консоль (stderr) пишется то же, что раньше писал env_logger.
//!
//! Без текста встреч: в файл идут только записи Shade (`app_lib::*`) и предупреждения и ошибки
//! библиотек; домашняя папка заменяется на `~`, а путь внутри неё сокращается до имени файла,
//! потому что папка записи названа по встрече (`audio_processing.rs`, `sanitize_filename`).
//! Строки журнала, которые печатали текст или название встречи, переписаны на длины и id;
//! от возврата таких строк бережёт тест `no_meeting_text_in_logs` (сканирует исходники).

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

// Путь идёт до кавычки или конца строки: в именах папок встреч бывают пробелы, и обрыв на
// пробеле оставил бы хвост названия в журнале. Текст после пути тоже уходит, это цена приватности.
static ABS_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?:/Users|/var/folders|/private|/Volumes)/[^"'`\n]*"#).unwrap());
static FILE_NAME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^[A-Za-z0-9_.+-]{1,64}\.(?:mp4|m4a|wav|mp3|webm|json|gguf|bin|onnx|sqlite|log|txt|md|wasm)$").unwrap()
});

/// Путь внутри домашней или временной папки: `~/…/имя.расширение`, если путь кончается файлом
/// с известным расширением, иначе `~/…` (папки, названные по встрече, не попадают в журнал).
pub fn scrub(line: &str) -> String {
    ABS_PATH
        .replace_all(line, |caps: &regex::Captures| {
            let last = caps[0].rsplit('/').next().unwrap_or("");
            let word = last.split_whitespace().next().unwrap_or("").trim_end_matches(['.', ',', ':', ';']);
            if FILE_NAME.is_match(word) { format!("~/…/{word}") } else { "~/…".to_string() }
        })
        .into_owned()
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

    fn numbered(&self, n: usize) -> PathBuf {
        if n == 0 { self.dir.join(LOG_FILE) } else { self.dir.join(format!("shade.{n}.log")) }
    }

    fn rotate(&mut self) -> std::io::Result<()> {
        self.file = None;
        let _ = fs::remove_file(self.numbered(KEEP_FILES - 1));
        for n in (0..KEEP_FILES - 1).rev() {
            let from = self.numbered(n);
            if from.exists() {
                fs::rename(&from, self.numbered(n + 1))?;
            }
        }
        self.file = Some(OpenOptions::new().create(true).append(true).open(self.numbered(0))?);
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
/// прав, диск): журнал только в консоль, приложение работает.
pub fn init_logging() {
    let console = env_logger::Builder::from_default_env().build();
    let file = log_dir().and_then(|dir| RotatingFile::open(&dir).ok()).map(Mutex::new);
    let logger = ShadeLogger { console, file };
    if log::set_boxed_logger(Box::new(logger)).is_ok() {
        log::set_max_level(LevelFilter::Info);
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
            "Model file not found: ~/…/Qwen3.5-4B-Q4_K_M.gguf'qwen3.5:4b' first."
        );
        assert_eq!(scrub("tmp \"/var/folders/vd/x/T/.tmpA/a.wav\" ok"), "tmp \"~/…/a.wav\" ok");
        assert_eq!(scrub("no paths here"), "no paths here");
    }

    #[test]
    fn rotation_keeps_three_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut f = RotatingFile::open(dir.path()).unwrap();
        let line = "x".repeat(1000);
        for _ in 0..(3 * 1100) {
            f.write_line(&line).unwrap();
        }
        let mut names: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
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

    /// Строки журнала не печатают текст, название встречи, ответ модели или облака.
    /// Ищет в исходниках макросы журнала уровня info и выше, которые подставляют такие переменные.
    #[test]
    fn no_meeting_text_in_logs() {
        let re = Regex::new(
            r#"(?:\b(?:info|warn|error|log_info|log_warn|log_error)!|log::(?:info|warn|error)!|tracing::(?:info|warn|error)!)\s*\((?s:.)*?\)\s*;"#,
        )
        .unwrap();
        let bad_arg = Regex::new(
            r#"(?:,\s*|\{)(?:&?(?:text|transcript|final_text|transcript_text|meeting_title|response_text|prompt|user_prompt|system_prompt|markdown|content|notification\.title|notification\.body|title|body|meeting_details\.title|&meeting_details\.title))\s*(?:[,)}]|:)"#,
        )
        .unwrap();
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let name = path.to_string_lossy().to_string();
                if !name.ends_with(".rs") || name.ends_with("_tests.rs") || name.contains("recording_saver_old") {
                    continue;
                }
                let src = fs::read_to_string(&path).unwrap();
                for m in re.find_iter(&src) {
                    if bad_arg.is_match(m.as_str()) {
                        let line = src[..m.start()].lines().count() + 1;
                        offenders.push(format!("{}:{}", name.rsplit("/src/").next().unwrap_or(&name), line));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "строки журнала с текстом встречи: {offenders:?}");
    }
}
