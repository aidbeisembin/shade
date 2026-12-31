// audio/transcription/engine.rs
//
// TranscriptionEngine enum and model initialization/validation logic.

use super::provider::TranscriptionProvider;
use log::{info, warn};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};

// ============================================================================
// WHICH ENGINE THE LIVE RECORDING USES (Shade)
// ============================================================================

/// Движок распознавания. Для записи это то, что выбрала проверка перед стартом: при
/// недоступной модели запись идёт на замене, и выгружать после записи надо именно её.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineKind {
    Whisper,
    Parakeet,
    Gigaam,
    /// «Лёгкая» (tinyasr_engine/light.rs).
    Tinyasr,
}

impl EngineKind {
    /// Из настройки или вызова интерфейса: всё незнакомое идёт на Whisper, как в оригинале.
    /// «Лёгкая» записана как GigaAM с именем модели TinyASR (почему: `tinyasr_engine/light.rs`).
    pub fn of(provider: &str, model: Option<&str>) -> Self {
        match provider {
            "parakeet" => EngineKind::Parakeet,
            crate::tinyasr_engine::light::TINYASR_PROVIDER => EngineKind::Tinyasr,
            crate::gigaam_engine::GIGAAM_PROVIDER if model == Some(crate::tinyasr_engine::TINYASR_MODEL_NAME) => EngineKind::Tinyasr,
            crate::gigaam_engine::GIGAAM_PROVIDER => EngineKind::Gigaam,
            _ => EngineKind::Whisper,
        }
    }

    /// Значение provider для событий интерфейсу.
    pub fn provider(&self) -> &'static str {
        match self {
            EngineKind::Whisper => "localWhisper",
            EngineKind::Parakeet => "parakeet",
            EngineKind::Gigaam => crate::gigaam_engine::GIGAAM_PROVIDER,
            EngineKind::Tinyasr => crate::tinyasr_engine::light::TINYASR_PROVIDER,
        }
    }
}

static LIVE_ENGINE: Mutex<Option<EngineKind>> = Mutex::new(None);

/// Движок идущей (или только что остановленной) записи.
pub fn live_engine_kind() -> Option<EngineKind> {
    *LIVE_ENGINE.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn set_live_engine_kind(kind: Option<EngineKind>) {
    *LIVE_ENGINE.lock().unwrap_or_else(|e| e.into_inner()) = kind;
}

/// После выгрузки модели в конце записи.
pub fn clear_live_engine_kind() {
    set_live_engine_kind(None);
}

/// Чем заменить модель, которая не готова.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fallback {
    Gigaam,
    /// Whisper Turbo или другая, кроме самых маленьких.
    Whisper,
    Tinyasr,
    Parakeet,
    /// Whisper Tiny или Base: ошибается в трети слов, лучше только чем ничего.
    WeakWhisper,
}

impl Fallback {
    fn kind(self) -> EngineKind {
        match self {
            Fallback::Gigaam => EngineKind::Gigaam,
            Fallback::Whisper | Fallback::WeakWhisper => EngineKind::Whisper,
            Fallback::Tinyasr => EngineKind::Tinyasr,
            Fallback::Parakeet => EngineKind::Parakeet,
        }
    }
}

/// Порядок замены GigaAM и «Лёгкой», по точности (docs/case/metrics.md, «Маленькие модели»).
/// GigaAM понимает только русский, TinyASR русский и английский.
pub fn fallback_order(wanted: EngineKind, language: Option<&str>) -> Vec<Fallback> {
    let mut order = Vec::new();
    if wanted == EngineKind::Tinyasr && language == Some("ru") {
        order.push(Fallback::Gigaam);
    }
    order.push(Fallback::Whisper);
    if wanted != EngineKind::Tinyasr && crate::tinyasr_engine::light::covers(language) {
        order.push(Fallback::Tinyasr);
    }
    order.extend([Fallback::Parakeet, Fallback::WeakWhisper]);
    order
}

/// Whisper, на которой настоящую встречу лучше не вести.
fn is_weak_whisper(name: &str) -> bool {
    name.starts_with("tiny") || name.starts_with("base")
}

/// Берёт ли TinyASR запись, если выбрана Whisper: выбранной модели нет, другой пригодной Whisper тоже.
pub fn tinyasr_covers_whisper(downloaded: &[&str], chosen: &str) -> bool {
    !downloaded.iter().any(|name| *name == chosen || !is_weak_whisper(name))
}

/// Модель Whisper, которой GigaAM заменяется: turbo по умолчанию, иначе любая скачанная.
const FALLBACK_WHISPER_MODEL: &str = "large-v3-turbo-q5_0";

/// Загружает Whisper для замены GigaAM, не глядя на настройку движка. `weak`: годятся и самые
/// маленькие. `false`: ни одной скачанной модели или ядро её не загрузило.
async fn load_fallback_whisper(weak: bool) -> bool {
    if let Err(e) = crate::whisper_engine::commands::whisper_init().await {
        warn!("Fallback Whisper: engine init failed: {}", e);
        return false;
    }
    let Some(engine) = crate::whisper_engine::commands::WHISPER_ENGINE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .cloned()
    else {
        return false;
    };
    let models = match engine.discover_models().await {
        Ok(models) => models,
        Err(e) => {
            warn!("Fallback Whisper: discovery failed: {}", e);
            return false;
        }
    };
    let available: Vec<_> = models
        .iter()
        .filter(|m| matches!(m.status, crate::whisper_engine::ModelStatus::Available) && (weak || !is_weak_whisper(&m.name)))
        .collect();
    let Some(model) = available
        .iter()
        .find(|m| m.name == FALLBACK_WHISPER_MODEL)
        .or_else(|| available.first())
    else {
        return false;
    };
    if engine.is_model_loaded().await && engine.get_current_model().await.as_deref() == Some(model.name.as_str()) {
        return true;
    }
    match engine.load_model(&model.name).await {
        Ok(()) => {
            info!("Fallback Whisper model '{}' loaded", model.name);
            true
        }
        Err(e) => {
            warn!("Fallback Whisper model '{}' failed to load: {}", model.name, e);
            false
        }
    }
}

async fn load_fallback(fallback: Fallback) -> bool {
    match fallback {
        Fallback::Gigaam => crate::gigaam_engine::commands::gigaam_validate_model_ready().await.is_ok(),
        Fallback::Whisper => load_fallback_whisper(false).await,
        Fallback::WeakWhisper => load_fallback_whisper(true).await,
        Fallback::Tinyasr => crate::tinyasr_engine::light::load().await.map_err(|e| warn!("Fallback TinyASR: {}", e)).is_ok(),
        Fallback::Parakeet => {
            crate::parakeet_engine::commands::parakeet_init().await.is_ok()
                && crate::parakeet_engine::commands::parakeet_validate_model_ready().await.is_ok()
        }
    }
}

/// Проверка GigaAM или «Лёгкой» перед записью. Модель не готова: запись идёт на первой пригодной
/// замене. Ни одного движка: ошибка с причиной выбранной модели (её человек и чинит).
async fn validate_with_fallback<R: Runtime>(app: &AppHandle<R>, wanted: EngineKind) -> Result<(), String> {
    info!("🔍 Validating {:?} model...", wanted);
    let problem = if wanted == EngineKind::Tinyasr {
        let kind = match crate::tinyasr_engine::downloaded_dir().await {
            Some(_) => "load_failed",
            None => "missing",
        };
        crate::tinyasr_engine::light::load().await.err().map(|reason| (kind, reason))
    } else {
        crate::gigaam_engine::commands::gigaam_validate_model_ready().await.err().map(|e| (e.kind(), e.to_string()))
    };
    let Some((kind, reason)) = problem else {
        info!("✅ {:?} model is ready", wanted);
        set_live_engine_kind(Some(wanted));
        return Ok(());
    };
    let language = crate::get_language_preference_internal();
    for fallback in fallback_order(wanted, language.as_deref()) {
        if load_fallback(fallback).await {
            use_instead(app, wanted, fallback.kind(), kind, &reason);
            return Ok(());
        }
    }
    Err(format!("{} No other speech model is downloaded.", reason))
}

/// Запись идёт на замене. Интерфейс узнаёт об этом событием `transcription-engine-fallback`
/// (from, to, kind, reason): человек видит причину.
fn use_instead<R: Runtime>(app: &AppHandle<R>, wanted: EngineKind, used: EngineKind, kind: &str, reason: &str) {
    warn!("{:?} is not ready ({}), recording uses {:?}", wanted, reason, used);
    let _ = app.emit(
        "transcription-engine-fallback",
        serde_json::json!({ "from": wanted.provider(), "to": used.provider(), "kind": kind, "reason": reason }),
    );
    set_live_engine_kind(Some(used));
}

/// Выбрана Whisper, а её ещё нет (качается): пока распознаёт TinyASR. `false`: всё как раньше.
async fn tinyasr_instead_of_whisper<R: Runtime>(app: &AppHandle<R>, chosen: &str) -> bool {
    use crate::whisper_engine::ModelStatus;
    let engine = crate::whisper_engine::commands::WHISPER_ENGINE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().cloned();
    let Some(engine) = engine else { return false };
    let models = engine.discover_models().await.unwrap_or_default();
    let ready: Vec<_> = models.iter().filter(|m| matches!(m.status, ModelStatus::Available)).map(|m| m.name.as_str()).collect();
    let language = crate::get_language_preference_internal();
    if !tinyasr_covers_whisper(&ready, chosen) || !crate::tinyasr_engine::light::can_replace(language.as_deref()).await {
        return false;
    }
    if let Err(e) = crate::tinyasr_engine::light::load().await {
        warn!("TinyASR instead of Whisper: {}", e);
        return false;
    }
    let status = models.iter().find(|m| m.name == chosen).map(|m| &m.status);
    let kind = match status {
        Some(ModelStatus::Downloading { .. }) => "downloading",
        Some(ModelStatus::Corrupted { .. }) => "damaged",
        _ => "missing",
    };
    use_instead(app, EngineKind::Whisper, EngineKind::Tinyasr, kind, &format!("Whisper model '{}' is not ready", chosen));
    true
}

// ============================================================================
// TRANSCRIPTION ENGINE ENUM
// ============================================================================

// Transcription engine abstraction to support multiple providers
pub enum TranscriptionEngine {
    Whisper(Arc<crate::whisper_engine::WhisperEngine>),  // Direct access (backward compat)
    Parakeet(Arc<crate::parakeet_engine::ParakeetEngine>), // Direct access (backward compat)
    Gigaam(Arc<crate::gigaam_engine::GigaamEngine>),       // Russian, ONNX (Shade)
    Tinyasr(Arc<tinyasr::Models>),                         // Russian and English, 32 MB (Shade)
    Provider(Arc<dyn TranscriptionProvider>),  // Trait-based (preferred for new code)
}

impl TranscriptionEngine {
    /// Check if the engine has a model loaded
    pub async fn is_model_loaded(&self) -> bool {
        match self {
            Self::Whisper(engine) => engine.is_model_loaded().await,
            Self::Parakeet(engine) => engine.is_model_loaded().await,
            Self::Gigaam(engine) => engine.is_model_loaded().await,
            Self::Tinyasr(_) => true,
            Self::Provider(provider) => provider.is_model_loaded().await,
        }
    }

    /// Get the current model name
    pub async fn get_current_model(&self) -> Option<String> {
        match self {
            Self::Whisper(engine) => engine.get_current_model().await,
            Self::Parakeet(engine) => engine.get_current_model().await,
            Self::Gigaam(engine) => engine.get_current_model().await,
            Self::Tinyasr(_) => Some(crate::tinyasr_engine::TINYASR_MODEL_NAME.to_string()),
            Self::Provider(provider) => provider.get_current_model().await,
        }
    }

    /// Get the provider name for logging
    pub fn provider_name(&self) -> &str {
        match self {
            Self::Whisper(_) => "Whisper (direct)",
            Self::Parakeet(_) => "Parakeet (direct)",
            Self::Gigaam(_) => "GigaAM (direct)",
            Self::Tinyasr(_) => "TinyASR (direct)",
            Self::Provider(provider) => provider.provider_name(),
        }
    }
}

// ============================================================================
// MODEL VALIDATION AND INITIALIZATION
// ============================================================================

/// Validate that transcription models (Whisper or Parakeet) are ready before starting recording
pub async fn validate_transcription_model_ready<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    // Check transcript configuration to determine which engine to validate
    let config = match crate::api::api::api_get_transcript_config(
        app.clone(),
        app.clone().state(),
        None,
    )
    .await
    {
        Ok(Some(config)) => {
            info!(
                "📝 Found transcript config - provider: {}, model: {}",
                config.provider, config.model
            );
            config
        }
        Ok(None) => {
            info!("📝 No transcript config found, defaulting to parakeet");
            crate::api::api::TranscriptConfig {
                provider: "parakeet".to_string(),
                model: crate::config::DEFAULT_PARAKEET_MODEL.to_string(),
                api_key: None,
            }
        }
        Err(e) => {
            warn!("⚠️ Failed to get transcript config: {}, defaulting to parakeet", e);
            crate::api::api::TranscriptConfig {
                provider: "parakeet".to_string(),
                model: crate::config::DEFAULT_PARAKEET_MODEL.to_string(),
                api_key: None,
            }
        }
    };

    // Validate based on provider
    match config.provider.as_str() {
        "localWhisper" => {
            info!("🔍 Validating Whisper model...");
            // Ensure whisper engine is initialized first
            if let Err(init_error) = crate::whisper_engine::commands::whisper_init().await {
                warn!("❌ Failed to initialize Whisper engine: {}", init_error);
                return Err(format!(
                    "Failed to initialize speech recognition: {}",
                    init_error
                ));
            }
            if tinyasr_instead_of_whisper(app, &config.model).await {
                return Ok(());
            }

            // Call the whisper validation command with config support
            match crate::whisper_engine::commands::whisper_validate_model_ready_with_config(app).await {
                Ok(model_name) => {
                    info!("✅ Whisper model validation successful: {} is ready", model_name);
                    set_live_engine_kind(Some(EngineKind::Whisper));
                    Ok(())
                }
                Err(e) => {
                    warn!("❌ Whisper model validation failed: {}", e);
                    Err(e)
                }
            }
        }
        "parakeet" => {
            info!("🔍 Validating Parakeet model...");
            // Ensure parakeet engine is initialized first
            if let Err(init_error) = crate::parakeet_engine::commands::parakeet_init().await {
                warn!("❌ Failed to initialize Parakeet engine: {}", init_error);
                return Err(format!(
                    "Failed to initialize Parakeet speech recognition: {}",
                    init_error
                ));
            }

            // Use the validation command that includes auto-discovery and loading
            // This matches the Whisper behavior for consistency
            match crate::parakeet_engine::commands::parakeet_validate_model_ready_with_config(app).await {
                Ok(model_name) => {
                    info!("✅ Parakeet model validation successful: {} is ready", model_name);
                    set_live_engine_kind(Some(EngineKind::Parakeet));
                    Ok(())
                }
                Err(e) => {
                    warn!("❌ Parakeet model validation failed: {}", e);
                    Err(e)
                }
            }
        }
        crate::gigaam_engine::GIGAAM_PROVIDER => validate_with_fallback(app, EngineKind::of(&config.provider, Some(&config.model))).await,
        other => {
            warn!("❌ Unsupported transcription provider for local recording: {}", other);
            Err(format!(
                "Provider '{}' is not supported for local transcription. Please select 'localWhisper', 'parakeet' or 'gigaam'.",
                other
            ))
        }
    }
}

/// Get or initialize the appropriate transcription engine based on provider configuration
pub async fn get_or_init_transcription_engine<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<TranscriptionEngine, String> {
    // Get provider configuration from API
    let config = match crate::api::api::api_get_transcript_config(
        app.clone(),
        app.clone().state(),
        None,
    )
    .await
    {
        Ok(Some(config)) => {
            info!(
                "📝 Transcript config - provider: {}, model: {}",
                config.provider, config.model
            );
            config
        }
        Ok(None) => {
            info!("📝 No transcript config found, defaulting to parakeet");
            crate::api::api::TranscriptConfig {
                provider: "parakeet".to_string(),
                model: crate::config::DEFAULT_PARAKEET_MODEL.to_string(),
                api_key: None,
            }
        }
        Err(e) => {
            warn!("⚠️ Failed to get transcript config: {}, defaulting to parakeet", e);
            crate::api::api::TranscriptConfig {
                provider: "parakeet".to_string(),
                model: crate::config::DEFAULT_PARAKEET_MODEL.to_string(),
                api_key: None,
            }
        }
    };

    // Проверка перед записью выбрала TinyASR: свою или вместо модели, которая ещё качается
    if live_engine_kind() == Some(EngineKind::Tinyasr) {
        info!("Using TinyASR transcription engine");
        return crate::tinyasr_engine::light::live()
            .map(TranscriptionEngine::Tinyasr)
            .ok_or_else(|| "TinyASR was not loaded before recording. This should not happen.".to_string());
    }

    // Initialize the appropriate engine based on provider
    match config.provider.as_str() {
        "parakeet" => {
            info!("🦜 Initializing Parakeet transcription engine");

            // Get Parakeet engine
            let engine = {
                let guard = crate::parakeet_engine::commands::PARAKEET_ENGINE
                    .lock()
                    .unwrap();
                guard.as_ref().cloned()
            };

            match engine {
                Some(engine) => {
                    // Check if model is loaded
                    if engine.is_model_loaded().await {
                        let model_name = engine.get_current_model().await
                            .unwrap_or_else(|| "unknown".to_string());
                        info!("✅ Parakeet model '{}' already loaded", model_name);
                        Ok(TranscriptionEngine::Parakeet(engine))
                    } else {
                        Err("Parakeet engine initialized but no model loaded. This should not happen after validation.".to_string())
                    }
                }
                None => {
                    Err("Parakeet engine not initialized. This should not happen after validation.".to_string())
                }
            }
        }
        crate::gigaam_engine::GIGAAM_PROVIDER => {
            // Проверка перед записью уже выбрала движок: GigaAM или замену
            match live_engine_kind() {
                Some(EngineKind::Gigaam) => {
                    let engine = crate::gigaam_engine::commands::engine()
                        .ok_or("GigaAM engine not initialized. This should not happen after validation.")?;
                    if !engine.is_model_loaded().await {
                        return Err("GigaAM engine initialized but no model loaded. This should not happen after validation.".to_string());
                    }
                    info!("🇷🇺 Using GigaAM transcription engine");
                    Ok(TranscriptionEngine::Gigaam(engine))
                }
                Some(EngineKind::Whisper) => {
                    let engine = crate::whisper_engine::commands::WHISPER_ENGINE
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .as_ref()
                        .cloned()
                        .ok_or("Fallback Whisper engine not initialized")?;
                    info!("🎤 GigaAM not ready, using fallback Whisper engine");
                    Ok(TranscriptionEngine::Whisper(engine))
                }
                Some(EngineKind::Parakeet) => {
                    let engine = crate::parakeet_engine::commands::PARAKEET_ENGINE
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .as_ref()
                        .cloned()
                        .ok_or("Fallback Parakeet engine not initialized")?;
                    info!("🦜 GigaAM not ready, using fallback Parakeet engine");
                    Ok(TranscriptionEngine::Parakeet(engine))
                }
                Some(EngineKind::Tinyasr) | None => Err("GigaAM was not validated before recording. This should not happen.".to_string()),
            }
        }
        "localWhisper" | _ => {
            info!("🎤 Initializing Whisper transcription engine");
            let whisper_engine = get_or_init_whisper(app).await?;
            Ok(TranscriptionEngine::Whisper(whisper_engine))
        }
    }
}

/// Get or initialize transcription engine using API configuration
/// Returns Whisper engine if provider is localWhisper, otherwise returns error for non-Whisper providers
pub async fn get_or_init_whisper<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Arc<crate::whisper_engine::WhisperEngine>, String> {
    // Check if engine already exists and has a model loaded
    let existing_engine = {
        let engine_guard = crate::whisper_engine::commands::WHISPER_ENGINE
            .lock()
            .unwrap();
        engine_guard.as_ref().cloned()
    };

    if let Some(engine) = existing_engine {
        // Check if a model is already loaded
        if engine.is_model_loaded().await {
            let current_model = engine
                .get_current_model()
                .await
                .unwrap_or_else(|| "unknown".to_string());

            // NEW: Check if loaded model matches saved config
            let configured_model = match crate::api::api::api_get_transcript_config(
                app.clone(),
                app.clone().state(),
                None,
            )
            .await
            {
                Ok(Some(config)) => {
                    info!(
                        "📝 Saved transcript config - provider: {}, model: {}",
                        config.provider, config.model
                    );
                    if config.provider == "localWhisper" && !config.model.is_empty() {
                        Some(config.model)
                    } else {
                        None
                    }
                }
                Ok(None) => {
                    info!("📝 No transcript config found in database");
                    None
                }
                Err(e) => {
                    warn!("⚠️ Failed to get transcript config: {}", e);
                    None
                }
            };

            // If loaded model matches config, reuse it
            if let Some(ref expected_model) = configured_model {
                if current_model == *expected_model {
                    info!(
                        "✅ Loaded model '{}' matches saved config, reusing",
                        current_model
                    );
                    return Ok(engine);
                } else {
                    info!(
                        "🔄 Loaded model '{}' doesn't match saved config '{}', reloading correct model...",
                        current_model, expected_model
                    );
                    // Unload the incorrect model
                    engine.unload_model().await;
                    info!("📉 Unloaded incorrect model '{}'", current_model);
                    // Continue to model loading logic below
                }
            } else {
                // No specific config saved, accept currently loaded model
                info!(
                    "✅ No specific model configured, using currently loaded model: '{}'",
                    current_model
                );
                return Ok(engine);
            }
        } else {
            info!("🔄 Whisper engine exists but no model loaded, will load model from config");
        }
    }

    // Initialize new engine if needed
    info!("Initializing Whisper engine");

    // First ensure the engine is initialized
    if let Err(e) = crate::whisper_engine::commands::whisper_init().await {
        return Err(format!("Failed to initialize Whisper engine: {}", e));
    }

    // Get the engine reference
    let engine = {
        let engine_guard = crate::whisper_engine::commands::WHISPER_ENGINE
            .lock()
            .unwrap();
        engine_guard
            .as_ref()
            .cloned()
            .ok_or("Failed to get initialized engine")?
    };

    // Get model configuration from API
    let model_to_load =
        match crate::api::api::api_get_transcript_config(app.clone(), app.clone().state(), None)
            .await
        {
            Ok(Some(config)) => {
                info!(
                    "Got transcript config from API - provider: {}, model: {}",
                    config.provider, config.model
                );
                if config.provider == "localWhisper" {
                    info!("Using model from API config: {}", config.model);
                    config.model
                } else {
                    // Non-Whisper provider (e.g., parakeet) - this function shouldn't be called
                    return Err(format!(
                        "Cannot initialize Whisper engine: Config uses '{}' provider. This is a bug in the transcription task initialization.",
                        config.provider
                    ));
                }
            }
            Ok(None) => {
                info!("No transcript config found in API, falling back to 'small'");
                "small".to_string()
            }
            Err(e) => {
                warn!(
                    "Failed to get transcript config from API: {}, falling back to 'small'",
                    e
                );
                "small".to_string()
            }
        };

    info!("Selected model to load: {}", model_to_load);

    // Discover available models to check if the desired model is downloaded
    let models = engine
        .discover_models()
        .await
        .map_err(|e| format!("Failed to discover models: {}", e))?;

    info!("Discovered {} models", models.len());
    for model in &models {
        info!(
            "Model: {} - Status: {:?} - Path: {}",
            model.name,
            model.status,
            model.path.display()
        );
    }

    // Check if the desired model is available
    let model_info = models.iter().find(|model| model.name == model_to_load);

    if model_info.is_none() {
        info!(
            "Model '{}' not found in discovered models. Available models: {:?}",
            model_to_load,
            models.iter().map(|m| &m.name).collect::<Vec<_>>()
        );
    }

    match model_info {
        Some(model) => {
            match model.status {
                crate::whisper_engine::ModelStatus::Available => {
                    info!("Loading model: {}", model_to_load);
                    engine
                        .load_model(&model_to_load)
                        .await
                        .map_err(|e| format!("Failed to load model '{}': {}", model_to_load, e))?;
                    info!("✅ Model '{}' loaded successfully", model_to_load);
                }
                crate::whisper_engine::ModelStatus::Missing => {
                    return Err(format!(
                        "Model '{}' is not downloaded. Please download it first from the settings.",
                        model_to_load
                    ));
                }
                crate::whisper_engine::ModelStatus::Downloading { progress } => {
                    return Err(format!("Model '{}' is currently downloading ({}%). Please wait for it to complete.", model_to_load, progress));
                }
                crate::whisper_engine::ModelStatus::Error(ref err) => {
                    return Err(format!("Model '{}' has an error: {}. Please check the model or try downloading it again.", model_to_load, err));
                }
                crate::whisper_engine::ModelStatus::Corrupted { .. } => {
                    return Err(format!("Model '{}' is corrupted. Please delete it and download again from the settings.", model_to_load));
                }
            }
        }
        None => {
            // Check if we have any available models and try to load the first one
            let available_models: Vec<_> = models
                .iter()
                .filter(|m| matches!(m.status, crate::whisper_engine::ModelStatus::Available))
                .collect();

            if let Some(fallback_model) = available_models.first() {
                warn!(
                    "Model '{}' not found, falling back to available model: '{}'",
                    model_to_load, fallback_model.name
                );
                engine.load_model(&fallback_model.name).await.map_err(|e| {
                    format!(
                        "Failed to load fallback model '{}': {}",
                        fallback_model.name, e
                    )
                })?;
                info!(
                    "✅ Fallback model '{}' loaded successfully",
                    fallback_model.name
                );
            } else {
                return Err(format!("Model '{}' is not supported and no other models are available. Please download a model from the settings.", model_to_load));
            }
        }
    }

    Ok(engine)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_maps_to_engine_kind() {
        assert_eq!(EngineKind::of("gigaam", None), EngineKind::Gigaam);
        assert_eq!(EngineKind::of("gigaam", Some("gigaam-v3-e2e-rnnt")), EngineKind::Gigaam);
        assert_eq!(EngineKind::of("parakeet", None), EngineKind::Parakeet);
        assert_eq!(EngineKind::of("localWhisper", Some("tiny")), EngineKind::Whisper);
        // Незнакомое (облачные провайдеры оригинала) уходит на Whisper, как раньше
        assert_eq!(EngineKind::of("deepgram", None), EngineKind::Whisper);
        for kind in [EngineKind::Whisper, EngineKind::Parakeet, EngineKind::Gigaam, EngineKind::Tinyasr] {
            assert_eq!(EngineKind::of(kind.provider(), None), kind);
        }
    }

    /// Откат на прежнюю версию: она смотрит только на provider и видит знакомую GigaAM.
    #[test]
    fn light_model_is_stored_as_gigaam() {
        assert_eq!(EngineKind::of("gigaam", Some(crate::tinyasr_engine::TINYASR_MODEL_NAME)), EngineKind::Tinyasr);
    }

    #[test]
    fn gigaam_is_replaced_by_the_most_accurate_ready_model() {
        use Fallback::*;
        for lang in ["ru", "en", "ru-en"] {
            assert_eq!(fallback_order(EngineKind::Gigaam, Some(lang)), [Whisper, Tinyasr, Parakeet, WeakWhisper], "{lang}");
        }
        // Язык, которого TinyASR не понимает
        for lang in [None, Some("auto"), Some("de")] {
            assert_eq!(fallback_order(EngineKind::Gigaam, lang), [Whisper, Parakeet, WeakWhisper], "{lang:?}");
        }
    }

    /// Файлы «Лёгкой» удалены или повреждены: запись идёт на другой модели.
    #[test]
    fn light_model_is_replaced_too() {
        use Fallback::*;
        assert_eq!(fallback_order(EngineKind::Tinyasr, Some("ru")), [Gigaam, Whisper, Parakeet, WeakWhisper]);
        assert_eq!(fallback_order(EngineKind::Tinyasr, Some("en")), [Whisper, Parakeet, WeakWhisper]);
    }

    #[test]
    fn tinyasr_works_while_whisper_downloads() {
        // Скачан только определитель языка: на Whisper Tiny встречу не ведём
        assert!(tinyasr_covers_whisper(&["tiny"], "large-v3-turbo-q5_0"));
        assert!(tinyasr_covers_whisper(&[], "large-v3-turbo-q5_0"));
        // Выбранная или другая пригодная есть: как раньше
        assert!(!tinyasr_covers_whisper(&["tiny", "large-v3-turbo-q5_0"], "large-v3-turbo-q5_0"));
        assert!(!tinyasr_covers_whisper(&["medium"], "large-v3-turbo-q5_0"));
        // Whisper Tiny выбрана человеком: его выбор
        assert!(!tinyasr_covers_whisper(&["tiny"], "tiny"));
    }
}
