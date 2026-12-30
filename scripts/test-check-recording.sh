#!/usr/bin/env bash
# Тест scripts/check-recording.sh на придуманных итогах. Запуск: bash scripts/test-check-recording.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
fail=0
# имя, ожидаемый код, звук сохранён, показано, в файле, рост
case_() {
  printf 'gigaam x ru, 30 min, speed 1\naudio: fed 1800.40 s, saved %s s\nsegments: heard %s, in transcripts.json %s\ngrowth: min 10 -> min 30: %s MB\n' "$3" "$4" "$5" "$6" > "$work/s.txt"
  code=0; bash "$here/check-recording.sh" "$work/s.txt" 30 >/dev/null || code=$?
  if [ "$code" = "$2" ]; then echo "ok   $1"; else echo "FAIL $1 (код $code)"; fail=1; fi
}
case_ "всё в норме" 0 "Ok(1800.21)" 310 310 +12.0
case_ "память упала" 0 "Ok(1800.21)" 310 310 -40.5
case_ "звук короче" 1 "Ok(1790.00)" 310 310 +12.0
case_ "звук не прочитался" 1 'Err("decode")' 310 310 +12.0
case_ "реплика потерялась" 1 "Ok(1800.21)" 310 309 +12.0
case_ "текста почти нет" 1 "Ok(1800.21)" 5 5 +12.0
case_ "память растёт" 1 "Ok(1800.21)" 310 310 +900.0
code=0; bash "$here/check-recording.sh" "$work/none.txt" 30 >/dev/null || code=$?
if [ "$code" = 1 ]; then echo "ok   прогон не дошёл до конца"; else echo "FAIL прогон не дошёл до конца"; fail=1; fi
exit $fail
