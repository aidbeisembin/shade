//! Ранние версии (слой Shade, в оригинале их нет): сборка из `release.yml` с `channel=early` выходит
//! раньше общего выпуска и обновляется со своего адреса. Копию базы перед каждой сменой версии
//! делает сама. Подробно: `docs/release.md`, «Ранние версии»; случаи: `docs/isolation.md`, раздел 23.
//!
//! Человек в канале, если в папке данных есть отметка `early-channel` (в ней версия, которая
//! открывала базу последней). Отметку ставит ранняя сборка. Общий выпуск её только читает, поэтому
//! после него ранние версии продолжают приходить. Без отметки здесь ничего не происходит: адрес
//! обновлений прежний, копий нет.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::Value;

/// Адрес ранних версий: отдельный релиз `early` с пометкой pre-release, `/releases/latest` его не видит.
pub const EARLY_ENDPOINT: &str = "https://github.com/aidbeisembin/shade/releases/download/early/latest.json";
const MARKER: &str = "early-channel";
const BACKUPS: &str = "backups";
const DATABASE: &str = "meeting_minutes.sqlite";
/// Недописанный журнал базы: после сбоя в нём последние правки, без него копия неполная.
const DATABASE_WAL: &str = "meeting_minutes.sqlite-wal";
const UNFINISHED: &str = ".part";
/// Сколько последних копий хранить.
const KEEP: usize = 3;

/// Раздел `plugins.updater` смотрит на ранние версии.
pub fn is_early(updater: Option<&Value>) -> bool {
    updater.is_some_and(|u| u["endpoints"][0] == EARLY_ENDPOINT)
}

/// Человек с отметкой получает ранний адрес первым. Обычный остаётся вторым: плагин идёт к нему,
/// если ранний не ответил.
pub fn join_channel(updater: &mut Value, data_dir: &Path) {
    if is_early(Some(updater)) || !data_dir.join(MARKER).exists() {
        return;
    }
    if let Some(endpoints) = updater["endpoints"].as_array_mut() {
        endpoints.insert(0, EARLY_ENDPOINT.into());
    }
}

/// До открытия базы: версия сменилась, значит копия. Отказ запуск не останавливает.
pub fn before_database_opens(data_dir: &Path, version: &str) {
    let marker = data_dir.join(MARKER);
    let opened_by = fs::read_to_string(&marker).ok();
    if opened_by.as_deref() == Some(version) {
        return;
    }
    let mark = match copy_database(data_dir, version) {
        Ok(copy) => {
            log::info!("[early] {version}: database copy {}", if copy { "is ready" } else { "is not needed, no database yet" });
            version
        }
        // Версию не записываем: при следующем запуске копия нужна снова
        Err(e) => {
            log::error!("[early] {version}: database copy failed, starting without it: {e}");
            opened_by.as_deref().unwrap_or("")
        }
    };
    if let Err(e) = fs::create_dir_all(data_dir).and_then(|_| fs::write(&marker, mark)) {
        log::error!("[early] the channel mark was not written: {e}");
    }
}

/// `backups/<время>-before-<версия>/` с базой и её журналом. Базу не открывает, поэтому годится и
/// для повреждённой. На APFS это клон: быстро и без расхода места. Папка получает своё имя, только
/// когда готова целиком. `false`: базы ещё нет.
fn copy_database(data_dir: &Path, version: &str) -> io::Result<bool> {
    let database = data_dir.join(DATABASE);
    if !database.exists() {
        return Ok(false);
    }
    let backups = data_dir.join(BACKUPS);
    let name = format!("{}-before-{version}", chrono::Local::now().format("%Y-%m-%d_%H-%M-%S"));
    let unfinished = backups.join(format!("{name}{UNFINISHED}"));
    fs::create_dir_all(&unfinished)?;
    fs::copy(&database, unfinished.join(DATABASE))?;
    let wal = data_dir.join(DATABASE_WAL);
    if wal.exists() {
        fs::copy(&wal, unfinished.join(DATABASE_WAL))?;
    }
    let ready = backups.join(name);
    fs::rename(&unfinished, &ready)?;
    if let Err(e) = drop_old_copies(&backups, &ready) {
        log::warn!("[early] old database copies stay: {e}");
    }
    Ok(true)
}

/// Остаются `KEEP` последних копий, считая новую. Недописанные от прошлых сбоев уходят.
fn drop_old_copies(backups: &Path, fresh: &Path) -> io::Result<()> {
    let mut old: Vec<PathBuf> = fs::read_dir(backups)?.filter_map(|e| Some(e.ok()?.path())).filter(|p| p.is_dir() && p != fresh).collect();
    // Имя начинается со времени: по имени и порядок
    old.sort();
    let (unfinished, mut old): (Vec<_>, Vec<_>) = old.into_iter().partition(|p| p.to_string_lossy().ends_with(UNFINISHED));
    old.truncate((old.len() + 1).saturating_sub(KEEP));
    unfinished.iter().chain(&old).try_for_each(fs::remove_dir_all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection, SqliteConnection};

    const STABLE: &str = "https://github.com/aidbeisembin/shade/releases/latest/download/latest.json";

    fn stable() -> Value {
        json!({ "pubkey": "k", "endpoints": [STABLE] })
    }

    fn copies(dir: &Path) -> Vec<PathBuf> {
        let mut found: Vec<PathBuf> = fs::read_dir(dir.join(BACKUPS))
            .map(|d| d.map(|e| e.unwrap().path()).collect())
            .unwrap_or_default();
        found.sort();
        found
    }

    async fn open(db: &Path) -> SqliteConnection {
        SqliteConnectOptions::new().filename(db).create_if_missing(true).connect().await.unwrap()
    }

    async fn titles(db: &Path) -> Vec<String> {
        let mut c = open(db).await;
        let found = sqlx::query_scalar("SELECT title FROM meetings ORDER BY title").fetch_all(&mut c).await.unwrap();
        c.close().await.unwrap();
        found
    }

    async fn database(dir: &Path, title: &str) {
        let mut c = open(&dir.join(DATABASE)).await;
        sqlx::query("CREATE TABLE IF NOT EXISTS meetings (title TEXT)").execute(&mut c).await.unwrap();
        sqlx::query("INSERT INTO meetings VALUES (?)").bind(title).execute(&mut c).await.unwrap();
        c.close().await.unwrap();
    }

    #[test]
    fn ordinary_person_stays_on_the_ordinary_address() {
        let dir = tempfile::tempdir().unwrap();
        let mut updater = stable();
        join_channel(&mut updater, dir.path());
        assert_eq!(updater, stable());
        assert!(!is_early(Some(&updater)) && !is_early(None));
    }

    /// Ранний адрес попадает только в раннюю сборку (`--config` в release.yml), не в общий конфиг.
    #[test]
    fn repository_config_is_the_ordinary_channel() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["plugins"]["updater"]["endpoints"], json!([STABLE]));
    }

    #[test]
    fn marked_person_gets_early_versions_from_an_ordinary_release() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(MARKER), "0.5.0-beta.6.22").unwrap();
        let mut updater = stable();
        join_channel(&mut updater, dir.path());
        join_channel(&mut updater, dir.path());
        assert_eq!(updater["endpoints"], json!([EARLY_ENDPOINT, STABLE]));
        assert!(is_early(Some(&updater)));
    }

    #[tokio::test]
    async fn new_version_copies_the_database_before_opening_it() {
        let dir = tempfile::tempdir().unwrap();
        database(dir.path(), "Планёрка").await;
        before_database_opens(dir.path(), "0.5.0-beta.6.22");
        database(dir.path(), "После обновления").await;
        let made = copies(dir.path());
        assert_eq!(made.len(), 1);
        assert!(made[0].to_string_lossy().ends_with("before-0.5.0-beta.6.22"));
        assert_eq!(titles(&made[0].join(DATABASE)).await, ["Планёрка"]);
        assert_eq!(fs::read_to_string(dir.path().join(MARKER)).unwrap(), "0.5.0-beta.6.22");
    }

    /// Прежняя версия упала, последние правки остались в журнале `-wal`.
    #[tokio::test]
    async fn copy_keeps_what_a_crash_left_in_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = open(&dir.path().join(DATABASE)).await;
        for q in ["PRAGMA journal_mode = WAL", "CREATE TABLE meetings (title TEXT)", "INSERT INTO meetings VALUES ('В журнале')"] {
            sqlx::query(q).execute(&mut c).await.unwrap();
        }
        assert!(fs::metadata(dir.path().join(DATABASE_WAL)).unwrap().len() > 0);
        before_database_opens(dir.path(), "2");
        c.close().await.unwrap();
        assert_eq!(titles(&copies(dir.path())[0].join(DATABASE)).await, ["В журнале"]);
    }

    #[tokio::test]
    async fn same_version_does_not_copy_again() {
        let dir = tempfile::tempdir().unwrap();
        database(dir.path(), "Планёрка").await;
        before_database_opens(dir.path(), "2");
        before_database_opens(dir.path(), "2");
        assert_eq!(copies(dir.path()).len(), 1);
    }

    #[test]
    fn first_launch_only_leaves_the_mark() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("com.aidbeisembin.shade");
        before_database_opens(&data, "2");
        assert!(copies(&data).is_empty());
        assert_eq!(fs::read_to_string(data.join(MARKER)).unwrap(), "2");
    }

    /// Копия не вышла: запуск идёт дальше, база не тронута, при следующем запуске вторая попытка.
    #[tokio::test]
    async fn failed_copy_does_not_stop_the_launch_and_is_tried_again() {
        let dir = tempfile::tempdir().unwrap();
        database(dir.path(), "Планёрка").await;
        fs::write(dir.path().join(BACKUPS), "файл вместо папки").unwrap();
        before_database_opens(dir.path(), "2");
        assert_eq!(titles(&dir.path().join(DATABASE)).await, ["Планёрка"]);
        assert!(dir.path().join(MARKER).exists(), "канал не теряется");
        fs::remove_file(dir.path().join(BACKUPS)).unwrap();
        before_database_opens(dir.path(), "2");
        assert_eq!(copies(dir.path()).len(), 1);
    }

    #[tokio::test]
    async fn keeps_three_latest_and_drops_an_unfinished_one() {
        let dir = tempfile::tempdir().unwrap();
        database(dir.path(), "Планёрка").await;
        for old in ["2026-12-01_10-00-00-before-a", "2026-12-02_10-00-00-before-b", "2026-12-03_10-00-00-before-c", "2026-12-04_10-00-00-before-d.part"] {
            fs::create_dir_all(dir.path().join(BACKUPS).join(old)).unwrap();
        }
        before_database_opens(dir.path(), "2");
        let names: Vec<String> = copies(dir.path()).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 3, "{names:?}");
        assert_eq!(names[..2], ["2026-12-02_10-00-00-before-b", "2026-12-03_10-00-00-before-c"]);
        assert!(names[2].ends_with("before-2"));
    }

    /// Часы перевели назад: новая копия по имени самая старая, но удаляется не она.
    #[tokio::test]
    async fn fresh_copy_survives_a_clock_set_back() {
        let dir = tempfile::tempdir().unwrap();
        database(dir.path(), "Планёрка").await;
        for later in ["2999-01-01_10-00-00-before-a", "2999-01-02_10-00-00-before-b", "2999-01-03_10-00-00-before-c"] {
            fs::create_dir_all(dir.path().join(BACKUPS).join(later)).unwrap();
        }
        before_database_opens(dir.path(), "2");
        let made = copies(dir.path());
        assert_eq!(made.len(), 3);
        assert!(made[0].to_string_lossy().ends_with("before-2"));
    }
}
