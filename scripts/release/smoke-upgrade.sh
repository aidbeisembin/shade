#!/usr/bin/env bash
# Обновление поверх старых встреч на настоящих приложениях (раннер macOS):
#  1. последняя вышедшая Shade открывает базу, в неё кладутся вымышленные встречи;
#  2. новая сборка запускается на той же папке данных: приложение живо, встречи на месте; у ранней
#     версии есть копия базы, сделанная до открытия, и отметка канала;
#     Журнал прежней версии, где был текст встреч, удалён, и новая текст не пишет;
#  3. вышедшая версия снова открывает эту базу: откат возможен.
# Снимок окна новой сборки кладётся рядом со сборкой: смотреть глазами (кнопки окна, первый экран).
# Кнопку «Обновить» не нажимает: скачивание и замену делает плагин обновлений.
#
# Пишет в папку данных Shade, поэтому работает только на раннере GitHub: на Mac владельца там
# настоящие встречи.
# Запуск: bash scripts/release/smoke-upgrade.sh <Shade.app> <версия> <папка для снимка> [early]

set -euo pipefail

[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Только на раннере GitHub: здесь настоящие встречи." >&2; exit 1; }
new="${1:?Shade.app}" version="${2:?версия}" out="${3:?папка}" channel="${4:-}"
repo="${GITHUB_REPOSITORY:?}"
data="$HOME/Library/Application Support/com.aidbeisembin.shade"
db="$data/meeting_minutes.sqlite"
log="$HOME/Library/Logs/com.aidbeisembin.shade/shade.log"
work="$RUNNER_TEMP/upgrade"
pid=""

fail() {
  echo "::error::$*"
  [ -f "$log" ] && tail -40 "$log"
  exit 1
}
trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null || true' EXIT

launch() {
  "$1/Contents/MacOS/Shade" >"$work/$2.out" 2>&1 &
  pid=$!
}
alive() { kill -0 "$pid" 2>/dev/null || { tail -20 "$work/$1.out"; fail "$1: приложение закрылось само"; }; }
quit() {
  kill "$pid"
  for _ in $(seq 20); do kill -0 "$pid" 2>/dev/null || { pid=""; return; }; sleep 0.5; done
  kill -9 "$pid"; pid=""
}
titles() { sqlite3 "$1" "SELECT group_concat(title, '|') FROM (SELECT title FROM meetings ORDER BY title)"; }
lines() { sqlite3 "$1" "SELECT count(*) FROM transcripts"; }

[ ! -e "$data" ] || fail "Папка данных уже есть: $data"
# Запуски проверки не должны считаться людьми: вышедшей версии настройку не передать, поэтому адрес
# статистики (stats.ts) на раннере никуда не ведёт
echo "127.0.0.1 aidbeisembin.com" | sudo tee -a /etc/hosts >/dev/null
mkdir -p "$work/old" "$data"
curl -fsSL --retry 3 "https://github.com/$repo/releases/latest/download/Shade_aarch64.app.tar.gz" | tar -xz -C "$work/old"
old="$work/old/Shade.app"
echo "Вышедшая: $(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$old/Contents/Info.plist"), новая: $version"

# Пустой файл базы: приложение считает его прежней базой и создаёт таблицы. Первый запуск пройден
: > "$db"
echo '{"status":{"version":"1.0","completed":true,"current_step":4,"model_status":{"parakeet":"downloaded","summary":"downloaded"},"last_updated":"2026-12-01T10:00:00Z"}}' > "$data/onboarding-status.json"

launch "$old" old
for _ in $(seq 60); do sqlite3 "$db" "SELECT count(*) FROM meetings" >/dev/null 2>&1 && break; alive old; sleep 1; done
sleep 3; alive old; quit
for n in 1 2 3; do
  sqlite3 "$db" "INSERT INTO meetings (id, title, created_at, updated_at) VALUES ('m$n', 'Встреча $n', '2026-12-0${n}T10:00:00Z', '2026-12-0${n}T10:30:00Z');
    INSERT INTO transcripts (id, meeting_id, transcript, timestamp) VALUES ('t$n-1', 'm$n', 'Обсудили сроки', '10:00'), ('t$n-2', 'm$n', 'Решили встретиться снова', '10:05');"
done
want="Встреча 1|Встреча 2|Встреча 3"

# Прежние версии писали в журнал текст и названия встреч
mkdir -p "$(dirname "$log")"
for f in "$log" "${log%.log}.1.log" "${log%.log}.2.log"; do echo "Transcription #1 result: 'Обсудили сроки', Встреча 1" >> "$f"; done

launch "$new" new
sleep 25; alive new
mkdir -p "$out"
screencapture -x "$out/window.png" || echo "::warning::Снимок окна не получился"
quit
[ "$(titles "$db")" = "$want" ] && [ "$(lines "$db")" = 6 ] || fail "После обновления встречи не те: $(titles "$db"), реплик $(lines "$db")"
echo "ok   новая версия открыла прежнюю базу, встречи на месте"
[ -s "$log" ] || fail "Новая версия не пишет журнал"
leaked=$(grep -lE 'Обсудили сроки|Решили встретиться|Встреча [123]' "$(dirname "$log")"/*.log || true)
[ -z "$leaked" ] || fail "В журнале остался текст встреч: $leaked"
echo "ok   журнал прежней версии удалён, в новом нет текста и названий встреч"

if [ "$channel" = early ]; then
  [ "$(cat "$data/early-channel" 2>/dev/null)" = "$version" ] || fail "Отметки ранних версий нет или версия не та"
  copy=$(ls -d "$data"/backups/*-before-"$version" 2>/dev/null) || fail "Копии базы нет"
  [ "$(titles "$copy/meeting_minutes.sqlite")" = "$want" ] && [ "$(lines "$copy/meeting_minutes.sqlite")" = 6 ] || fail "В копии базы не те встречи"
  echo "ok   копия базы сделана, встречи в ней те же"
else
  [ ! -e "$data/early-channel" ] && [ ! -e "$data/backups" ] || fail "Обычная сборка завела ранний канал"
  echo "ok   у обычной сборки ни отметки, ни копий"
fi

launch "$old" back
sleep 10; alive back; quit
[ "$(titles "$db")" = "$want" ] || fail "После отката встречи не те: $(titles "$db")"
echo "ok   вышедшая версия открывает базу после новой"
