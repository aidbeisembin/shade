#!/bin/bash
# Звук для тестов «Русского и английского» (whisper_engine/ru_en_tests.rs): синтез речи голосами
# macOS (Milena ru, Samantha en), тишина и шум. В репозиторий не кладётся: пишется в папку из
# первого аргумента (по умолчанию target/ru-en-fixtures). 16 кГц, моно, 16 бит.
set -euo pipefail
out="${1:-$(cd "$(dirname "$0")/../../.." && pwd)/target/ru-en-fixtures}"
mkdir -p "$out"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

speak() { # голос, файл, текст
  say -v "$1" -o "$tmp/$2.aiff" "$3"
  afconvert -f WAVE -d LEI16@16000 -c 1 "$tmp/$2.aiff" "$out/$2.wav"
}

speak Milena ru_pure "Сегодня мы разберём домашнее задание и повторим новые слова из прошлого урока."
speak Samantha en_pure "Today we are going to read the text and discuss the new words from the last lesson."
speak Milena ru_word "Привет."
speak Samantha en_word "Hello."
speak Milena ru_dict "Ольга Сергеевна, откройте, пожалуйста, учебник на странице двенадцать."
speak Samantha en_dict "Let's practice the Present Perfect with a few short examples."

# Смена языка посреди куска: больше русского, потом английская фраза; и наоборот
speak Milena sw_ru_part "Сейчас я прочитаю предложение, а вы переведёте его на русский язык. Слушайте внимательно."
speak Samantha sw_en_part "I have been living here for ten years."
speak Samantha sw_en_long "Listen carefully and repeat after me. I have been living in this city for ten years, and I really like it."
speak Milena sw_ru_short "Как это перевести?"
ffmpeg -loglevel error -y -i "$out/sw_ru_part.wav" -i "$out/sw_en_part.wav" -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1" -ar 16000 -ac 1 -c:a pcm_s16le "$out/switch_ru_major.wav"
ffmpeg -loglevel error -y -i "$out/sw_en_long.wav" -i "$out/sw_ru_short.wav" -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1" -ar 16000 -ac 1 -c:a pcm_s16le "$out/switch_en_major.wav"
rm -f "$out"/sw_*.wav

# Тишина и шум по 3 секунды
ffmpeg -loglevel error -y -f lavfi -i "anullsrc=r=16000:cl=mono" -t 3 -c:a pcm_s16le "$out/silence.wav"
ffmpeg -loglevel error -y -f lavfi -i "anoisesrc=r=16000:a=0.05:c=pink:seed=7" -t 3 -ac 1 -c:a pcm_s16le "$out/noise.wav"
echo "$out"
