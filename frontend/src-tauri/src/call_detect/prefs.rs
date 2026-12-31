//! Что человек решил про созвоны: выключатель, «не спрашивать для …», отказы подряд, предлагали ли
//! автозапуск. Новый файл `calls.json` в папке данных Shade, прежних ключей не касается.
//! Названий встреч, времени и истории звонков здесь нет.

use super::engine::Rules;
use std::fs;
use std::io;
use std::path::Path;

pub const FILE: &str = "calls.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Prefs {
    #[serde(flatten)]
    pub rules: Rules,
    /// Карточку «Открывать Shade при входе?» уже показали.
    pub login_offered: bool,
}

/// Файла нет: обычные значения, плашка включена. Файл повреждён: молчим, пока человек сам не
/// включит. Возможно, он её выключал, и спросить посреди созвона хуже, чем промолчать.
pub fn load(dir: &Path) -> Prefs {
    match fs::read_to_string(dir.join(FILE)) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            log::warn!("[calls] {FILE} не читается, предложения выключены: {e}");
            silent()
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Prefs::default(),
        Err(e) => {
            log::warn!("[calls] {FILE} не открылся, предложения выключены: {e}");
            silent()
        }
    }
}

fn silent() -> Prefs {
    // Автозапуск тоже не предлагаем: могли уже предложить
    Prefs { rules: Rules { enabled: false, ..Default::default() }, login_offered: true }
}

/// Через соседний файл: сбой посреди записи не портит прежние настройки.
pub fn save(dir: &Path, prefs: &Prefs) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let part = dir.join(format!("{FILE}.part"));
    fs::write(&part, serde_json::to_vec_pretty(prefs)?)?;
    fs::rename(part, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_file_means_on() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), Prefs::default());
        assert!(load(dir.path()).rules.enabled);
    }

    #[test]
    fn saved_is_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut p = Prefs { login_offered: true, ..Default::default() };
        p.rules.muted.insert("zoom".into());
        p.rules.misses.insert("chrome".into(), 2);
        save(dir.path(), &p).unwrap();
        assert_eq!(load(dir.path()), p);
        assert!(!dir.path().join(format!("{FILE}.part")).exists());
    }

    #[test]
    fn broken_file_is_silent_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), "{\"enabled\": fal").unwrap();
        assert!(!load(dir.path()).rules.enabled);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), "{\"enabled\": fal");
    }

    #[test]
    fn newer_file_with_unknown_fields_is_read() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), r#"{"enabled":false,"later":1}"#).unwrap();
        assert!(!load(dir.path()).rules.enabled);
    }
}
