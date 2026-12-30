#!/usr/bin/env python3
"""Звук для замера «от начала речи до текста» (recording_bench::bench_first_text), 48 кГц.

  latency.py <папка с manifest.tsv> <папка audio прогона> [секунд, по умолчанию 30]

lat-pauses: фразы FLEURS, между ними 1,2 с тишины. lat-solid: подкаст, речь без длинных пауз.
Секунда тишины в начале; начало и конец фраз в .tsv.
"""
import array, subprocess, sys, wave
from pathlib import Path

root, out = Path(sys.argv[1]), Path(sys.argv[2])
limit = float(sys.argv[3]) if len(sys.argv) > 3 else 30
out.mkdir(parents=True, exist_ok=True)
rows = [l.split("\t") for l in (root / "manifest.tsv").read_text(encoding="utf-8").splitlines()]
RATE = 16_000


def pcm(path):
    """Звук без тишины по краям. Порог от громкости самой записи и только подряд от 0,1 с: жёсткий
    порог принимал шум за начало речи, а тихую запись обрезал на середине."""
    with wave.open(path, "rb") as w:
        data = array.array("h", w.readframes(w.getnframes()))
    step = RATE // 50
    level = [sum(x * x for x in data[i:i + step]) ** 0.5 for i in range(0, len(data) - step, step)]
    limit = sorted(level)[int(len(level) * 0.95)] * 0.1
    loud = [i for i in range(len(level) - 5) if min(level[i:i + 5]) > limit]
    return data[max(0, loud[0] - 1) * step:(loud[-1] + 7) * step]


def build(name, group, gap, pick):
    data, tsv = array.array("h", bytes(2 * RATE)), []
    for _, g, path, text in pick([r for r in rows if r[1] == group]):
        part, at = pcm(path), len(data) / RATE
        data += part
        tsv.append(f"{at:.2f}\t{len(data) / RATE:.2f}\tru\t{text}")
        data += array.array("h", bytes(2 * int(gap * RATE)))
        if len(data) / RATE > limit:
            break
    data += array.array("h", bytes(2 * 3 * RATE))
    raw = out / f"{name}.raw.wav"
    with wave.open(str(raw), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(RATE)
        w.writeframes(data.tobytes())
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(raw), "-ar", "48000", "-c:a", "pcm_s16le", str(out / f"{name}.wav")], check=True)
    raw.unlink()
    (out / f"{name}.tsv").write_text("\n".join(tsv) + "\n", encoding="utf-8")
    print(name, f"{len(data) / RATE:.0f} с, фраз {len(tsv)}")


# Первая запись набора начинается двумя секундами шума: начало речи по ней не измерить
build("lat-pauses", "fleurs-ru", 1.2, lambda r: r[1:])
build("lat-solid", "podcast", 0.15, lambda r: [x for x in r if Path(x[2]).stat().st_size > 35 * 2 * RATE])
