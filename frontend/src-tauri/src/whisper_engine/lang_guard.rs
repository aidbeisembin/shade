//! Определитель «ru или en» для кусков, которые распознаёт GigaAM (Shade). GigaAM понимает только
//! русский: английскую речь она пишет кириллицей или теряет. Маленькая модель Whisper (только
//! кодировщик и вероятности языков, текст она не пишет) говорит, на каком из двух языков кусок,
//! чтобы после записи Shade могла предложить Whisper Turbo в режиме ru-en (описание PR).
//!
//! Цена и точность замерены на открытых записях FLEURS (`lang_guard_tests.rs`, описание PR).
//! Отказ: нет модели, не загрузилась, ошибка на куске: `None`, кусок считается неизвестным,
//! запись и текст GigaAM идут как раньше.

use super::ru_en::{detect_ctx, ru_en_probs, shrink_encoder, SAMPLE_RATE};
use std::path::Path;
use whisper_rs::{WhisperContext, WhisperContextParameters, WhisperState};

/// Модель определителя: имя в каталоге моделей Whisper (`ggml-<имя>.bin`, 75 МБ). Выбрана замером
/// (описание PR): у tiny точность не ниже, чем у base (99,5 % против 99,2 %), она дешевле и вдвое меньше.
pub const GUARD_MODEL: &str = "tiny";

/// Кусок короче этого не определяется: в нём одно-два слова, по ним язык не судят (пара
/// английских терминов в русской речи не должна считаться английским).
pub const MIN_GUARD_MS: usize = 1500;

/// Уверенность в английском, с которой кусок считается английским (доля `en` в сумме ru и en).
/// Подобрана замером: ниже неё русские куски с терминами, выше английские (описание PR).
pub const EN_CONFIDENT: f32 = 0.8;

pub struct LangGuard {
    state: WhisperState,
    ctx: usize,
}

/// Ответ определителя по куску.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GuardVerdict {
    Ru,
    En,
    /// Короткий кусок или сомнение: не считается ни туда, ни туда.
    Unsure,
}

impl LangGuard {
    pub fn load(path: &Path, use_gpu: bool) -> Result<Self, String> {
        let mut params = WhisperContextParameters::default();
        params.use_gpu = use_gpu;
        let ctx = WhisperContext::new_with_params(&path.to_string_lossy(), params).map_err(|e| format!("{e:?}"))?;
        let state = ctx.create_state().map_err(|e| format!("{e:?}"))?;
        Ok(Self { state, ctx: 0 })
    }

    /// Вероятности ru и en. `None`: кусок короче `MIN_GUARD_MS` или ошибка (в журнал).
    pub fn probs(&mut self, audio: &[f32]) -> Option<(f32, f32)> {
        if audio.len() < SAMPLE_RATE * MIN_GUARD_MS / 1000 {
            return None;
        }
        // Окно кодировщика под длину куска, ступенями по 128: сжатие стоит прохода, без ступеней
        // оно шло бы на каждый кусок
        let want = detect_ctx(&[0..audio.len()]).div_ceil(128) * 128;
        let want = want.min(1500);
        if want != self.ctx {
            self.ctx = if shrink_encoder(&mut self.state, want) { want } else { 1500 };
        }
        ru_en_probs(&mut self.state, audio)
    }

    pub fn verdict(&mut self, audio: &[f32]) -> GuardVerdict {
        match self.probs(audio) {
            Some((ru, en)) => verdict_of(ru, en),
            None => GuardVerdict::Unsure,
        }
    }
}

/// Ответ по вероятностям. Чистая функция: проверяется без модели.
pub fn verdict_of(ru: f32, en: f32) -> GuardVerdict {
    let sum = ru + en;
    if !(sum > 0.0) || !sum.is_finite() {
        return GuardVerdict::Unsure;
    }
    let share = en / sum;
    if share >= EN_CONFIDENT {
        GuardVerdict::En
    } else if share <= 1.0 - EN_CONFIDENT {
        GuardVerdict::Ru
    } else {
        GuardVerdict::Unsure
    }
}
