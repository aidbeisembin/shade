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

## Смешанная речь

Строки `mixed` в manifest.tsv склеивает `prepare.py`. `SHADE_ASR_GROUPS=mixed,podcast` оставляет часть наборов, `SHADE_ASR_MODES=live` или `batch` одну нарезку, `SHADE_ASR_SHARD=0/2` половину записей.

```bash
export SHADE_ASR_MANIFEST=manifest.tsv SHADE_ASR_TINY=<папка models/tinyasr/tinyasr-en-ru-uk> SHADE_ASR_GIGAAM_DIR=<папка модели>
# Рабочий путь: GigaAM, английское пишет TinyASR
SHADE_ASR_GUARD=<ggml-tiny.bin> SHADE_ASR_OUT=out/parts.tsv $BIN bench_english_parts --ignored --nocapture
# Язык на каждую фразу определителем tinylid; SHADE_ASR_SURE: порог уверенности
SHADE_ASR_LID=<tinylid.bin> SHADE_ASR_OUT=out/lid.tsv $BIN bench_mixed_on_same_pieces --ignored --nocapture
# Whisper Turbo ru-en, медленно: лучше на части записей
SHADE_ASR_WHISPER=<папка models> SHADE_ASR_WHISPER_MODEL=large-v3-turbo-q5_0 SHADE_ASR_OUT=out/w.tsv \
  $BIN bench_whisper_on_same_pieces --ignored --nocapture
# «Частые слова»: файл, по слову на строку
SHADE_ASR_WORDS=words.txt SHADE_ASR_OUT=out/words.tsv $BIN bench_words_on_same_pieces --ignored --nocapture
grep -hv "^plan" out/parts.tsv > out/p.tsv && python3 -I <папка этого файла>/score.py manifest.tsv out/p.tsv
```

## Маленькие модели

```bash
# «Лёгкая»: тот же путь без GigaAM
env -u SHADE_ASR_GIGAAM_DIR SHADE_ASR_GUARD=<ggml-tiny.bin> SHADE_ASR_OUT=out/light.tsv $BIN bench_english_parts --ignored --nocapture
SHADE_ASR_PARAKEET=<папка модели> SHADE_ASR_OUT=out/parakeet.tsv $BIN bench_parakeet_on_same_pieces --ignored --nocapture
# Whisper Tiny; SHADE_ASR_WHISPER_LANG=ru или en, без неё ru-en
SHADE_ASR_WHISPER=<папка models> SHADE_ASR_WHISPER_MODEL=tiny SHADE_ASR_WHISPER_LANG=ru SHADE_ASR_GROUPS=fleurs-ru,podcast \
  SHADE_ASR_OUT=out/tiny.tsv $BIN bench_whisper_on_same_pieces --ignored --nocapture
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
