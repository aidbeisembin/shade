//! Когда встреча началась.
//!
//! Строка встречи в базе появляется только после «Остановить», и раньше её датой было время
//! сохранения: созвон с 14:00 до 15:00 стоял в списке как 15:00. Начало записи знает папка
//! встречи: `metadata.json` пишется на старте, та же минута есть в имени папки.

use super::{read_meta, split_folder_name, text};
use chrono::{DateTime, Utc};
use std::path::{Path, PathBuf};

/// Начало встречи по её папке. Папки нет, она не читается или начало позже сохранения
/// (перевели часы): остаётся `saved`. База и файлы не меняются.
pub async fn started_at(saved: DateTime<Utc>, folder: Option<String>) -> DateTime<Utc> {
    let Some(folder) = folder.map(PathBuf::from) else {
        return saved;
    };
    tokio::task::spawn_blocking(move || recording_start(&folder))
        .await
        .ok()
        .flatten()
        .filter(|start| *start <= saved)
        .unwrap_or(saved)
}

fn recording_start(folder: &Path) -> Option<DateTime<Utc>> {
    let meta = read_meta(folder);
    let by_name = || split_folder_name(folder.file_name()?.to_str()?).1;
    match meta.as_ref().and_then(|m| text(m, "source")) {
        // Записал Shade: время из metadata.json точнее имени папки, где только минуты
        None => meta
            .as_ref()
            .and_then(|m| text(m, "created_at"))
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.with_timezone(&Utc))
            .or_else(by_name),
        // Файл потерялся, и «Распознать заново» записало туда своё время
        Some("retranscription") => by_name(),
        // Импорт: когда шёл разговор, неизвестно, дата встречи - когда файл добавили
        Some(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FOLDER: &str = "Meeting 24_12_26_14_00_05_2026-12-24_09-00";

    fn at(s: &str) -> DateTime<Utc> {
        s.parse().unwrap()
    }

    fn folder(dir: &Path, name: &str, metadata: Option<&str>) -> PathBuf {
        let path = dir.join(name);
        std::fs::create_dir_all(&path).unwrap();
        if let Some(json) = metadata {
            std::fs::write(path.join("metadata.json"), json).unwrap();
        }
        path
    }

    /// Сохранили в 10:00 UTC, через час после начала.
    async fn shown(name: &str, metadata: Option<&str>) -> DateTime<Utc> {
        let dir = tempfile::tempdir().unwrap();
        let path = folder(dir.path(), name, metadata);
        started_at(at("2026-12-24T10:00:12Z"), path.to_str().map(String::from)).await
    }

    #[tokio::test]
    async fn hour_long_meeting_shows_when_it_started() {
        let meta = r#"{"created_at":"2026-12-24T09:00:05.123+00:00","completed_at":"2026-12-24T10:00:10+00:00","status":"completed"}"#;
        assert_eq!(
            shown(FOLDER, Some(meta)).await,
            at("2026-12-24T09:00:05.123Z")
        );
    }

    #[tokio::test]
    async fn unreadable_metadata_falls_back_to_the_folder_name() {
        for broken in [
            None,
            Some("{"),
            Some(r#"{"created_at":"вчера"}"#),
            Some("[]"),
        ] {
            assert_eq!(
                shown(FOLDER, broken).await,
                at("2026-12-24T09:00:00Z"),
                "{broken:?}"
            );
        }
    }

    #[tokio::test]
    async fn without_any_trace_the_saved_time_stays() {
        let saved = at("2026-12-24T10:00:12Z");
        assert_eq!(shown("Планёрка", None).await, saved);
        assert_eq!(started_at(saved, None).await, saved);
        assert_eq!(
            started_at(saved, Some("/нет/такой/папки".into())).await,
            saved
        );
    }

    /// Импорт: дата файла неизвестна, остаётся время добавления, как и было.
    #[tokio::test]
    async fn imported_file_keeps_the_time_it_was_added() {
        let meta = r#"{"created_at":"2026-12-24T09:30:00+00:00","source":"import"}"#;
        assert_eq!(shown(FOLDER, Some(meta)).await, at("2026-12-24T10:00:12Z"));
    }

    /// «Распознать заново» без metadata.json пишет туда время распознавания, а не встречи.
    #[tokio::test]
    async fn retranscription_metadata_is_not_the_start() {
        let meta = r#"{"created_at":"2026-12-24T09:45:00+00:00","source":"retranscription"}"#;
        assert_eq!(shown(FOLDER, Some(meta)).await, at("2026-12-24T09:00:00Z"));
    }

    /// Часы Mac перевели назад во время записи: начало позже сохранения не показываем.
    #[tokio::test]
    async fn start_after_saving_is_ignored() {
        let meta = r#"{"created_at":"2026-12-24T11:00:00+00:00"}"#;
        assert_eq!(shown(FOLDER, Some(meta)).await, at("2026-12-24T10:00:12Z"));
    }
}
