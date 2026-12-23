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
/// недоступной GigaAM запись идёт на замене, и выгружать после записи надо именно её.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineKind {
    Whisper,
    Parakeet,
    Gigaam,
}

impl EngineKind {
    /// Из `transcript_settings.provider`: всё незнакомое идёт на Whisper, как в оригинале.
    pub fn from_provider(provider: &str) -> Self {
        match provider {
            "parakeet" => EngineKind::Parakeet,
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

/// Решение, на каком движке пойдёт запись, если выбрана GigaAM. Чистая функция: проверки
/// готовности делает вызывающий и только по нужде (Whisper проверяется, лишь если GigaAM не
/// готова). При сомнении запись идёт: на Whisper, если есть скачанная модель, иначе на Parakeet.
/// Ни одного движка: ошибка с причиной GigaAM (её человек и чинит).
pub fn choose_gigaam_or_fallback(
    gigaam: Result<(), String>,
    whisper_ready: impl FnOnce() -> bool,
    parakeet_ready: impl FnOnce() -> bool,
) -> Result<(EngineKind, Option<String>), String> {
    let reason = match gigaam {
        Ok(()) => return Ok((EngineKind::Gigaam, None)),
        Err(reason) => reason,
    };
    if whisper_ready() {
        return Ok((EngineKind::Whisper, Some(reason)));
    }
    if parakeet_ready() {
        return Ok((EngineKind::Parakeet, Some(reason)));
    }
    Err(format!("{} No other speech model is downloaded.", reason))
}

/// Модель Whisper, которой GigaAM заменяется: turbo по умолчанию, иначе любая скачанная.
const FALLBACK_WHISPER_MODEL: &str = "large-v3-turbo-q5_0";

/// Загружает Whisper для замены GigaAM, не глядя на настройку движка. `false`: ни одной
/// скачанной модели или ядро её не загрузило.
async fn load_fallback_whisper() -> bool {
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
        .filter(|m| matches!(m.status, crate::whisper_engine::ModelStatus::Available))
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

/// Проверка GigaAM перед записью с заменой на Whisper или Parakeet. О замене интерфейс узнаёт
/// событием `transcription-engine-fallback` (from, to, kind, reason): запись идёт, человек видит причину.
async fn validate_gigaam_with_fallback<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    info!("🔍 Validating GigaAM model...");
    let gigaam = crate::gigaam_engine::commands::gigaam_validate_model_ready().await;
    let kind_of_problem = gigaam.as_ref().err().map(|e| e.kind());
    let gigaam = gigaam.map(|_| ()).map_err(|e| e.to_string());

    let mut whisper_loaded = false;
    let mut parakeet_loaded = false;
    // Проверки замены асинхронные: сначала готовим их результат, но только при отказе GigaAM
    if gigaam.is_err() {
        whisper_loaded = load_fallback_whisper().await;
        if !whisper_loaded {
            parakeet_loaded = crate::parakeet_engine::commands::parakeet_init().await.is_ok()
                && crate::parakeet_engine::commands::parakeet_validate_model_ready().await.is_ok();
        }
    }
    let (kind, fallback_reason) = choose_gigaam_or_fallback(gigaam, || whisper_loaded, || parakeet_loaded)?;
    if let Some(reason) = fallback_reason {
        warn!("GigaAM is not ready ({}), recording uses {:?}", reason, kind);
        let _ = app.emit(
            "transcription-engine-fallback",
            serde_json::json!({
                "from": crate::gigaam_engine::GIGAAM_PROVIDER,
                "to": kind.provider(),
                "kind": kind_of_problem.unwrap_or("load_failed"),
                "reason": reason,
            }),
        );
    } else {
        info!("✅ GigaAM model is ready");
    }
    set_live_engine_kind(Some(kind));
    Ok(())
}

// ============================================================================
// TRANSCRIPTION ENGINE ENUM
// ============================================================================

// Transcription engine abstraction to support multiple providers
pub enum TranscriptionEngine {
    Whisper(Arc<crate::whisper_engine::WhisperEngine>),  // Direct access (backward compat)
    Parakeet(Arc<crate::parakeet_engine::ParakeetEngine>), // Direct access (backward compat)
    Gigaam(Arc<crate::gigaam_engine::GigaamEngine>),       // Russian, ONNX (Shade)
    Provider(Arc<dyn TranscriptionProvider>),  // Trait-based (preferred for new code)
}

impl TranscriptionEngine {
    /// Check if the engine has a model loaded
    pub async fn is_model_loaded(&self) -> bool {
        match self {
            Self::Whisper(engine) => engine.is_model_loaded().await,
            Self::Parakeet(engine) => engine.is_model_loaded().await,
            Self::Gigaam(engine) => engine.is_model_loaded().await,
            Self::Provider(provider) => provider.is_model_loaded().await,
        }
    }

    /// Get the current model name
    pub async fn get_current_model(&self) -> Option<String> {
        match self {
            Self::Whisper(engine) => engine.get_current_model().await,
            Self::Parakeet(engine) => engine.get_current_model().await,
            Self::Gigaam(engine) => engine.get_current_model().await,
            Self::Provider(provider) => provider.get_current_model().await,
        }
    }

    /// Get the provider name for logging
    pub fn provider_name(&self) -> &str {
        match self {
            Self::Whisper(_) => "Whisper (direct)",
            Self::Parakeet(_) => "Parakeet (direct)",
            Self::Gigaam(_) => "GigaAM (direct)",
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
        crate::gigaam_engine::GIGAAM_PROVIDER => validate_gigaam_with_fallback(app).await,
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
                None => Err("GigaAM was not validated before recording. This should not happen.".to_string()),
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
        assert_eq!(EngineKind::from_provider("gigaam"), EngineKind::Gigaam);
        assert_eq!(EngineKind::from_provider("parakeet"), EngineKind::Parakeet);
        assert_eq!(EngineKind::from_provider("localWhisper"), EngineKind::Whisper);
        // Незнакомое (облачные провайдеры оригинала) уходит на Whisper, как раньше
        assert_eq!(EngineKind::from_provider("deepgram"), EngineKind::Whisper);
        for kind in [EngineKind::Whisper, EngineKind::Parakeet, EngineKind::Gigaam] {
            assert_eq!(EngineKind::from_provider(kind.provider()), kind);
        }
    }

    #[test]
    fn gigaam_ready_is_used_without_checking_others() {
        let r = choose_gigaam_or_fallback(Ok(()), || panic!("whisper not checked"), || panic!("parakeet not checked"));
        assert_eq!(r, Ok((EngineKind::Gigaam, None)));
    }

    #[test]
    fn missing_or_damaged_gigaam_falls_back_to_whisper_with_reason() {
        let r = choose_gigaam_or_fallback(Err("GigaAM model files are damaged".into()), || true, || panic!("not needed"));
        assert_eq!(r, Ok((EngineKind::Whisper, Some("GigaAM model files are damaged".to_string()))));
    }

    #[test]
    fn without_whisper_falls_back_to_parakeet() {
        let r = choose_gigaam_or_fallback(Err("GigaAM model is not downloaded".into()), || false, || true);
        assert_eq!(r.unwrap().0, EngineKind::Parakeet);
    }

    #[test]
    fn no_engine_at_all_is_an_error_with_the_gigaam_reason() {
        let r = choose_gigaam_or_fallback(Err("GigaAM model is not downloaded.".into()), || false, || false);
        let e = r.unwrap_err();
        assert!(e.contains("GigaAM model is not downloaded"), "{e}");
    }
}
