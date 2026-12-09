#!/usr/bin/env bash
# Обновление и «Что нового» выходят вместе: релиз версии не собирается, пока в release-notes/ нет
# её выпуска (index.json с published: true и тексты на русском и английском, с непустым списком
# изменений). Лендинг показывает выпуск, только когда версия вышла (latest.json), поэтому текст
# сливается заранее, вместе с подъёмом версии, а виден становится вместе с обновлением.
# Запуск: bash scripts/release/check-release-notes.sh 0.5.0-beta.6

set -euo pipefail

root="${SHADE_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
dir="$root/release-notes"
v="${1:-}"

fail() { echo "::error::$*" >&2; exit 1; }

[ -n "$v" ] || fail "Не задана версия: bash scripts/release/check-release-notes.sh <версия>."
[ -f "$dir/index.json" ] || fail "Нет release-notes/index.json: выпуск ${v} для «Что нового» не написан."

published=$(jq -r --arg v "$v" '[.releases[]? | select(.version == $v)][0].published // empty' "$dir/index.json")
[ -n "$published" ] || fail "В release-notes/index.json нет версии ${v}. Добавьте её с датой и published: true."
[ "$published" = true ] || fail "Версия ${v} в release-notes/index.json - черновик (published: false)."

for lang in ru en; do
  f="$dir/${v}.${lang}.json"
  [ -f "$f" ] || fail "Нет release-notes/${v}.${lang}.json: «Что нового» без этого языка."
  jq -e --arg v "$v" '.version == $v and (.changes | type == "array" and length > 0)' "$f" >/dev/null \
    || fail "release-notes/${v}.${lang}.json: версия не ${v} или пустой список changes."
done

echo "release-notes ok: ${v}"
