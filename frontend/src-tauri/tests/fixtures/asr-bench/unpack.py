#!/usr/bin/env python3
"""Записи из parquet в NNN.src (звук) и NNN.txt (текст): unpack.py <файл.parquet> <папка>."""
import pathlib, sys
import pyarrow.parquet as pq

out = pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
rows = pq.read_table(sys.argv[1]).to_pylist()
for i, row in enumerate(rows):
    (out / f"{i:03}.src").write_bytes(row["audio"]["bytes"])
    (out / f"{i:03}.txt").write_text(row["transcription"], encoding="utf-8")
print(len(rows), "записей")
