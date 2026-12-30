#!/bin/bash
# Прогон записи целиком: аудиофайл вместо микрофона, дальше настоящий конвейер
# (frontend/src-tauri/src/audio/recording_bench.rs). Вручную на Mac; на раннере 30 минут на GigaAM:
# .github/workflows/long-recording.yml, итог сверяет scripts/check-recording.sh.
#
#   scripts/bench-recording.sh <тестовый бинарник> <метка> [минут] [скорость]
#
#   scripts/bench-recording.sh <тестовый бинарник> <метка> first-text   от начала речи до текста
#
# Бинарник: cargo test -p shade --lib --no-run (путь печатает cargo). Сборку держать отдельно
# от прогона: вместе они не влезают в память. Итог: $SHADE_BENCH_DIR/out/<метка>/summary.txt
# и timeline.tsv (память и процессор по минутам).
#
# Домашний каталог у прогона свой, внутри SHADE_BENCH_DIR: папка записей, база и настройки
# владельца не читаются и не меняются. Модели берутся копией без расхода места (APFS).
set -euo pipefail
BIN=${1:?тестовый бинарник}; TAG=${2:?метка}; MINUTES=${3:-60}; SPEED=${4:-1}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR=${SHADE_BENCH_DIR:-/tmp/shade-bench}
MODELS=${SHADE_BENCH_MODELS:-$HOME/Library/Application Support/com.aidbeisembin.shade/models}
MODEL=${SHADE_BENCH_MODEL:-large-v3-turbo}
AUDIO=${SHADE_BENCH_AUDIO:-speech-60}

mkdir -p "$DIR/audio" "$DIR/bin"
[ "$MINUTES" = first-text ] || [ -f "$DIR/audio/$AUDIO.wav" ] || python3 "$ROOT/frontend/src-tauri/tests/fixtures/recording/make.py" "$DIR/audio" 60
ln -sf "$ROOT/frontend/src-tauri/binaries/ffmpeg-aarch64-apple-darwin" "$DIR/bin/ffmpeg"

RUN=$(mktemp -d "$DIR/home.XXXXXX")
trap 'rm -rf "$RUN"' EXIT
DATA="$RUN/Library/Application Support/com.aidbeisembin.shade.bench/models"
mkdir -p "$DATA" "$RUN/Movies"
for f in "ggml-$MODEL.bin" ggml-tiny.bin gigaam; do
  [ -e "$MODELS/$f" ] && cp -cR "$MODELS/$f" "$DATA/"
done

# Черновик живого текста (TinyASR): папка tinyasr с моделью. Нет: прогон без черновика
DRAFT=${SHADE_BENCH_DRAFT:-$MODELS/tinyasr}
[ -d "$DRAFT" ] && cp -cR "$DRAFT" "$DATA/tinyasr"

TEST=bench_recording_session
if [ "$MINUTES" = first-text ]; then
  TEST=bench_first_text
  export SHADE_BENCH_PROVIDER=${SHADE_BENCH_PROVIDER:-gigaam}
  [ -n "${SHADE_BENCH_MODEL:-}" ] || MODEL=gigaam-v3-e2e-rnnt
  AUDIO=${SHADE_BENCH_AUDIO:-lat-pauses,lat-solid}
fi

HOME="$RUN" PATH="$DIR/bin:$PATH" SHADE_BENCH_DIR="$DIR" SHADE_BENCH_TAG="$TAG" \
  SHADE_BENCH_MINUTES="$MINUTES" SHADE_BENCH_SPEED="$SPEED" SHADE_BENCH_MODEL="$MODEL" SHADE_BENCH_AUDIO="$AUDIO" \
  "$BIN" "$TEST" --ignored --nocapture --test-threads=1
