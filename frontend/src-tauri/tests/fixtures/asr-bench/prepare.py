#!/usr/bin/env python3
"""Список записей для замера движков (audio/asr_bench.rs): manifest.tsv, звук 16 кГц моно.

  prepare.py <папка>

В папке: fleurs/{ru_ru,en_us}/dev/*.wav и fleurs/{ru_ru,en_us}-dev.tsv, podlodka/{test,train}/NNN.{src,txt}.
Наборы: fleurs-ru, fleurs-en (по одному чтению на предложение), podcast, mixed (русская фраза и
английская подряд через 0,4 с). Строка: запись, набор, wav, эталон.
"""
import subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

root = Path(sys.argv[1]).resolve()
wav = root / "wav"
wav.mkdir(exist_ok=True)


def fleurs(lang, limit):
    seen, out = set(), []
    for line in (root / f"fleurs/{lang}-dev.tsv").read_text(encoding="utf-8").splitlines():
        c = line.split("\t")
        src = root / f"fleurs/{lang}/dev/{c[1]}"
        if c[0] in seen or not src.exists():
            continue
        seen.add(c[0])
        out.append((f"{lang}-{c[0]}", src, c[2]))
        if len(out) == limit:
            break
    return out


ru, en = fleurs("ru_ru", 120), fleurs("en_us", 80)
rows, jobs = [], []


def add(name, group, sources, text):
    dst = wav / f"{name}.wav"
    rows.append(f"{name}\t{group}\t{dst}\t{' '.join(text.split())}")
    jobs.append((sources, dst))


for name, src, text in ru:
    add(name, "fleurs-ru", [src], text)
for name, src, text in en:
    add(name, "fleurs-en", [src], text)
for part in ("test", "train"):
    for txt in sorted((root / "podlodka" / part).glob("*.txt")):
        add(f"podlodka-{part}-{txt.stem}", "podcast", [txt.with_suffix(".src")], txt.read_text(encoding="utf-8"))
for i, ((_, a, ta), (_, b, tb)) in enumerate(zip(ru, en)):
    first, second = ((a, ta), (b, tb)) if i % 2 == 0 else ((b, tb), (a, ta))
    add(f"mixed-{i:03}", "mixed", [first[0], second[0]], f"{first[1]} {second[1]}")


def convert(job):
    sources, dst = job
    if dst.exists():
        return
    args = ["ffmpeg", "-loglevel", "error", "-y"]
    for s in sources:
        args += ["-i", str(s)]
    if len(sources) == 2:
        args += ["-filter_complex", "[0:a]aresample=16000,apad=pad_dur=0.4[a];[1:a]aresample=16000[b];[a][b]concat=n=2:v=0:a=1"]
    subprocess.run(args + ["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(dst)], check=True)


with ThreadPoolExecutor(6) as pool:
    list(pool.map(convert, jobs))
(root / "manifest.tsv").write_text("\n".join(rows) + "\n", encoding="utf-8")
print(len(rows), "записей")
