#!/usr/bin/env python3
"""Итог замера движков: WER, английские слова, пустые куски, скорость. Только цифры.

  score.py <manifest.tsv> <out.tsv>...

WER: сумма ошибок к сумме слов эталона по набору, без регистра и знаков, «ё» как «е». `en`: сколько
латинских слов эталона есть в тексте. Пустой кусок: модель не дала ни слова на куске от 1 с.
"""
import re, sys
from collections import Counter, defaultdict

WORD = re.compile(r"[^\W_]+", re.U)
words = lambda t: WORD.findall(t.lower().replace("ё", "е"))
latin = lambda ws: Counter(w for w in ws if re.fullmatch(r"[a-z][a-z0-9]+", w))


def errors(r, h):
    row = list(range(len(h) + 1))
    for i, rw in enumerate(r, 1):
        diag, row[0] = row[0], i
        for j, hw in enumerate(h, 1):
            up = row[j]
            row[j] = min(diag + (rw != hw), up + 1, row[j - 1] + 1)
            diag = up
    return row[-1]


refs = {}
for line in open(sys.argv[1], encoding="utf-8"):
    name, group, _, text = line.rstrip("\n").split("\t")
    refs[name] = (group, words(text))
texts, stat, lost = defaultdict(list), defaultdict(Counter), Counter()
for path in sys.argv[2:]:
    for line in open(path, encoding="utf-8"):
        engine, mode, group, name, n, _, sec, ms, text = line.rstrip("\n").split("\t")
        if name not in refs:  # считаем только записи из списка: сравнение на одних и тех же
            continue
        key = (engine, mode, group)
        texts[key, name].append((int(n), text))
        stat[key].update(sec=float(sec), ms=int(ms), pieces=1)
        if float(sec) >= 1 and not words(text):
            stat[key].update(empty=1, empty_sec=float(sec))
            lost[engine, mode, f"{int(float(sec)) // 5 * 5}-{int(float(sec)) // 5 * 5 + 5} с"] += 1
for (key, name), parts in texts.items():
    ref, hyp = refs[name][1], words(" ".join(t for _, t in sorted(parts)))
    r, h = latin(ref), latin(hyp)
    stat[key].update(err=errors(ref, hyp), ref=len(ref), files=1, en=sum((r & h).values()), en_ref=sum(r.values()))
print("| движок | нарезка | набор | записей | мин | кусков | WER, % | англ. слова | пустых | скорость, раз |\n|---|---|---|---|---|---|---|---|---|---|")
for key in sorted(stat, key=lambda k: (k[2], k[1], k[0])):
    s = stat[key]
    print(f"| {key[0]} | {key[1]} | {key[2]} | {s['files']} | {s['sec'] / 60:.1f} | {s['pieces']} | {s['err'] / s['ref'] * 100:.1f} | "
          f"{s['en']}/{s['en_ref']} | {s['empty']} ({s['empty_sec']:.0f} с) | {s['sec'] * 1000 / max(s['ms'], 1):.0f} |")
for k in sorted(lost):
    print("пустые куски:", *k, lost[k])
