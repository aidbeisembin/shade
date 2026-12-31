//! Сторож журнала: в журнал не попадают текст реплик, итогов и названия встреч.
//!
//! Разбирает исходники ядра на токены и смотрит каждое значение, которое подставляется в вызов
//! журнала. Пропускает только то, что текстом быть не может (длина, счётчик, id, время, имя модели
//! или устройства, ошибка, путь: последние два чистит `shade_diag::scrub`), и то, что разобрано
//! руками и записано в `tests/fixtures/log-values.txt`. Новое имя переменной не проходит само:
//! прежний сторож искал плохие имена и пропустил `cleaned_text`, `meeting_name`, `final_result`.
//!
//! Отдельно тексты ошибок (`anyhow!`, `Err(format!(…))`): они доходят до журнала через `{e}`,
//! поэтому переменную с текстом в них нельзя ставить без длины.
//!
//! Упал тест: если это текст или название, пишите длину (`text.chars().count()`) или id. Если
//! точно нет, добавьте строку из сообщения в `log-values.txt`.
//! Чего не видит: текст, спрятанный за разрешённым именем (`let model = &title`).

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use once_cell::sync::Lazy;
use proc_macro2::{Delimiter, TokenStream, TokenTree};
use regex::Regex;

const JOURNAL: &[&str] = &[
    "trace", "debug", "info", "warn", "error", "log", "event", "log_trace", "log_debug", "log_info", "log_warn", "log_error",
    "perf_debug", "perf_trace", "async_debug", "async_info", "async_warn", "batch_audio_metric", "print", "println", "eprint",
    "eprintln", "dbg",
];
const ERRORS: &[&str] = &["anyhow", "bail", "ensure"];
/// `format!` внутри этих вызовов становится текстом ошибки.
const ERROR_CALLS: &[&str] = &["Err", "map_err", "context", "with_context", "ok_or", "ok_or_else"];

static REVIEWED: &str = include_str!("../tests/fixtures/log-values.txt");

/// Последнее имя в записи `a.b.name`: по нему видно, что это не текст.
static PLAIN_NAME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(concat!(
        r"^(?:e|err|error|\w+_err|\w+_error|error_msg",
        r"|\w*_?id|i|n|idx|\w+_idx|index|count|\w+_count|attempt|\w+_attempts|total|\w+_total",
        r"|\w+_(?:ms|secs?|seconds|mb|gb|kb|bytes|size|rate|hz|percent|pct|samples|frames|chunks|segments|windows|tokens|len|ratio|workers|mbps|celsius)",
        r"|(?:ms|secs|seconds|bytes|size|samples|channels|frames|chunks|duration|confidence|energy|rms|peak|ratio|progress|percent|elapsed|timeout|status|version)",
        r"|is_\w+|has_\w+",
        r"|model|\w+_model|\w*model_name|endpoint|\w+_endpoint|url|\w+_url|provider|\w*_provider|engine_name|device|\w*device_name|device_type|device_kind|\w+_device|\w+_device_kind",
        // Пути: scrub оставляет от них только своё имя файла
        r"|path|\w+_path|\w+_path_str|dir|\w+_dir|folder|\w+_folder)$"
    ))
    .unwrap()
});
/// Число или признак вместо самого значения.
static MEASURE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\.(?:len|count|is_some|is_none|is_empty|is_ok|is_err|elapsed|as_millis|as_secs|as_secs_f32|as_secs_f64|status|word_count)\(\)$").unwrap()
});
static NUMBER_CAST: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bas (?:f32|f64|usize|isize|[ui](?:8|16|32|64|128))\b").unwrap());
static CONSTANT: Lazy<Regex> = Lazy::new(|| Regex::new(r"^&?(?:\w+::)*[A-Z][A-Z0-9_]+$").unwrap());
static PATH_TAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[&*]*((?:\w+(?:::|\.))*\w+?)(?:\.(?:display|as_str|clone|as_ref|to_string)\(\))*$").unwrap());
/// Имена, за которыми стоит текст: в ошибках ищем только их, иначе пришлось бы разбирать все.
static TEXT_WORD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:^|[^a-z])(?:text|title|transcripts?|content|body|summary|markdown|prompt|query|message|reply|response|response_json|stdout|stderr|raw|meeting_name|folder_name|line)(?:$|[^a-z])").unwrap()
});
static CAPTURE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\{([A-Za-z_]\w*)(?::[^{}]*)?\}").unwrap());

#[derive(Debug)]
struct Value {
    line: usize,
    /// Выражение без пробелов: `chunk.data.len()`
    expr: String,
    /// То же, но видно только верхний уровень: внутренности скобок убраны
    top: String,
    in_error: bool,
}

fn spell(tokens: &[TokenTree], inside: bool) -> String {
    let mut out = String::new();
    for t in tokens {
        let piece = match t {
            TokenTree::Group(g) => {
                let inner = if inside { spell(&g.stream().into_iter().collect::<Vec<_>>(), true) } else { String::new() };
                match g.delimiter() {
                    Delimiter::Parenthesis => format!("({inner})"),
                    Delimiter::Bracket => format!("[{inner}]"),
                    Delimiter::Brace => format!("{{{inner}}}"),
                    Delimiter::None => inner,
                }
            }
            other => other.to_string(),
        };
        let word = |c: char| c.is_alphanumeric() || c == '_';
        if out.chars().next_back().is_some_and(word) && piece.chars().next().is_some_and(word) {
            out.push(' ');
        }
        out.push_str(&piece);
    }
    out
}

fn is_punct(t: Option<&TokenTree>, c: char) -> bool {
    matches!(t, Some(TokenTree::Punct(p)) if p.as_char() == c)
}

/// Значения одного вызова: аргументы после строки и `{имя}` внутри неё.
fn values_of(args: TokenStream, line: usize, in_error: bool, out: &mut Vec<Value>) {
    let tokens: Vec<TokenTree> = args.into_iter().collect();
    // Тело macro_rules: `$($arg)*`
    if is_punct(tokens.first(), '$') {
        return;
    }
    let mut parts: Vec<Vec<TokenTree>> = vec![Vec::new()];
    for t in tokens {
        if is_punct(Some(&t), ',') { parts.push(Vec::new()) } else { parts.last_mut().unwrap().push(t) }
    }
    let text = |p: &Vec<TokenTree>| match p.as_slice() {
        [TokenTree::Literal(l)] => Some(l.to_string()).filter(|s| s.contains('"')),
        _ => None,
    };
    // До строки формата бывают уровень и `target: "…"`; нет строки вовсе (`dbg!(x)`) - смотрим всё
    let from = match parts.iter().position(|p| text(p).is_some()) {
        Some(at) => {
            let format = text(&parts[at]).unwrap().replace("{{", "").replace("}}", "");
            for c in CAPTURE.captures_iter(&format) {
                out.push(Value { line, expr: c[1].to_string(), top: c[1].to_string(), in_error });
            }
            at + 1
        }
        None => 0,
    };
    for part in parts.into_iter().skip(from).filter(|p| !p.is_empty()) {
        // Именованный аргумент: `name = value`
        let part = if matches!(part[0], TokenTree::Ident(_)) && is_punct(part.get(1), '=') && !is_punct(part.get(2), '=') { &part[2..] } else { &part[..] };
        out.push(Value { line, expr: spell(part, true), top: spell(part, false), in_error });
    }
}

/// `#[cfg(test)]`, `#[cfg(all(test, …))]`, `#[test]`: в приложение не попадает.
fn is_test_attribute(t: &TokenTree) -> bool {
    let TokenTree::Group(g) = t else { return false };
    let s = spell(&g.stream().into_iter().collect::<Vec<_>>(), true);
    s == "test" || s == "tokio::test" || s.starts_with("tokio::test(") || s == "cfg(test)" || s.starts_with("cfg(all(test,")
}

fn walk(stream: TokenStream, in_error: bool, out: &mut Vec<Value>, test_files: &mut BTreeSet<String>) {
    let tokens: Vec<TokenTree> = stream.into_iter().collect();
    let mut i = 0;
    while i < tokens.len() {
        if is_punct(tokens.get(i), '#') && tokens.get(i + 1).is_some_and(is_test_attribute) {
            // Пропускаем то, к чему относится атрибут: до тела в фигурных скобках или до `;`
            let mut name = None;
            i += 2;
            while i < tokens.len() {
                match &tokens[i] {
                    TokenTree::Ident(word) if word == "mod" => name = tokens.get(i + 1).map(|t| t.to_string()),
                    TokenTree::Group(g) if g.delimiter() == Delimiter::Brace => break,
                    TokenTree::Punct(p) if p.as_char() == ';' => {
                        test_files.extend(name.take());
                        break;
                    }
                    _ => {}
                }
                i += 1;
            }
            i += 1;
            continue;
        }
        if let (TokenTree::Ident(word), true, Some(TokenTree::Group(args))) = (&tokens[i], is_punct(tokens.get(i + 1), '!'), tokens.get(i + 2)) {
            let name = word.to_string();
            let line = word.span().start().line;
            if JOURNAL.contains(&name.as_str()) {
                values_of(args.stream(), line, false, out);
            } else if ERRORS.contains(&name.as_str()) || (in_error && name == "format") {
                values_of(args.stream(), line, true, out);
            }
        }
        if let TokenTree::Group(g) = &tokens[i] {
            let called_by = i.checked_sub(1).map(|p| tokens[p].to_string()).unwrap_or_default();
            walk(g.stream(), in_error || ERROR_CALLS.contains(&called_by.as_str()), out, test_files);
        }
        i += 1;
    }
}

fn is_safe(v: &Value) -> bool {
    if MEASURE.is_match(&v.expr) || NUMBER_CAST.is_match(&v.top) || CONSTANT.is_match(&v.expr) {
        return true;
    }
    if v.expr.parse::<f64>().is_ok() {
        return true;
    }
    if v.in_error {
        return !TEXT_WORD.is_match(&v.expr);
    }
    PATH_TAIL.captures(&v.expr).is_some_and(|c| {
        let name = c[1].rsplit(['.', ':']).next().unwrap_or("");
        // `device.name`, `model.name`: имя устройства или модели; просто `name` разбирается руками
        PLAIN_NAME.is_match(name) || Regex::new(r"(?:^|\.|_)(?:device|model|model_info|model_def|microphone|mic|speaker)\.name$").unwrap().is_match(&c[1])
    })
}

struct Found {
    entry: String,
    place: String,
}

fn check(file: &str, source: &str, test_files: &mut BTreeSet<String>) -> Vec<Found> {
    let stream: TokenStream = source.parse().unwrap_or_else(|e| panic!("{file}: не разобран: {e}"));
    let mut values = Vec::new();
    walk(stream, false, &mut values, test_files);
    values
        .iter()
        .filter(|v| !is_safe(v))
        .map(|v| Found { entry: format!("{file} | {}", v.expr), place: format!("{file}:{}", v.line) })
        .collect()
}

fn reviewed() -> BTreeSet<&'static str> {
    REVIEWED.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).collect()
}

/// Исходники, которые в приложение не собираются: старые файлы без `mod`.
const NOT_COMPILED: &[&str] = &["audio/core-old.rs", "audio/recording_saver_old.rs", "audio/stt.rs", "audio_v2/"];

fn sources() -> Vec<(String, String)> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut out = Vec::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                stack.push(path);
            } else if name.ends_with(".rs") && name != "shade_diag_guard.rs" && !NOT_COMPILED.iter().any(|skip| name.starts_with(skip)) {
                out.push((name, fs::read_to_string(&path).unwrap()));
            }
        }
    }
    out.sort();
    out
}

#[test]
fn no_meeting_text_in_logs() {
    let mut test_files = BTreeSet::new();
    let mut found = Vec::new();
    for (file, source) in sources() {
        found.extend(check(&file, &source, &mut test_files).into_iter().map(|f| (file.clone(), f)));
    }
    // `#[cfg(test)] mod x;` - файл x.rs только для тестов
    let is_test = |file: &str| {
        let parts: Vec<&str> = file.trim_end_matches(".rs").split('/').collect();
        parts.iter().any(|p| test_files.contains(*p))
    };
    found.retain(|(file, _)| !is_test(file));

    let reviewed = reviewed();
    let new: BTreeSet<String> =
        found.iter().filter(|(_, f)| !reviewed.contains(f.entry.as_str())).map(|(_, f)| format!("{}    ({})", f.entry, f.place)).collect();
    assert!(
        new.is_empty(),
        "в журнал или в текст ошибки уходит неразобранное значение. Текст и название встречи: пишите длину или id. \
         Точно не текст: добавьте строку до скобок в tests/fixtures/log-values.txt\n{}",
        new.into_iter().collect::<Vec<_>>().join("\n")
    );
    let seen: BTreeSet<&str> = found.iter().map(|(_, f)| f.entry.as_str()).collect();
    let stale: Vec<&&str> = reviewed.iter().filter(|r| !seen.contains(**r)).collect();
    assert!(stale.is_empty(), "лишние строки в log-values.txt, таких вызовов больше нет: {stale:#?}");
}

/// Макрос под другим именем (`use log::info as note`) сторож не увидел бы.
#[test]
fn journal_macros_are_known_by_name() {
    let alias = Regex::new(r"\b(?:trace|debug|info|warn|error)\s+as\s+(\w+)").unwrap();
    for (file, source) in sources() {
        for c in alias.captures_iter(&source) {
            assert!(JOURNAL.contains(&&c[1]), "{file}: макрос журнала под именем {}, добавьте его в JOURNAL", &c[1]);
        }
    }
}

/// Строки, которые до 31.12.2026 писали текст и названия: сторож обязан поймать каждую.
#[test]
fn guard_catches_the_old_leaks() {
    let leaks = [
        r#"info!("Whisper transcription complete for chunk {}: '{}' (confidence: {:.2})", chunk.chunk_id, cleaned_text, confidence);"#,
        r#"log_info!("Summary status for {}: {}, meeting_name: {:?}", meeting_id, status, response.meeting_name);"#,
        r#"log::info!("Transcription #{} result: '{}'", transcription_count, cleaned_result);"#,
        r#"log::info!("Cleaned #{}: '{}' -> '{}'", transcription_count, final_result, cleaned_result);"#,
        r#"log_info!("CALLED start_recording with meeting: {:?}", meeting_name);"#,
        r#"log_info!("called with query: '{}'", query);"#,
        r#"info!("[recovery] {folder_name}: встреча {meeting_id}");"#,
        r#"error!("FFmpeg stderr: {}", stderr);"#,
        r#"debug!("text='{}'", if trimmed.len() > 80 { &trimmed[..end] } else { trimmed });"#,
        r#"log_debug!("text='{}'", first_seg.text.chars().take(50).collect::<String>());"#,
        r#"log_debug!("First: {}", serde_json::to_string_pretty(first).unwrap_or_default());"#,
        r#"info!(target: "x", "{t}", t = text);"#,
        r#"info!("{}", &text[..limit as usize]);"#,
        r#"info!("{title:?}");"#,
        r#"dbg!(text);"#,
        r#"let r = parse(&s).with_context(|| format!("Failed to parse response: {}", response_json))?;"#,
        r#"return Err(anyhow!("Unexpected ping response: {}", response));"#,
        r#"return Err(format!("bad title {title}"));"#,
    ];
    for line in leaks {
        let found = check("x.rs", &format!("fn f() {{ {line} }}"), &mut BTreeSet::new());
        assert!(!found.is_empty(), "сторож пропустил: {line}");
    }
}

#[test]
fn guard_lets_lengths_and_ids_through() {
    let fine = [
        r#"info!("chunk {}: {} chars", chunk.chunk_id, cleaned_text.chars().count());"#,
        r#"info!("named: {}, {meeting_id}", meeting_name.is_some());"#,
        r#"warn!("copy failed: {e}");"#,
        r#"info!("{{text}} {:.1} s", samples.len() as f64 / 16000.0);"#,
        r#"return Err(anyhow!("bad response ({} bytes)", response_json.len()));"#,
        r#"let prompt = format!("{system_prompt}{text}");"#,
        r#"// info!("{}", text);"#,
    ];
    for line in fine {
        let found = check("x.rs", &format!("fn f() {{ {line}\n }}"), &mut BTreeSet::new());
        assert!(found.is_empty(), "лишнее срабатывание: {line}: {}", found[0].entry);
    }
    let test_only = r#"#[cfg(test)] mod tests { fn f() { println!("{}", text); } } #[test] fn g() { println!("{}", text); }"#;
    assert!(check("x.rs", test_only, &mut BTreeSet::new()).is_empty());
}
