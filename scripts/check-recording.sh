#!/usr/bin/env bash
# Итог прогона длинной записи (scripts/bench-recording.sh, summary.txt) сравнивается с тем, что обязано
# быть верно на любой машине:
#  - сохранённый звук той же длины, что записанный (допуск 1 с);
#  - каждая показанная реплика есть в transcripts.json, и реплик не меньше четырёх в минуту;
#  - память с 10-й минуты до последней выросла меньше чем на 300 МБ (замер 23.12.2026 на Mac: +12 МБ
#    за час у GigaAM; до починки утечки Whisper рос больше чем на 2 ГБ).
# Скорость, отставание текста и ошибки распознавания только печатаются: раннер медленнее Mac.
# Запуск: bash scripts/check-recording.sh <summary.txt> <минут>

set -euo pipefail

file="${1:?summary.txt}" minutes="${2:?минут}"
[ -s "$file" ] || { echo "::error::Прогон не дошёл до итога: нет $file"; exit 1; }
cat "$file"

awk -v minutes="$minutes" '
  function bad(text) { print "::error::" text; failed = 1 }
  /^audio: fed/ {
    seen++; fed = $3
    if (match($0, /Ok\([0-9.]+\)|Some\([0-9.]+\)/)) { split(substr($0, RSTART, RLENGTH), p, /[()]/); saved = p[2]; gap = fed - saved; if (gap < 0) gap = -gap
      if (gap > 1) bad("Звук: записано " fed " с, сохранено " saved " с") }
    else bad("Звук не прочитался")
  }
  /^segments: heard/ {
    seen++; heard = $3 + 0; disk = $NF + 0
    if (heard != disk) bad("Реплики: показано " heard ", в файле " disk)
    if (heard < minutes * 4) bad("Реплик мало: " heard " за " minutes " мин")
  }
  /^growth:/ { seen++; if ($(NF - 1) + 0 > 300) bad("Память выросла на " $(NF - 1) " МБ") }
  END {
    if (seen != 3) bad("В итоге нет звука, реплик или памяти")
    if (!failed) print "ok   запись на " minutes " мин: звук, реплики и память в норме"
    exit failed
  }' "$file"
