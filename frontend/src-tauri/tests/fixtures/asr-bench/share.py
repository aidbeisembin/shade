#!/usr/bin/env python3
"""Какую долю английского покажет определитель на встрече, где она известна. Только цифры.

  share.py <guard.tsv> <ответы GigaAM int8-*.tsv>...

Русская речь: podcast (живая, с терминами) и fleurs-ru, английская: fleurs-en. «Было»: слушали только
куски, где GigaAM дала текст. «Стало»: все куски. Порог AUTO_MIN_SHARE: lib/english-heard.ts.
"""
import sys
from collections import Counter

rows = lambda path: [l.rstrip("\n").split("\t") for l in open(path, encoding="utf-8")]
text = {tuple(c[1:5]): bool(c[8].strip()) for p in sys.argv[2:] for c in rows(p)}
heard = {}
for c in rows(sys.argv[1]):
    group = "en" if c[2] == "fleurs-en" else c[2]
    if c[2] == "mixed":
        continue
    for rule in ("было", "стало"):
        if rule == "стало" or text.get(tuple(c[1:5]), False):
            heard.setdefault((group, rule), Counter())[c[8]] += float(c[6])
    heard.setdefault((group, "речь"), Counter())["all"] += float(c[6])
print("| набор | речи, с | правило | en, с | ru, с | сомнение, с | доля en |\n|---|---|---|---|---|---|---|")
for (group, rule), h in heard.items():
    if rule != "речь":
        print(f"| {group} | {heard[group, 'речь']['all']:.0f} | {rule} | {h['en']:.0f} | {h['ru']:.0f} | {h['unsure']:.0f} | {h['en'] / max(h['en'] + h['ru'], 1) * 100:.1f} % |")
print("\n| английского на деле | было | стало |\n|---|---|---|")
for real in (0.05, 0.1, 0.2, 0.3, 0.5):
    line = []
    for rule in ("было", "стало"):
        en, ru = heard["en", rule], heard["podcast", rule]
        e, r = heard["en", "речь"]["all"], heard["podcast", "речь"]["all"]
        up = real * en["en"] / e + (1 - real) * ru["en"] / r
        line.append(up / (up + real * en["ru"] / e + (1 - real) * ru["ru"] / r))
    print(f"| {real * 100:.0f} % | " + " | ".join(f"{x * 100:.1f} %" for x in line) + " |")
