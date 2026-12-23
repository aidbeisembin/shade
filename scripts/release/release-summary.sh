#!/usr/bin/env bash
# Короткая сводка выпуска из release-notes/<версия>.<язык>.json (тот же текст, что на странице
# «Что нового»): заголовок, затем изменения строками «- ...».
#   text      - для notes в latest.json (обновлятор Shade);
#   markdown  - для начала описания GitHub Release, со ссылкой «Подробнее» на страницу выпуска.
# Запуск: bash scripts/release/release-summary.sh <версия> [text|markdown] [ru|en]

set -euo pipefail

root="${SHADE_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
version="${1:?версия}" mode="${2:-text}" lang="${3:-ru}"
file="$root/release-notes/$version.$lang.json"
[ -f "$file" ] || { echo "нет $file: сначала текст выпуска (docs/release.md, шаг 1)" >&2; exit 1; }

slug=$(tr 'A-Z' 'a-z' <<<"$version" | sed -E 's/[^a-z0-9]+/-/g')
if [ "$lang" = ru ]; then page="https://aidbeisembin.com/shade/whats-new/$slug"; more="Подробнее"
else page="https://aidbeisembin.com/shade/en/whats-new/$slug"; more="Details"; fi

case "$mode" in
  text) jq -r '.title, (.changes[] | "- " + .)' "$file" ;;
  markdown)
    jq -r '"## " + .title, "", (.changes[] | "- " + .)' "$file"
    printf '\n%s: [%s](%s)\n' "$more" "$page" "$page" ;;
  *) echo "режим text или markdown" >&2; exit 1 ;;
esac
