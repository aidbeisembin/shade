#!/usr/bin/env python3
"""Звук для прогона записи (audio/recording_bench.rs): русская и английская речь вместо микрофона.

Тексты: вымышленные встречи из tests/fixtures/summary (ru.txt, en.txt), голоса macOS.
Русский и английский идут блоками по нескольку реплик, между репликами паузы 0,3-1,6 с,
каждые 10 минут минута тишины, поверх ровный шум комнаты -60 дБ. Повторяемо: случайность
с постоянным зерном. В репозиторий звук не кладётся.

  make.py <папка> [минут, по умолчанию 60]

Пишет speech-<минут>.wav (48 кГц, моно, 16 бит) и speech-<минут>.tsv (начало, конец, язык, текст).
"""
import os, random, subprocess, sys, wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RATE = 48_000
HERE = Path(__file__).resolve().parent
RU = ["Milena"]
EN = ["Samantha", "Daniel"]
SPEED = [175, 190, 205, 185]  # слов в минуту, по кругу от прохода к проходу


def lines(name):
    out = []
    for raw in (HERE.parent / "summary" / name).read_text(encoding="utf-8").splitlines():
        text = raw.split(": ", 1)[-1].strip()
        if text:
            out.append(text)
    return out


def speak(job):
    path, voice, speed, text = job
    if not path.exists():
        tmp = path.with_suffix(".tmp.wav")
        subprocess.run(["say", "-v", voice, "-r", str(speed), "--file-format=WAVE",
                        f"--data-format=LEI16@{RATE}", "-o", str(tmp), text], check=True)
        os.replace(tmp, path)
    with wave.open(str(path), "rb") as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 1, 2), path
        return w.readframes(w.getnframes())


def main():
    out = Path(sys.argv[1]).resolve()
    minutes = int(sys.argv[2]) if len(sys.argv) > 2 else 60
    cache = out / "lines"
    cache.mkdir(parents=True, exist_ok=True)
    rnd = random.Random(20261223)
    texts = {"ru": lines("ru.txt"), "en": lines("en.txt")}

    # Порядок реплик: блок русского, блок английского, и так по кругу
    order, pos, passes = [], {"ru": 0, "en": 0}, {"ru": 0, "en": 0}
    lang = "ru"
    for _ in range(minutes * 30):  # с запасом, лишнее отрежет длина
        for _ in range(rnd.randint(6, 14)):
            i = pos[lang]
            voice = (RU if lang == "ru" else EN)[i % (1 if lang == "ru" else 2)]
            speed = SPEED[passes[lang] % len(SPEED)]
            order.append((lang, i, voice, speed, texts[lang][i]))
            pos[lang] = (i + 1) % len(texts[lang])
            passes[lang] += pos[lang] == 0
        lang = "en" if lang == "ru" else "ru"
        if len(order) > minutes * 16:
            break

    total = minutes * 60 * RATE
    raw, rows, at, next_break = out / "speech.raw.wav", [], 0, 10 * 60 * RATE
    with ThreadPoolExecutor(6) as pool, wave.open(str(raw), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(RATE)

        def silence(n):
            nonlocal at
            n = max(0, min(n, total - at))
            w.writeframes(b"\0\0" * n)
            at += n

        silence(2 * RATE)
        jobs = [(cache / f"{l}-{v}-{s}-{i}.wav", v, s, t) for l, i, v, s, t in order]
        for (l, _, _, _, text), pcm in zip(order, pool.map(speak, jobs)):
            n = len(pcm) // 2
            if at + n + 3 * RATE > total:
                break
            rows.append(f"{at / RATE:.2f}\t{(at + n) / RATE:.2f}\t{l}\t{text}")
            w.writeframes(pcm)
            at += n
            silence(int(rnd.uniform(0.3, 1.6) * RATE))
            if at >= next_break and at + 60 * RATE < total:
                silence(60 * RATE)
                next_break += 10 * 60 * RATE
        spoken = at / RATE
        silence(total - at)
    assert spoken > (minutes - 1.5) * 60, f"мало текста: {spoken:.0f} с"

    wav = out / f"speech-{minutes}.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(raw), "-f", "lavfi", "-i",
                    f"anoisesrc=r={RATE}:a=0.001:c=white:seed=7", "-filter_complex",
                    "[0:a][1:a]amix=inputs=2:duration=first:normalize=0", "-ac", "1", "-c:a", "pcm_s16le", str(wav)], check=True)
    raw.unlink()
    (out / f"speech-{minutes}.tsv").write_text("\n".join(rows) + "\n", encoding="utf-8")
    words = sum(len(r.split("\t")[3].split()) for r in rows)
    print(f"{wav} {len(rows)} реплик, {words} слов, речь до {spoken:.0f} с")


main()
