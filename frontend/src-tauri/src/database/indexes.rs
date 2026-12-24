//! Индексы базы Shade (слой Shade, в оригинале их нет).
//!
//! Без индекса по `meeting_id` запрос реплик одной встречи читает реплики всех встреч, а главная
//! спрашивает их по каждой встрече: время росло как квадрат числа встреч.
//!
//! Индекс создаётся при открытии базы, а не файлом миграции: sqlx отказывается открывать базу, где
//! применена незнакомая ему миграция, и прежняя версия приложения не запустилась бы. Колонка одна:
//! с временем начала запрос без сортировки (`get_meeting`) отдавал бы реплики в другом порядке.

use sqlx::SqlitePool;

/// Создать недостающие индексы. Не вышло (нет места, база занята): приложение работает без них,
/// как раньше, и попробует снова при следующем запуске.
pub async fn ensure_indexes(pool: &SqlitePool) {
    let created = sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_transcripts_meeting_id ON transcripts(meeting_id)",
    )
    .execute(pool)
    .await;
    if let Err(e) = created {
        log::warn!(
            "Transcripts index was not created, lists stay slow until the next launch: {}",
            e
        );
    }
}

#[cfg(test)]
mod tests {
    use crate::database::manager::DatabaseManager;
    use sqlx::{Row, SqlitePool};
    use std::path::Path;

    /// Открыть базу так же, как приложение при запуске.
    async fn open(dir: &Path) -> DatabaseManager {
        let db = dir.join("meeting_minutes.sqlite");
        let legacy = dir.join("meeting_minutes.db");
        DatabaseManager::new(db.to_str().unwrap(), legacy.to_str().unwrap())
            .await
            .expect("база открылась")
    }

    /// База прежней версии: миграции применены, индекса нет.
    async fn old_database(dir: &Path) -> SqlitePool {
        let url = format!(
            "sqlite://{}?mode=rwc",
            dir.join("meeting_minutes.sqlite").display()
        );
        let pool = SqlitePool::connect(&url).await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        pool
    }

    async fn add_meeting(pool: &SqlitePool, id: &str, starts: &[Option<f64>]) {
        sqlx::query("INSERT INTO meetings (id, title, created_at, updated_at) VALUES (?, ?, '2026-12-01', '2026-12-01')")
            .bind(id)
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
        for (n, start) in starts.iter().enumerate() {
            sqlx::query("INSERT INTO transcripts (id, meeting_id, transcript, timestamp, audio_start_time) VALUES (?, ?, ?, '10:00', ?)")
                .bind(format!("{id}-{n}"))
                .bind(id)
                .bind(format!("реплика {n}"))
                .bind(*start)
                .execute(pool)
                .await
                .unwrap();
        }
    }

    /// Реплики встречи без сортировки: в этом порядке их отдаёт `get_meeting`.
    async fn lines(pool: &SqlitePool, meeting: &str) -> Vec<String> {
        sqlx::query_scalar("SELECT id FROM transcripts WHERE meeting_id = ?")
            .bind(meeting)
            .fetch_all(pool)
            .await
            .unwrap()
    }

    async fn plan(pool: &SqlitePool, sql: &str) -> String {
        let rows = sqlx::query(&format!("EXPLAIN QUERY PLAN {sql}"))
            .fetch_all(pool)
            .await
            .unwrap();
        rows.iter()
            .map(|r| r.get::<String, _>("detail"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    async fn count(pool: &SqlitePool, sql: &str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
    }

    const INDEXES: &str = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_transcripts_meeting_id'";

    #[tokio::test]
    async fn one_meeting_is_read_without_scanning_the_others() {
        let dir = tempfile::tempdir().unwrap();
        // Второе открытие: EXPLAIN на соединении старше индекса показал бы план по прежней схеме
        // (настоящий запрос sqlite в этом случае готовит заново, EXPLAIN нет)
        open(dir.path()).await.pool().close().await;
        let db = open(dir.path()).await;
        for sql in [
            "SELECT COUNT(*) FROM transcripts WHERE meeting_id = 'a'",
            "SELECT * FROM transcripts WHERE meeting_id = 'a' ORDER BY audio_start_time ASC LIMIT 1 OFFSET 0",
            "DELETE FROM transcripts WHERE meeting_id = 'a'",
        ] {
            let plan = plan(db.pool(), sql).await;
            assert!(plan.contains("idx_transcripts_meeting_id"), "{sql}: {plan}");
            assert!(!plan.contains("SCAN"), "{sql}: {plan}");
        }
    }

    #[tokio::test]
    async fn existing_database_keeps_lines_and_their_order() {
        let dir = tempfile::tempdir().unwrap();
        let old = old_database(dir.path()).await;
        // Порядок записи не совпадает со временем, у части реплик времени нет
        add_meeting(&old, "a", &[Some(9.0), None, Some(1.0), Some(5.0)]).await;
        add_meeting(&old, "b", &[Some(0.0)]).await;
        let before = lines(&old, "a").await;
        old.close().await;

        let db = open(dir.path()).await;
        assert_eq!(count(db.pool(), INDEXES).await, 1);
        assert_eq!(lines(db.pool(), "a").await, before);
        assert_eq!(lines(db.pool(), "b").await, ["b-0"]);
    }

    #[tokio::test]
    async fn opening_again_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        open(dir.path()).await.pool().close().await;
        let db = open(dir.path()).await;
        assert_eq!(count(db.pool(), INDEXES).await, 1);
    }

    /// Прежняя версия приложения открывает базу с индексом: в журнале миграций ничего нового.
    #[tokio::test]
    async fn older_version_still_opens_the_database() {
        let dir = tempfile::tempdir().unwrap();
        let old = old_database(dir.path()).await;
        let applied = count(&old, "SELECT COUNT(*) FROM _sqlx_migrations").await;
        old.close().await;

        let db = open(dir.path()).await;
        assert_eq!(count(db.pool(), INDEXES).await, 1);
        assert_eq!(
            count(db.pool(), "SELECT COUNT(*) FROM _sqlx_migrations").await,
            applied
        );
        db.pool().close().await;
        old_database(dir.path()).await;
    }

    /// Индекс не построился (имя занято таблицей): база открывается, реплики на месте.
    #[tokio::test]
    async fn failed_index_does_not_block_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let old = old_database(dir.path()).await;
        add_meeting(&old, "a", &[Some(0.0), Some(1.0)]).await;
        sqlx::query("CREATE TABLE idx_transcripts_meeting_id (x)")
            .execute(&old)
            .await
            .unwrap();
        old.close().await;

        let db = open(dir.path()).await;
        assert_eq!(count(db.pool(), INDEXES).await, 0);
        assert_eq!(lines(db.pool(), "a").await, ["a-0", "a-1"]);
    }
}
