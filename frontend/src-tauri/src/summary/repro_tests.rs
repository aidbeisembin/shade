//! Стенд «итоги на настоящей модели»: прогон того же пути, что у кнопки «Подвести итоги»
//! (generate_meeting_summary + сборка результата), на встречах разной длины и языка.
//! Текст встреч вымышленный: строки заглушек `src/dev/mock-tauri/fixtures` (meetings.ts,
//! demo-en.ts), выгружены в `tests/fixtures/summary/{ru,en}.txt`.
//!
//! В CI не идёт (нужна модель 1-2,6 ГБ и минуты на прогон). Запуск:
//!   SHADE_SUMMARY_DATA=<папка данных с models/summary/*.gguf> \
//!   SHADE_LLAMA_HELPER=/Applications/Shade.app/Contents/MacOS/llama-helper \
//!   [SHADE_SUMMARY_MODEL=qwen3.5:4b] [SHADE_SUMMARY_CASES=ru2,en15] \
//!   cargo test -p shade --lib summary::service::repro_tests -- --ignored --nocapture --test-threads=1
//! Итог каждого случая печатается строкой `REPRO <случай> | ok|err | ...`.

use super::*;
use crate::summary::llm_client::LLMProvider;
use crate::summary::processor::generate_meeting_summary;
use std::path::PathBuf;
use std::time::Instant;

const RU: &str = include_str!("../../tests/fixtures/summary/ru.txt");
const EN: &str = include_str!("../../tests/fixtures/summary/en.txt");

/// Примерно столько знаков в минуту даёт распознавание живой речи (ru и en близки).
const CHARS_PER_MINUTE: usize = 900;

/// Встреча на `minutes` минут: строки набора по кругу, пока не наберётся нужная длина.
pub(crate) fn meeting_text(lines: &[&str], minutes: usize) -> String {
    let target = minutes * CHARS_PER_MINUTE;
    let mut out = String::new();
    let mut i = 0;
    while out.chars().count() < target {
        out.push_str(lines[i % lines.len()]);
        out.push('\n');
        i += 1;
    }
    out
}

fn lines(src: &str) -> Vec<&str> {
    src.lines().filter(|l| !l.trim().is_empty()).collect()
}

/// Русская и английская реплики вперемешку, как на созвоне с иностранным коллегой.
fn mixed(minutes: usize) -> String {
    let ru = lines(RU);
    let en = lines(EN);
    let interleaved: Vec<&str> = ru
        .iter()
        .zip(en.iter())
        .flat_map(|(a, b)| [*a, *b])
        .collect();
    meeting_text(&interleaved, minutes)
}

struct Case {
    name: &'static str,
    text: String,
    language: Option<&'static str>,
}

fn cases() -> Vec<Case> {
    let ru = lines(RU);
    let en = lines(EN);
    vec![
        Case { name: "ru2", text: meeting_text(&ru, 2), language: Some("ru") },
        Case { name: "ru15", text: meeting_text(&ru, 15), language: Some("ru") },
        Case { name: "ru60", text: meeting_text(&ru, 60), language: Some("ru") },
        Case { name: "en2", text: meeting_text(&en, 2), language: Some("en") },
        Case { name: "en15", text: meeting_text(&en, 15), language: Some("en") },
        Case { name: "en60", text: meeting_text(&en, 60), language: Some("en") },
        Case { name: "mix15", text: mixed(15), language: Some("ru") },
        Case { name: "one-line", text: format!("{}\n", ru[1]), language: Some("ru") },
        Case { name: "two-lines", text: format!("{}\n{}\n", ru[0], ru[1]), language: Some("ru") },
        Case { name: "empty", text: String::new(), language: Some("ru") },
    ]
}

async fn run_builtin(data_dir: &PathBuf, model: &str, case: &Case) -> (Result<String, String>, f64, i64) {
    let template = templates::get_template("standard_meeting").expect("шаблон standard_meeting");
    let model_def = crate::summary::summary_engine::models::get_model_by_name(model).expect("модель в списке");
    let threshold = model_def.context_size.saturating_sub(300) as usize;
    let client = reqwest::Client::new();
    let detected = SummaryService::detect_summary_language_from_text(&case.text);
    let started = Instant::now();
    let result = generate_meeting_summary(
        &client,
        &LLMProvider::BuiltInAI,
        model,
        "",
        &case.text,
        "",
        "standard_meeting",
        &template,
        threshold,
        None,
        None,
        None,
        None,
        None,
        Some(data_dir),
        None,
        case.language,
        detected.as_deref(),
        None,
    )
    .await;
    let secs = started.elapsed().as_secs_f64();
    match result {
        Ok(generated) => {
            let chunks = generated.successful_chunk_count;
            let source = build_summary_cache_source(
                &case.text, "", "standard_meeting", &template_cache_fingerprint(&template),
                threshold, "builtin-ai", model, None, None, None, None, None,
            );
            let saved = build_summary_result_json(
                &generated.final_markdown,
                &generated.english_markdown,
                source,
                case.language,
                generated.reasoning_stripped,
                generated.normalization_fallback,
            )
            .map(|json| json["markdown"].as_str().unwrap_or_default().to_string());
            (saved, secs, chunks)
        }
        Err(e) => (Err(e), secs, 0),
    }
}

fn report(name: &str, result: &Result<String, String>, secs: f64, chunks: i64) {
    match result {
        Ok(md) => {
            let head: String = md.lines().take(3).collect::<Vec<_>>().join(" / ");
            println!(
                "REPRO {name} | ok | {secs:.0} s | частей {chunks} | {} знаков | {}",
                md.chars().count(),
                head.chars().take(120).collect::<String>()
            );
        }
        Err(e) => println!("REPRO {name} | err | {secs:.0} s | {e}"),
    }
}

fn wanted(name: &str) -> bool {
    match std::env::var("SHADE_SUMMARY_CASES") {
        Ok(list) if !list.trim().is_empty() => list.split(',').any(|c| c.trim() == name),
        _ => true,
    }
}

#[tokio::test]
#[ignore = "нужна настоящая модель итогов и llama-helper"]
async fn builtin_model_cases() {
    let data_dir = PathBuf::from(std::env::var("SHADE_SUMMARY_DATA").expect("SHADE_SUMMARY_DATA"));
    let model = std::env::var("SHADE_SUMMARY_MODEL").unwrap_or_else(|_| "qwen3.5:4b".to_string());
    for case in cases() {
        if !wanted(case.name) {
            continue;
        }
        println!("REPRO-START {} ({} знаков)", case.name, case.text.chars().count());
        let (result, secs, chunks) = run_builtin(&data_dir, &model, &case).await;
        report(case.name, &result, secs, chunks);
    }
}

/// Модель не скачана: пустая папка данных. И модель ещё качается: файл есть, но обрезан
/// (загрузка пишет прямо в итоговый файл и дописывает его при возобновлении).
#[tokio::test]
#[ignore = "нужен llama-helper и настоящий файл модели для обрезанной копии"]
async fn model_missing_and_partial() {
    let model = std::env::var("SHADE_SUMMARY_MODEL").unwrap_or_else(|_| "qwen3.5:4b".to_string());
    let def = crate::summary::summary_engine::models::get_model_by_name(&model).unwrap();
    let ru = lines(RU);
    let case = Case { name: "ru2", text: meeting_text(&ru, 2), language: Some("ru") };

    let empty = tempfile::tempdir().unwrap();
    let (result, secs, chunks) = run_builtin(&empty.path().to_path_buf(), &model, &case).await;
    report("model-missing", &result, secs, chunks);

    let src = PathBuf::from(std::env::var("SHADE_SUMMARY_DATA").expect("SHADE_SUMMARY_DATA"))
        .join("models/summary")
        .join(&def.gguf_file);
    let partial = tempfile::tempdir().unwrap();
    let dir = partial.path().join("models/summary");
    std::fs::create_dir_all(&dir).unwrap();
    let mut bytes = std::fs::read(&src).unwrap();
    bytes.truncate(bytes.len() / 3);
    std::fs::write(dir.join(&def.gguf_file), bytes).unwrap();
    let (result, secs, chunks) = run_builtin(&partial.path().to_path_buf(), &model, &case).await;
    report("model-downloading", &result, secs, chunks);
}

/// Облако: неверный ключ (настоящий ответ OpenAI) и нет сети (адрес, который никто не слушает).
/// Ключ вымышленный, текст запроса из набора, ничего личного наружу не уходит.
#[tokio::test]
#[ignore = "ходит в сеть"]
async fn cloud_cases() {
    let template = templates::get_template("standard_meeting").unwrap();
    let ru = lines(RU);
    let text = meeting_text(&ru, 2);
    let client = reqwest::Client::new();
    for (name, provider, key, endpoint) in [
        ("cloud-wrong-key", LLMProvider::OpenAI, "sk-shade-test-invalid", None),
        ("cloud-offline", LLMProvider::CustomOpenAI, "x", Some("http://127.0.0.1:9/v1")),
    ] {
        let started = Instant::now();
        let result = generate_meeting_summary(
            &client, &provider, "gpt-4o-mini", key, &text, "", "standard_meeting", &template,
            100000, None, endpoint, None, None, None, None, None, Some("ru"), Some("ru"), None,
        )
        .await
        .map(|g| g.final_markdown);
        report(name, &result, started.elapsed().as_secs_f64(), 0);
    }
}
