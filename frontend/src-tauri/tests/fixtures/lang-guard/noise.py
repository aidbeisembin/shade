# Короткие куски (0,3-1,1 с) для замера дополнения тишиной: шум без речи и короткие слова в шуме.
# Манифест path<TAB>kind<TAB>set<TAB>sec; kind: noise (речи нет) или speech (одно слово).
import array, math, os, random, subprocess, sys, wave
root = sys.argv[1]; out = os.path.join(root, 'noise'); os.makedirs(out, exist_ok=True)
SR = 16000; rnd = random.Random(7); rows = []
def load(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], capture_output=True, check=True).stdout
    a = array.array('h'); a.frombytes(raw); return [x / 32768 for x in a]
def save(samples, name, kind, set_):
    p = os.path.join(out, name)
    with wave.open(p, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(array.array('h', [max(-32767, min(32767, int(x * 32767))) for x in samples]).tobytes())
    rows.append((p, kind, set_, round(len(samples) / SR, 2)))
def rms(x): return math.sqrt(sum(v * v for v in x) / max(1, len(x)))
# 1) Паузы в начале и конце записей FLEURS: настоящий шум микрофона и комнаты
n = 0
for lang in ['ru_ru', 'en_us']:
    d = os.path.join(root, 'fleurs', lang, 'dev')
    for f in sorted(os.listdir(d))[:160]:
        x = load(os.path.join(d, f)); fr = 320
        levels = [rms(x[i:i + fr]) for i in range(0, len(x) - fr, fr)]
        peak = max(levels) if levels else 0
        if peak <= 0: continue
        # Речь: кадры громче 5 % пика; пауза с отступом 0,3 с от речи и без кадров громче 3 % пика
        loud = [i for i, l in enumerate(levels) if l > 0.05 * peak]
        if not loud: continue
        for a, b in [(0, loud[0] - 15), (loud[-1] + 16, len(levels))]:
            if b - a < 15: continue  # короче 0,3 с
            b = min(b, a + 55)  # не длиннее 1,1 с
            if max(levels[a:b]) > 0.03 * peak: continue
            seg = x[a * fr: b * fr]
            save(seg, f'edge_{n:04d}.wav', 'noise', 'fleurs_pause'); n += 1
# 2) Синтезированный шум разного рода и громкости
def white(k, lvl): return [rnd.gauss(0, lvl) for _ in range(k)]
def pink(k, lvl):
    b = [0.0] * 3; o = []
    for _ in range(k):
        w = rnd.gauss(0, 1); b[0] = 0.997 * b[0] + 0.029 * w; b[1] = 0.985 * b[1] + 0.032 * w; b[2] = 0.95 * b[2] + 0.048 * w
        o.append(lvl * (b[0] + b[1] + b[2]) * 3)
    return o
def hum(k, lvl): return [lvl * (math.sin(2 * math.pi * 50 * i / SR) + 0.5 * math.sin(2 * math.pi * 150 * i / SR)) + rnd.gauss(0, lvl / 10) for i in range(k)]
def clicks(k, lvl):
    o = [rnd.gauss(0, lvl / 20) for _ in range(k)]
    for _ in range(max(1, k // 2400)):
        s = rnd.randrange(0, k - 400)
        for j in range(400): o[s + j] += lvl * math.exp(-j / 60) * rnd.gauss(0, 1)
    return o
def breath(k, lvl):
    return [lvl * math.sin(math.pi * i / k) ** 2 * rnd.gauss(0, 1) for i in range(k)]
gens = {'white': white, 'pink': pink, 'hum': hum, 'keys': clicks, 'breath': breath}
for name, g in gens.items():
    for lvl in [0.003, 0.01, 0.03, 0.1]:
        for dur in [0.4, 0.7, 0.95, 1.1]:
            save(g(int(dur * SR), lvl), f'{name}_{lvl}_{dur}.wav', 'noise', f'synth_{name}')
# 3) Одно слово в шуме (голоса macOS), как короткий кусок живой записи
WORDS = [('ru', 'Milena', w) for w in ['Да.', 'Нет.', 'Привет!', 'Хорошо.', 'Спасибо.', 'Понятно.', 'Конечно.', 'Отлично.', 'Ладно.', 'Может быть.']] + \
        [('en', 'Samantha', w) for w in ['Yes.', 'No.', 'Hello!', 'Okay.', 'Thanks.', 'Right.', 'Sure.', 'Great.', 'Maybe.', 'Exactly.']]
for i, (lang, voice, w) in enumerate(WORDS):
    aiff = os.path.join(out, 'tmp.aiff'); subprocess.run(['say', '-v', voice, '-o', aiff, w], check=True)
    x = load(aiff); os.remove(aiff)
    lv = rms(x)
    for snr, tag in [(None, 'clean'), (10, 'snr10')]:
        y = x if snr is None else [v + rnd.gauss(0, lv / (10 ** (snr / 20))) for v in x]
        save(y, f'word_{lang}_{i:02d}_{tag}.wav', 'speech', f'word_{tag}')
with open(os.path.join(out, 'manifest.tsv'), 'w') as f:
    for r in rows: f.write('\t'.join(map(str, r)) + '\n')
from collections import Counter
print(Counter(r[2] for r in rows)); print('short (<1.2 s):', sum(1 for r in rows if r[3] < 1.2), 'of', len(rows))
