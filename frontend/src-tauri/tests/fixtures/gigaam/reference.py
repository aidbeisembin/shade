"""Эталонный текст GigaAM v3 e2e RNNT для теста сверки (gigaam_engine::tests).

Запуск (Python 3.10-3.13, вне репозитория в своём окружении):
    python -m venv venv && venv/bin/pip install "onnx-asr[cpu]==0.12.0"
    venv/bin/python -I reference.py <папка модели> > reference.json

Папка модели: файлы из каталога Shade (gigaam_engine/mod.rs), тот же коммит Hugging Face.
Только CPU: ядро Shade распознаёт на CPU, у CoreML другие округления.
"""

import json
import sys
import wave
from pathlib import Path

import numpy as np
import onnx_asr
from onnx_asr.preprocessors.numpy_preprocessor import GigaamPreprocessorNumpy

model = onnx_asr.load_model(
    "gigaam-v3-e2e-rnnt", sys.argv[1], quantization="int8", providers=["CPUExecutionProvider"]
)
here = Path(__file__).parent
result = {p.name: model.recognize(str(p)) for p in sorted(here.glob("*.wav"))}

# Признаки (лог-мел) эталонного препроцессора для одной записи: модель устойчива к небольшим
# сдвигам входа, и сверка только текста не поймала бы, например, лишнее усиление или окно
# без округления до bfloat16. Сводка вместо всей матрицы: средние по полосам и по кадрам и
# восемь кадров из середины целиком.
FEATURES_FILE = "fable_17.wav"
with wave.open(str(here / FEATURES_FILE)) as w:
    x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
features, lens = GigaamPreprocessorNumpy("gigaam_v3")(x[None], np.array([len(x)]))
f = features[0]
mid = f.shape[1] // 2
summary = {
    "file": FEATURES_FILE,
    "frames": int(lens[0]),
    "band_means": [round(float(v), 5) for v in f.mean(axis=1)],
    "frame_means": [round(float(v), 5) for v in f.mean(axis=0)],
    "middle_start": mid,
    "middle_frames": [[round(float(v), 5) for v in f[:, t]] for t in range(mid, mid + 8)],
}
json.dump({"onnx_asr": "0.12.0", "texts": result, "features": summary}, sys.stdout, ensure_ascii=False)
print()
