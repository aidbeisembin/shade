//! Память Metal у Whisper (Shade). whisper.cpp заводит Metal заново на каждое состояние
//! (`create_state`, то есть на каждый кусок речи). До правки `vendor/whisper-rs-sys` после каждого
//! раза оставались исходник шейдеров (384 КБ) и сотни временных объектов: за встречи набегали гигабайты.
//!
//! Меряет дочерний процесс (этот же файл тестов с одним тестом): соседние тесты не искажают счёт.
//! Поток без autorelease pool, как рабочие потоки tokio в приложении.
//! Нет Metal (виртуальная машина): пропуск, `SHADE_REQUIRE_METAL=1` делает его ошибкой.
//! Виртуальная видеокарта (машины GitHub): её драйвер сам копит память на каждый цикл, эти объекты
//! не считаются. Что счёт при этом не ослеп, проверяет `meter_sees_a_shader_sized_leak`.
//! Whisper целиком: `SHADE_GUARD_MODELS_DIR` (папка с `ggml-tiny.bin`), без неё пропуск,
//! `SHADE_REQUIRE_WHISPER=1` делает его ошибкой.

use std::collections::HashMap;
use std::ffi::c_void;
use std::process::Command;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

/// Первые циклы заполняют кэши Metal и в счёт не идут.
const WARMUP: usize = 5;
const CYCLES: usize = 20;
/// Утечка была около 400 КБ и 380 блоков на цикл.
const MAX_BYTES_PER_CYCLE: i64 = 32 * 1024;
const MAX_BLOCKS_PER_CYCLE: i64 = 40;
/// Исходник шейдеров, который терялся на каждом куске речи.
const SHADER_SOURCE_BYTES: usize = 384 * 1024;
/// Драйвер виртуальной видеокарты macOS: на настоящем Mac его нет.
const VIRTUAL_GPU_DRIVER: &str = "AppleParavirtGPUMetalIOGPUFamily";

/// Объекты в памяти процесса: имя класса с библиотекой → (штук, байт).
type Heap = HashMap<String, (i64, i64)>;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct MallocStatistics {
    blocks_in_use: u32,
    size_in_use: usize,
    max_size_in_use: usize,
    size_allocated: usize,
}

extern "C" {
    fn malloc_zone_statistics(zone: *mut c_void, stats: *mut MallocStatistics);
    fn ggml_backend_metal_init() -> *mut c_void;
    fn ggml_backend_free(backend: *mut c_void);
    fn ggml_backend_metal_buffer_type() -> *mut c_void;
    fn ggml_backend_buft_get_max_size(buft: *mut c_void) -> usize;
}

fn in_use() -> (i64, i64) {
    let mut s = MallocStatistics::default();
    // SAFETY: нулевая зона значит «все зоны», структура совпадает с malloc_statistics_t
    unsafe { malloc_zone_statistics(std::ptr::null_mut(), &mut s) };
    (s.size_in_use as i64, i64::from(s.blocks_in_use))
}

/// Прирост занятой памяти на один цикл: байты и блоки. Много осталось: печатает, что именно.
fn growth(mut cycle: impl FnMut()) -> (i64, i64) {
    (0..WARMUP).for_each(|_| cycle());
    // Первый снимок занимает место под второй: сам `before` не попадает в прирост
    let placeholder = heap_classes();
    let before = heap_classes();
    drop(placeholder);
    let (bytes, blocks) = in_use();
    (0..CYCLES).for_each(|_| cycle());
    let (bytes_after, blocks_after) = in_use();
    let after = heap_classes();
    let total = if after.keys().any(|class| class.ends_with(VIRTUAL_GPU_DRIVER)) {
        growth_without_virtual_gpu(&before, &after)
    } else {
        (bytes_after - bytes, blocks_after - blocks)
    };
    let g = (total.0 / CYCLES as i64, total.1 / CYCLES as i64);
    if g.0 > MAX_BYTES_PER_CYCLE || g.1 > MAX_BLOCKS_PER_CYCLE {
        print_heap_growth(&before, &after);
    }
    g
}

/// Прирост по снимкам объектов (байты и штуки) без памяти драйвера виртуальной видеокарты.
fn growth_without_virtual_gpu(before: &Heap, after: &Heap) -> (i64, i64) {
    let own = |heap: &Heap| {
        heap.iter()
            .filter(|(class, _)| !class.ends_with(VIRTUAL_GPU_DRIVER))
            .fold((0, 0), |sum, (_, (count, bytes))| (sum.0 + bytes, sum.1 + count))
    };
    let (b, a) = (own(before), own(after));
    (a.0 - b.0, a.1 - b.1)
}

/// Объекты в памяти процесса по классам (системная утилита `heap`): имя → (штук, байт).
fn heap_classes() -> Heap {
    let Ok(out) = Command::new("/usr/bin/heap").arg(std::process::id().to_string()).output() else {
        return HashMap::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut it = line.split_whitespace();
            let (count, bytes) = (it.next()?.parse().ok()?, it.next()?.parse().ok()?);
            it.next()?.parse::<f64>().ok()?;
            Some((it.collect::<Vec<_>>().join(" "), (count, bytes)))
        })
        .collect()
}

fn print_heap_growth(before: &Heap, after: &Heap) {
    let mut grown: Vec<_> = after
        .iter()
        .map(|(class, (count, bytes))| {
            let (c0, b0) = before.get(class).copied().unwrap_or_default();
            (bytes - b0, count - c0, class)
        })
        .filter(|(_, count, _)| *count >= CYCLES as i64 / 2)
        .collect();
    grown.sort_by_key(|g| -g.0);
    for (bytes, count, class) in grown.iter().take(25) {
        println!("STAYS +{bytes} bytes, +{count} objects in {CYCLES} cycles: {class}");
    }
}

/// Запускает измерение в своём процессе: два числа после `GROWTH`. `None`: дочерний тест сообщил,
/// что мерить не на чем.
fn measure(child: &str) -> Option<(i64, i64)> {
    let out = Command::new(std::env::current_exe().expect("test binary"))
        .args(["--exact", &format!("whisper_engine::metal_leak_tests::{child}"), "--ignored", "--nocapture"])
        .output()
        .expect("child test");
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(out.status.success(), "{child} failed:\n{text}\n{}", String::from_utf8_lossy(&out.stderr));
    if text.contains("NO_METAL") {
        return None;
    }
    let line = text.lines().find_map(|l| l.split("GROWTH ").nth(1)).unwrap_or_else(|| panic!("no result:\n{text}"));
    text.lines().filter(|l| l.contains("STAYS ")).for_each(|l| println!("{l}"));
    let gpu = String::from_utf8_lossy(&out.stderr).lines().find_map(|l| l.split("GPU name:").nth(1).map(str::trim).map(String::from));
    println!("{child}: GPU {}", gpu.as_deref().unwrap_or("unknown"));
    let mut it = line.split_whitespace().map(|n| n.parse::<i64>().expect("number"));
    Some((it.next().unwrap(), it.next().unwrap()))
}

fn assert_flat(what: &str, (bytes, blocks): (i64, i64)) {
    println!("{what}: {bytes} bytes, {blocks} blocks per cycle");
    assert!(bytes <= MAX_BYTES_PER_CYCLE, "{what}: {bytes} bytes stay after each cycle");
    assert!(blocks <= MAX_BLOCKS_PER_CYCLE, "{what}: {blocks} blocks stay after each cycle");
}

#[test]
#[ignore = "measured in its own process by metal_backend_frees_its_memory"]
fn child_metal_backend() {
    // SAFETY: функции ggml-metal.h и ggml-backend.h, указатель освобождается один раз
    unsafe {
        let first = ggml_backend_metal_init();
        if first.is_null() {
            println!("NO_METAL");
            return;
        }
        ggml_backend_free(first);
        let (bytes, blocks) = growth(|| ggml_backend_free(ggml_backend_metal_init()));
        println!("GROWTH {bytes} {blocks}");
    }
}

/// Контроль счёта: Metal исправен, а на каждом цикле нарочно теряется блок размером с исходник шейдеров.
#[test]
#[ignore = "measured in its own process by meter_sees_a_shader_sized_leak"]
fn child_metal_backend_with_leak() {
    // SAFETY: как в child_metal_backend
    unsafe {
        let first = ggml_backend_metal_init();
        if first.is_null() {
            println!("NO_METAL");
            return;
        }
        ggml_backend_free(first);
        let (bytes, blocks) = growth(|| {
            ggml_backend_free(ggml_backend_metal_init());
            std::mem::forget(std::hint::black_box(vec![1u8; SHADER_SOURCE_BYTES]));
        });
        println!("GROWTH {bytes} {blocks}");
    }
}

/// Две модели Whisper грузятся или выгружаются одновременно: каждая берёт и отпускает видеокарту.
/// До правки счётчик был без замка, и вторая видела «пустую» видеокарту (размер буфера 0).
#[test]
#[ignore = "run in its own process by metal_device_is_shared_safely"]
fn child_metal_device_threads() {
    // SAFETY: функции ggml-metal.h и ggml-backend.h; тип буфера живёт до конца процесса.
    // Первый запуск регистрирует видеокарту: до него тип буфера ссылается в никуда
    unsafe {
        let first = ggml_backend_metal_init();
        if first.is_null() {
            println!("NO_METAL");
            return;
        }
        ggml_backend_free(first);
    }
    let threads: Vec<_> = (0..4)
        .map(|_| {
            std::thread::spawn(|| {
                (0..5_000)
                    .filter(|_| unsafe { ggml_backend_buft_get_max_size(ggml_backend_metal_buffer_type()) } == 0)
                    .count() as i64
            })
        })
        .collect();
    let lost: i64 = threads.into_iter().map(|t| t.join().expect("thread")).sum();
    println!("GROWTH {lost} 0");
}

#[test]
#[ignore = "measured in its own process by whisper_piece_frees_its_memory"]
fn child_whisper_piece() {
    let model = std::path::Path::new(&std::env::var("SHADE_GUARD_MODELS_DIR").unwrap()).join("ggml-tiny.bin");
    let ctx = WhisperContext::new_with_params(&model.to_string_lossy(), WhisperContextParameters::default()).expect("model");
    // Две секунды тона: текст не важен, важен весь путь куска, от состояния до распознавания
    let audio: Vec<f32> = (0..32_000).map(|i| (i as f32 * 0.17).sin() * 0.2).collect();
    let (bytes, blocks) = growth(|| {
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        ctx.create_state().expect("state").full(params, &audio).expect("recognition");
    });
    println!("GROWTH {bytes} {blocks}");
}

#[test]
fn metal_backend_frees_its_memory() {
    match measure("child_metal_backend") {
        Some(g) => assert_flat("metal backend", g),
        None => {
            assert!(std::env::var("SHADE_REQUIRE_METAL").is_err(), "Metal is required but not available");
            eprintln!("skipped: no Metal device");
        }
    }
}

/// Прежняя утечка на этой же видеокарте была бы замечена, в том числе на виртуальной.
#[test]
fn meter_sees_a_shader_sized_leak() {
    match measure("child_metal_backend_with_leak") {
        Some((bytes, blocks)) => {
            println!("control leak: {bytes} bytes, {blocks} blocks per cycle");
            let lost = SHADER_SOURCE_BYTES as i64;
            assert!(bytes >= lost * 9 / 10, "a leak of {lost} bytes per cycle is seen as {bytes}");
        }
        None => {
            assert!(std::env::var("SHADE_REQUIRE_METAL").is_err(), "Metal is required but not available");
            eprintln!("skipped: no Metal device");
        }
    }
}

#[test]
fn only_the_virtual_gpu_driver_is_left_out() {
    let heap = |rows: &[(&str, i64, i64)]| rows.iter().map(|(class, count, bytes)| (class.to_string(), (*count, *bytes))).collect::<Heap>();
    let driver = format!("AppleParavirtAllocator ObjC {VIRTUAL_GPU_DRIVER}");
    let before = heap(&[(&driver, 10, 1_000), ("non-object", 100, 5_000)]);
    let after = heap(&[(&driver, 1_690, 7_742_440), ("non-object", 120, 7_869_320), ("IOGPUMetalResource ObjC IOGPU", 14, 4_256)]);
    assert_eq!(growth_without_virtual_gpu(&before, &after), (7_868_576, 34));
}

#[test]
fn metal_device_is_shared_safely() {
    match measure("child_metal_device_threads") {
        Some((lost, _)) => assert_eq!(lost, 0, "the Metal device disappeared {lost} times under parallel use"),
        None => {
            assert!(std::env::var("SHADE_REQUIRE_METAL").is_err(), "Metal is required but not available");
            eprintln!("skipped: no Metal device");
        }
    }
}

#[test]
fn whisper_piece_frees_its_memory() {
    if std::env::var("SHADE_GUARD_MODELS_DIR").is_err() {
        assert!(std::env::var("SHADE_REQUIRE_WHISPER").is_err(), "SHADE_GUARD_MODELS_DIR is required");
        eprintln!("skipped: SHADE_GUARD_MODELS_DIR is not set");
        return;
    }
    assert_flat("whisper piece", measure("child_whisper_piece").expect("Whisper runs without Metal too"));
}
