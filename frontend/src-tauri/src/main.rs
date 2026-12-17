#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

use log;

fn main() {
    std::env::set_var("RUST_LOG", "info");
    // Консоль как раньше (env_logger) плюс файл журнала с ротацией, без текста встреч (shade_diag.rs)
    app_lib::shade_diag::init_logging();

    // Async logger will be initialized lazily when first needed (after Tauri runtime starts)
    log::info!("Starting application...");
    app_lib::run();
}
