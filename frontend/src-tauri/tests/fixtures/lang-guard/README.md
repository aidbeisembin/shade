# Звук для замеров определителя языка и дополнения тишиной

В репозиторий звук не кладётся. Готовится из открытого набора FLEURS (Google, CC BY 4.0, части dev `ru_ru` и `en_us`) и голосов macOS.

```bash
mkdir -p /tmp/ld-data/fleurs /tmp/ld-data/models && cd /tmp/ld-data
for l in ru_ru en_us; do
  curl -sL -o fleurs/$l-dev.tar.gz "https://huggingface.co/datasets/google/fleurs/resolve/main/data/$l/audio/dev.tar.gz"
  curl -sL -o fleurs/$l-dev.tsv "https://huggingface.co/datasets/google/fleurs/resolve/main/data/$l/dev.tsv"
  mkdir -p fleurs/$l && tar -xzf fleurs/$l-dev.tar.gz -C fleurs/$l
done
for m in tiny base; do curl -sL -o models/ggml-$m.bin "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$m.bin"; done
python3 -I prep.py /tmp/ld-data    # куски 2-8 с: chunks/manifest.tsv
python3 -I noise.py /tmp/ld-data   # шум и короткие слова: noise/manifest.tsv
```

Запуск замеров: `docs/dev.md`.
