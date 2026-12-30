//! TinyASR основной моделью: карточка «Лёгкая» и замена, пока выбранная модель не скачана
//! (docs/isolation.md, раздел 28).
//!
//! В настройках «Лёгкая» хранится как `gigaam` + `tinyasr-en-ru-uk`. Прежняя версия Shade имени модели
//! у GigaAM не смотрит: после отката запись идёт на GigaAM или её замене, а не падает.

use super::TINYASR_MODEL_NAME;
use std::sync::{Arc, Mutex};

/// Имя движка в событиях интерфейсу. В настройки не пишется.
pub const TINYASR_PROVIDER: &str = "tinyasr";

/// Модель идущей записи: от проверки перед записью до выгрузки.
static LIVE: Mutex<Option<Arc<tinyasr::Models>>> = Mutex::new(None);

/// Понимает ли TinyASR такую встречу: только русский, английский или оба.
pub fn covers(language: Option<&str>) -> bool {
    matches!(language, Some("ru" | "en" | "ru-en"))
}

/// Модель с диска для записи. Ошибка словами.
pub async fn load() -> Result<(), String> {
    let models = models().await?;
    *LIVE.lock().unwrap_or_else(|e| e.into_inner()) = Some(models);
    Ok(())
}

pub fn live() -> Option<Arc<tinyasr::Models>> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// `true`: модель была загружена.
pub fn unload() -> bool {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).take().is_some()
}

/// Модель для импорта и «Распознать заново». Не скачана: `model-missing:<имя>`, окно предложит скачать.
pub async fn for_batch() -> anyhow::Result<Arc<tinyasr::Models>> {
    models().await.map_err(|e| anyhow::anyhow!("{}{} ({})", crate::audio::retranscription::MODEL_MISSING_PREFIX, TINYASR_MODEL_NAME, e))
}

async fn models() -> Result<Arc<tinyasr::Models>, String> {
    let dir = super::downloaded_dir().await.ok_or("TinyASR model is not downloaded.")?;
    tokio::task::spawn_blocking(move || super::shared_models(&dir)).await.map_err(|e| e.to_string())?
}

/// Возьмёт ли TinyASR запись вместо модели, которая ещё не скачана: язык подходит, файлы целы.
pub async fn can_replace(language: Option<&str>) -> bool {
    covers(language) && super::downloaded_dir().await.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_russian_and_english_meetings() {
        for lang in ["ru", "en", "ru-en"] {
            assert!(covers(Some(lang)), "{lang}");
        }
        for lang in [None, Some(""), Some("auto"), Some("auto-translate"), Some("de"), Some("uk")] {
            assert!(!covers(lang), "{lang:?}");
        }
    }
}
