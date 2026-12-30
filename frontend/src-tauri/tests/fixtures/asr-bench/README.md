# Замер распознавания: точность и время до текста

Два вопроса: какая модель лучше на одних и тех же кусках (`audio/asr_bench.rs`) и сколько ждать первые слова после начала речи (`recording_bench::bench_first_text`). Звук открытый, в репозиторий не кладётся. Нужны около 1,5 ГБ на диске и `ffmpeg`.

## Звук

- FLEURS (Google, CC BY 4.0), части dev `ru_ru` и `en_us`: чтение вслух.
- `bond005/podlodka_speech`, коммит `4a916148`: живой подкаст с терминами. Лицензия в карточке набора не указана: только замер, никуда не выкладывать. Части `test` и `validation` там один и тот же файл, поэтому берём `test` и `train`.

```bash
mkdir -p /tmp/shade-asr/fleurs /tmp/shade-asr/podlodka && cd /tmp/shade-asr
for l in ru_ru en_us; do
  curl -sSL -o fleurs/$l-dev.tsv "https://huggingface.co/datasets/google/fleurs/resolve/main/data/$l/dev.tsv"
  mkdir -p fleurs/$l && curl -sSL "https://huggingface.co/datasets/google/fleurs/resolve/main/data/$l/audio/dev.tar.gz" | tar -xz -C fleurs/$l
done
python3 -m venv venv && venv/bin/pip install -q pyarrow
for s in test train; do
  curl -sSL -o podlodka/$s.parquet "https://huggingface.co/datasets/bond005/podlodka_speech/resolve/4a9161485a70ea849ccaa54a72faa9bfc0a60627/data/$s-00000-of-00001.parquet"
  venv/bin/python -I <папка этого файла>/unpack.py podlodka/$s.parquet podlodka/$s
done
python3 -I <папка этого файла>/prepare.py /tmp/shade-asr   # manifest.tsv и wav/
```

## Точность на одних кусках

Модель нарезает и распознаёт каждую запись дважды: `live` как во время записи, `batch` как при «Распознать заново». Части (`SHADE_ASR_SHARD`) можно запускать одновременно; скорость в таблице тогда ниже настоящей.

```bash
BIN=<тестовый бинарник: cargo test -p shade --lib --no-run>
for i in 0 1 2; do
  SHADE_ASR_MANIFEST=manifest.tsv SHADE_ASR_GIGAAM=int8=<папка модели> SHADE_ASR_SHARD=$i/3 \
    SHADE_ASR_OUT=out/int8-$i.tsv $BIN asr_bench::bench_engines --ignored --nocapture &
done; wait
python3 -I <папка этого файла>/score.py manifest.tsv out/*.tsv
```

Полная GigaAM: файлы `v3_e2e_rnnt_{encoder,decoder,joint}.onnx` того же коммита, что в `gigaam_engine/mod.rs`, под именами `*.int8.onnx` в отдельной папке.

## Доля английского

Что насчитает определитель языка на тех же кусках (нужны строки `live` из прошлого раздела).

```bash
SHADE_ASR_MANIFEST=manifest.tsv SHADE_ASR_GUARD=<ggml-tiny.bin> SHADE_ASR_OUT=out/guard.tsv \
  $BIN asr_bench::bench_guard --ignored --nocapture
python3 -I <папка этого файла>/share.py out/guard.tsv out/int8-*.tsv
```

## Время до текста

Идёт в настоящем темпе (около трёх минут), рядом ничего не запускать.

```bash
python3 -I <папка этого файла>/latency.py /tmp/shade-asr /tmp/shade-bench/audio
scripts/bench-recording.sh $BIN <метка> first-text   # таблица: /tmp/shade-bench/out/<метка>/first-text.md
```

Измеряется от звука до события интерфейсу. Рисование на экране сюда не входит.

С черновиком: `SHADE_BENCH_DRAFT=<папка models/tinyasr>`, в таблице появятся его колонки. `SHADE_BENCH_DRAFT_LOG=1` печатает, что было на экране в каждый момент.

## Черновик на трудном звуке

Что покажет TinyASR на тишине, шуме, музыке, двух голосах и на часе подряд. Звук кладётся в папку как `.f32` (`ffmpeg -i звук.wav -ac 1 -ar 48000 -f f32le звук.f32`).

```bash
SHADE_DRAFT_MODEL=<папка models/tinyasr/tinyasr-en-ru-uk> SHADE_DRAFT_AUDIO=<папка с .f32> \
  $BIN check_on_real_model --ignored --nocapture
```
