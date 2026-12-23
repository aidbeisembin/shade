//! Склейка кусков записи (`.checkpoints/audio_chunk_NNN.mp4`) в один файл без сдвига времени.
//!
//! Каждый кусок кодируется отдельным запуском AAC. В начале куска 1024 служебных отсчёта
//! кодировщика (priming), в конце добивка до целого кадра в 1024 отсчёта. Настоящую длину
//! без них MP4 хранит в edit list. Склейка `-c copy` теряет edit list кусков, и служебные
//! отсчёты оказываются внутри файла: на куске 10,2 с (17 окон смеси по 600 мс) это 40 мс,
//! то есть 0,39 %, на 36 минутах 8,5 с. ffmpeg играет их как звук, и всё после первой
//! склейки уезжает позже времени реплик; стек Apple (WebKit в окне встречи) вдобавок
//! обрезает конец файла на ту же величину.
//!
//! Здесь каждый кусок декодируется, обрезается по своему edit list, и весь звук кодируется
//! один раз. Формат итога прежний: AAC-LC 192 кбит/с в MP4, моно.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{anyhow, Context, Result};
use log::{info, warn};
use rayon::prelude::*;

/// Сколько кусков декодировать одновременно.
const PARALLEL: usize = 8;

/// Кодировщики итога по порядку. `aac_at` (AudioToolbox) есть в ffmpeg для macOS и кодирует
/// в 4-5 раз быстрее: 36 минут за 5 с вместо 23 с. Если его нет или он отказал, склейка
/// повторяется с `aac`, тем же, что пишет куски.
pub fn encoders() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        &["aac_at", "aac"]
    } else {
        &["aac"]
    }
}

/// Итог склейки.
#[derive(Debug, Clone, Copy)]
pub struct Merged {
    /// Сколько отсчётов звука ушло в файл.
    pub samples: u64,
    pub encoder: &'static str,
}

/// Что именно отказало: кусок (повторять бессмысленно) или кодировщик (можно другим).
enum Failure {
    Chunk(anyhow::Error),
    Encoder(anyhow::Error),
}

pub(super) fn command(ffmpeg: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(ffmpeg);
    // Без окна консоли на Windows, как у остальных вызовов ffmpeg
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

pub(super) fn first_line(stderr: &str) -> String {
    stderr
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("ffmpeg завершился с ошибкой")
        .to_string()
}

// ---------------------------------------------------------------------------
// Edit list

/// Тело первого блока `kind` на этом уровне MP4. None, если блока нет или размеры битые.
fn child<'a>(mut data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    while data.len() >= 8 {
        let size32 = u32::from_be_bytes(data[0..4].try_into().ok()?) as u64;
        let (header, size) = match size32 {
            0 => (8usize, data.len() as u64),
            1 => {
                if data.len() < 16 {
                    return None;
                }
                (16usize, u64::from_be_bytes(data[8..16].try_into().ok()?))
            }
            n => (8usize, n),
        };
        if size < header as u64 || size > data.len() as u64 {
            return None;
        }
        let size = size as usize;
        if &data[4..8] == kind {
            return Some(&data[header..size]);
        }
        data = &data[size..];
    }
    None
}

fn be_u32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be_u64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

/// Длина звука по edit list первой дорожки, в секундах: сумма непустых правок в шкале `mvhd`.
pub fn parse_edit_list_seconds(file: &[u8]) -> Option<f64> {
    let moov = child(file, b"moov")?;
    let mvhd = child(moov, b"mvhd")?;
    let timescale = match *mvhd.first()? {
        0 => be_u32(mvhd, 12)?,
        1 => be_u32(mvhd, 20)?,
        _ => return None,
    };
    if timescale == 0 {
        return None;
    }
    let elst = child(child(child(moov, b"trak")?, b"edts")?, b"elst")?;
    let version = *elst.first()?;
    let count = be_u32(elst, 4)? as usize;
    let entry = if version == 1 { 20 } else { 12 };
    let mut total: u64 = 0;
    for i in 0..count {
        let at = 8 + i * entry;
        let (duration, media_time) = if version == 1 {
            (be_u64(elst, at)?, be_u64(elst, at + 8)? as i64)
        } else {
            (be_u32(elst, at)? as u64, be_u32(elst, at + 4)? as i32 as i64)
        };
        // media_time = -1: пустая правка (пауза в шкале), звука в ней нет
        if media_time != -1 {
            total = total.checked_add(duration)?;
        }
    }
    (total > 0).then(|| total as f64 / timescale as f64)
}

/// Длина звука в куске по его edit list, в секундах. None, если файла или edit list нет.
pub fn edit_list_seconds(path: &Path) -> Option<f64> {
    parse_edit_list_seconds(&std::fs::read(path).ok()?)
}

// ---------------------------------------------------------------------------
// Декодирование и склейка

/// Звук куска без служебных отсчётов: ffmpeg срезает начало по edit list сам, конец
/// обрезается здесь по длине из edit list. Без edit list кусок берётся целиком.
pub fn decode_exact(ffmpeg: &Path, path: &Path, sample_rate: u32) -> Result<Vec<f32>> {
    let out = command(ffmpeg)
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(path)
        .args(["-vn", "-f", "f32le", "-ac", "1", "-ar", &sample_rate.to_string(), "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .context("ffmpeg не запустился")?;
    if !out.status.success() {
        return Err(anyhow!(first_line(&String::from_utf8_lossy(&out.stderr))));
    }
    let mut samples: Vec<f32> = out
        .stdout
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    if samples.is_empty() {
        return Err(anyhow!("в куске нет звука"));
    }
    if let Some(seconds) = edit_list_seconds(path) {
        let exact = (seconds * sample_rate as f64).round() as usize;
        samples.truncate(exact.max(1));
    }
    Ok(samples)
}

/// Склеить куски по порядку в `out` (MP4, AAC-LC 192 кбит/с, моно). `out` пишется как есть:
/// временное имя и подмену делает вызывающий. При ошибке `out` удаляется.
pub fn merge(ffmpeg: &Path, files: &[PathBuf], sample_rate: u32, out: &Path) -> Result<Merged> {
    merge_with(ffmpeg, files, sample_rate, out, encoders())
}

pub(crate) fn merge_with(
    ffmpeg: &Path,
    files: &[PathBuf],
    sample_rate: u32,
    out: &Path,
    encoders: &[&'static str],
) -> Result<Merged> {
    if files.is_empty() {
        return Err(anyhow!("нет кусков для склейки"));
    }
    let mut last = anyhow!("нет кодировщика");
    for &encoder in encoders {
        match encode(ffmpeg, files, sample_rate, out, encoder) {
            Ok(samples) => {
                info!(
                    "Склеено {} кусков кодировщиком {}: {:.2} с",
                    files.len(),
                    encoder,
                    samples as f64 / sample_rate as f64
                );
                return Ok(Merged { samples, encoder });
            }
            Err(Failure::Chunk(e)) => {
                let _ = std::fs::remove_file(out);
                return Err(e);
            }
            Err(Failure::Encoder(e)) => {
                warn!("Склейка кодировщиком {encoder} не удалась: {e:#}");
                let _ = std::fs::remove_file(out);
                last = e;
            }
        }
    }
    Err(last)
}

/// Аргументы ffmpeg до имени файла: звук f32 моно со входа, итог в формате записи.
pub(super) fn encode_args<'a>(encoder: &'a str, rate: &'a str) -> Vec<&'a str> {
    let mut args = vec!["-v", "error", "-f", "f32le", "-ar", rate, "-ac", "1", "-i", "pipe:0"];
    args.extend(["-c:a", encoder, "-b:a", "192k"]);
    if encoder == "aac" {
        args.extend(["-profile:a", "aac_low"]);
    }
    args.extend(["-movflags", "+faststart", "-f", "mp4", "-y"]);
    args
}

fn encode(ffmpeg: &Path, files: &[PathBuf], sample_rate: u32, out: &Path, encoder: &str) -> Result<u64, Failure> {
    let rate = sample_rate.to_string();
    let mut child = command(ffmpeg)
        .args(encode_args(encoder, &rate))
        .arg(out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Failure::Encoder(anyhow!("ffmpeg не запустился: {e}")))?;
    let mut stderr = child.stderr.take().expect("stderr piped");
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = stderr.read_to_string(&mut s);
        s
    });
    let mut stdin = child.stdin.take().expect("stdin piped");

    let mut total: u64 = 0;
    let mut feed = || -> Result<(), Failure> {
        for batch in files.chunks(PARALLEL) {
            let decoded: Vec<Result<Vec<f32>>> =
                batch.par_iter().map(|f| decode_exact(ffmpeg, f, sample_rate)).collect();
            for (file, samples) in batch.iter().zip(decoded) {
                let samples =
                    samples.map_err(|e| Failure::Chunk(e.context(format!("кусок {}", file.display()))))?;
                stdin
                    .write_all(bytemuck::cast_slice(&samples))
                    .map_err(|e| Failure::Encoder(anyhow!("запись в кодировщик: {e}")))?;
                total += samples.len() as u64;
            }
        }
        Ok(())
    };
    let fed = feed();
    drop(stdin);
    if fed.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| Failure::Encoder(anyhow!("ffmpeg: {e}")))?;
    let stderr = reader.join().unwrap_or_default();
    match fed {
        Err(Failure::Chunk(e)) => return Err(Failure::Chunk(e)),
        Err(Failure::Encoder(e)) if status.success() => return Err(Failure::Encoder(e)),
        _ => {}
    }
    if !status.success() {
        return Err(Failure::Encoder(anyhow!("ffmpeg {encoder}: {}", first_line(&stderr))));
    }
    if std::fs::metadata(out).map_or(true, |m| m.len() == 0) {
        return Err(Failure::Encoder(anyhow!("ffmpeg {encoder}: итог не создан")));
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::encode::encode_single_audio;
    use crate::audio::ffmpeg::find_ffmpeg_path;
    use tempfile::tempdir;

    const SR: u32 = 48_000;

    fn ffmpeg() -> PathBuf {
        find_ffmpeg_path().expect("для тестов нужен ffmpeg")
    }

    fn boxed(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        v.extend_from_slice(kind);
        v.extend_from_slice(body);
        v
    }

    fn mvhd_v0(timescale: u32) -> Vec<u8> {
        let mut b = vec![0u8; 100];
        b[12..16].copy_from_slice(&timescale.to_be_bytes());
        boxed(b"mvhd", &b)
    }

    fn elst_v0(entries: &[(u32, i32)]) -> Vec<u8> {
        let mut b = vec![0u8, 0, 0, 0];
        b.extend((entries.len() as u32).to_be_bytes());
        for (d, t) in entries {
            b.extend(d.to_be_bytes());
            b.extend(t.to_be_bytes());
            b.extend([0, 1, 0, 0]);
        }
        boxed(b"elst", &b)
    }

    fn movie(mvhd: Vec<u8>, elst: Option<Vec<u8>>) -> Vec<u8> {
        let mut trak = boxed(b"tkhd", &[0u8; 84]);
        if let Some(e) = elst {
            trak.extend(boxed(b"edts", &e));
        }
        let mut moov = mvhd;
        moov.extend(boxed(b"trak", &trak));
        let mut file = boxed(b"ftyp", b"isom\0\0\x02\0");
        file.extend(boxed(b"moov", &moov));
        file.extend(boxed(b"mdat", &[0u8; 16]));
        file
    }

    /// Кусок, закодированный тем же кодом, что и при записи.
    fn chunk(dir: &Path, name: &str, samples: &[f32]) -> PathBuf {
        let p = dir.join(name);
        encode_single_audio(bytemuck::cast_slice(samples), SR, 1, &p).unwrap();
        p
    }

    fn ramp(len: usize, from: usize) -> Vec<f32> {
        (from..from + len).map(|i| 0.3 * (i as f32 * 0.05).sin()).collect()
    }

    #[test]
    fn edit_list_v0_sums_non_empty_edits() {
        let f = movie(mvhd_v0(1000), Some(elst_v0(&[(10_200, 1024)])));
        assert_eq!(parse_edit_list_seconds(&f), Some(10.2));
        // пустая правка (-1) не звук
        let f = movie(mvhd_v0(1000), Some(elst_v0(&[(500, -1), (3_000, 2112)])));
        assert_eq!(parse_edit_list_seconds(&f), Some(3.0));
    }

    #[test]
    fn edit_list_v1_and_large_box() {
        let mut mvhd = vec![1u8, 0, 0, 0];
        mvhd.extend([0u8; 16]);
        mvhd.extend(48_000u32.to_be_bytes());
        mvhd.extend([0u8; 88]);
        let mut elst = vec![1u8, 0, 0, 0];
        elst.extend(1u32.to_be_bytes());
        elst.extend(489_600u64.to_be_bytes());
        elst.extend(1024i64.to_be_bytes());
        elst.extend([0, 1, 0, 0]);
        let f = movie(boxed(b"mvhd", &mvhd), Some(boxed(b"elst", &elst)));
        assert_eq!(parse_edit_list_seconds(&f), Some(10.2));

        // блок с 64-битным размером (size = 1)
        let body = [0u8; 4];
        let mut large = 1u32.to_be_bytes().to_vec();
        large.extend(b"free");
        large.extend(((16 + body.len()) as u64).to_be_bytes());
        large.extend(body);
        large.extend(movie(mvhd_v0(1000), Some(elst_v0(&[(2_000, 0)]))));
        assert_eq!(parse_edit_list_seconds(&large), Some(2.0));
    }

    #[test]
    fn edit_list_missing_or_broken_is_none() {
        assert_eq!(parse_edit_list_seconds(&movie(mvhd_v0(1000), None)), None, "нет edts");
        assert_eq!(parse_edit_list_seconds(&movie(mvhd_v0(0), Some(elst_v0(&[(10, 0)])))), None, "шкала 0");
        assert_eq!(parse_edit_list_seconds(&movie(mvhd_v0(1000), Some(elst_v0(&[(10, -1)])))), None, "только пустая");
        let f = movie(mvhd_v0(1000), Some(elst_v0(&[(10_200, 1024)])));
        assert_eq!(parse_edit_list_seconds(&f[..40]), None, "обрезанный файл");
        let mut bad = f.clone();
        bad[0..4].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(parse_edit_list_seconds(&bad), None, "размер больше файла");
        assert_eq!(parse_edit_list_seconds(b"garbage"), None);
        assert_eq!(parse_edit_list_seconds(&[]), None);
    }

    /// Настоящий кусок: edit list даёт ровно записанную длину, декодер отдаёт ровно её.
    #[test]
    fn real_chunk_decodes_to_written_length() {
        let dir = tempdir().unwrap();
        for len in [489_600usize, 48_000 * 3 + 28_800, 28_800] {
            let p = chunk(dir.path(), &format!("c{len}.mp4"), &ramp(len, 0));
            let secs = edit_list_seconds(&p).expect("edit list у куска");
            assert_eq!((secs * SR as f64).round() as usize, len);
            assert_eq!(decode_exact(&ffmpeg(), &p, SR).unwrap().len(), len);
        }
    }

    /// Кусок без edit list (чужой или старый): берётся целиком, склейка не падает.
    #[test]
    fn chunk_without_edit_list_is_taken_whole() {
        let dir = tempdir().unwrap();
        let raw = dir.path().join("raw.f32");
        std::fs::write(&raw, bytemuck::cast_slice::<f32, u8>(&ramp(48_000, 0))).unwrap();
        let p = dir.path().join("noedit.mp4");
        let st = Command::new(ffmpeg())
            .args(["-v", "error", "-f", "f32le", "-ar", "48000", "-ac", "1", "-i"])
            .arg(&raw)
            .args(["-c:a", "aac", "-use_editlist", "0", "-f", "mp4", "-y"])
            .arg(&p)
            .status()
            .unwrap();
        assert!(st.success());
        assert_eq!(edit_list_seconds(&p), None);
        let n = decode_exact(&ffmpeg(), &p, SR).unwrap().len();
        assert!(n >= 48_000 && n < 48_000 + 3 * 1024, "{n}");
        let out = dir.path().join("out.mp4");
        assert!(merge(&ffmpeg(), &[p.clone(), p], SR, &out).is_ok());
    }

    /// Первый кодировщик отказал: склейка повторяется следующим, итог есть.
    #[test]
    fn falls_back_to_next_encoder() {
        let dir = tempdir().unwrap();
        let a = chunk(dir.path(), "a.mp4", &ramp(28_800 * 3, 0));
        let b = chunk(dir.path(), "b.mp4", &ramp(28_800 * 2, 28_800 * 3));
        let out = dir.path().join("out.mp4");
        let m = merge_with(&ffmpeg(), &[a, b], SR, &out, &["no_such_encoder", "aac"]).unwrap();
        assert_eq!(m.encoder, "aac");
        assert_eq!(m.samples, 28_800 * 5);
        assert!(out.exists());
    }

    /// Все кодировщики отказали: ошибка, итога нет.
    #[test]
    fn all_encoders_fail_leaves_no_output() {
        let dir = tempdir().unwrap();
        let a = chunk(dir.path(), "a.mp4", &ramp(28_800, 0));
        let out = dir.path().join("out.mp4");
        assert!(merge_with(&ffmpeg(), &[a], SR, &out, &["no_such_encoder"]).is_err());
        assert!(!out.exists());
    }

    /// Битый кусок: ошибка сразу (другой кодировщик не поможет), итога нет.
    #[test]
    fn damaged_chunk_fails_without_output() {
        let dir = tempdir().unwrap();
        let a = chunk(dir.path(), "a.mp4", &ramp(28_800, 0));
        let bad = dir.path().join("bad.mp4");
        std::fs::write(&bad, b"not an mp4 at all").unwrap();
        let out = dir.path().join("out.mp4");
        let e = merge(&ffmpeg(), &[a, bad], SR, &out).unwrap_err();
        assert!(format!("{e:#}").contains("bad.mp4"), "{e:#}");
        assert!(!out.exists());
        assert!(merge(&ffmpeg(), &[], SR, &out).is_err(), "нет кусков");
    }
}
