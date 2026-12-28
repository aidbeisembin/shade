#!/usr/bin/env bash
# Тест скриптов релиза (scripts/release) без сборки. Случаи из таблицы PR:
#  - версия: тег совпал; тег другой; тег без v; tauri.conf.json и Cargo.toml разошлись;
#  - секреты: все на месте; секрета сертификата нет (понятная ошибка); подпись «-» (ad-hoc) не принимается;
#  - latest.json: обе записи darwin-aarch64, адрес не https, нет подписи;
#  - подпись обновления: сходится с pubkey; файл подменён (битая подпись); чужой ключ;
#  - ранняя версия: номер между вышедшей и следующей; --config обычной сборки не меняет адрес и версию,
#    у ранней свой адрес первым; окно отличается только местом кнопок;
#  - публикация ранней: latest.json последним, лишние архивы уходят, общий релиз не трогается;
#  - описание релиза и README: сначала Терминал, потом .dmg; запасная команда xattr; ссылка на чат
#    только когда задана.
# Нужны jq; для подписи обновления minisign (без него эти случаи пропускаются с пометкой).
# Запуск: bash scripts/release/test-release.sh (macOS и Linux).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

pass=0 fail=0 skip=0
run() {
  set +e
  OUT=$("$@" 2>&1)
  CODE=$?
  set -e
}
check() {
  local name="$1"; shift
  if "$@"; then pass=$((pass + 1)); echo "ok   $name"; else fail=$((fail + 1)); echo "FAIL $name"; echo "$OUT" | sed 's/^/     /'; fi
}
has() { grep -qF -- "$1" <<<"$OUT"; }
# Строка $1 есть в $OUT и стоит раньше строки $2
first_then() {
  local a b
  a=$(grep -nF -- "$1" <<<"$OUT" | head -1 | cut -d: -f1); b=$(grep -nF -- "$2" <<<"$OUT" | head -1 | cut -d: -f1)
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]
}

# Копия корня с нужными файлами: версии и константа чата меняются без правки репозитория
fake_root() {
  rm -rf "$WORK/root"
  mkdir -p "$WORK/root/frontend/src-tauri" "$WORK/root/frontend/src/shade/lib"
  cp "$ROOT/frontend/src-tauri/tauri.conf.json" "$ROOT/frontend/src-tauri/Cargo.toml" "$WORK/root/frontend/src-tauri/"
  cp "$ROOT/frontend/src/shade/lib/beta-chat.ts" "$WORK/root/frontend/src/shade/lib/"
  mkdir -p "$WORK/root/release-notes"
  printf '%s\n' '{"version":"0.5.0-beta.1","title":"Тестовый выпуск","changes":["Первое изменение","Второе изменение"]}' > "$WORK/root/release-notes/0.5.0-beta.1.ru.json"
  printf '%s\n' '{"version":"0.5.0-beta.1","title":"Test release","changes":["First change"]}' > "$WORK/root/release-notes/0.5.0-beta.1.en.json"
}
V=$(jq -r .version "$ROOT/frontend/src-tauri/tauri.conf.json")

# --- Переменная вплотную к не-ASCII (кавычка-ёлочка или многоточие сразу после имени): bash без UTF-8
# локали (раннер, curl | bash) читает байты как часть имени и падает на set -u. Писать ${x} ---
OUT=$(LC_ALL=C perl -ne 'print "$ARGV:$.: $_" if /\$[A-Za-z_][A-Za-z0-9_]*[\x80-\xff]/; close ARGV if eof' "$HERE"/*.sh "$HERE/../install.sh")
check "скрипты: нет \$имя вплотную к не-ASCII" test -z "$OUT"

# --- версия ---
fake_root
run env SHADE_ROOT="$WORK/root" bash "$HERE/check-version.sh" "v$V"
check "версия: тег v$V совпал" test "$CODE" = 0 -a "$OUT" = "$V"
run env SHADE_ROOT="$WORK/root" bash "$HERE/check-version.sh" "v9.9.9"
check "версия: другой тег падает" test "$CODE" != 0
check "версия: сказано, что не совпадает" has "не совпадает"
run env SHADE_ROOT="$WORK/root" bash "$HERE/check-version.sh" "$V"
check "версия: тег без v падает" test "$CODE" != 0
c="$WORK/root/frontend/src-tauri/Cargo.toml"
awk '!done && /^version = / { print "version = \"0.0.1\""; done = 1; next } { print }' "$c" > "$c.new" && mv "$c.new" "$c"
run env SHADE_ROOT="$WORK/root" bash "$HERE/check-version.sh"
check "версия: tauri.conf.json и Cargo.toml разошлись" test "$CODE" != 0
check "версия: сказано, что расходятся" has "Версии расходятся"

# --- «Что нового» к версии ---
notes_root() {
  rm -rf "$WORK/notes"; mkdir -p "$WORK/notes/release-notes"
  echo '{"releases":[{"version":"1.2.3","date":"2026-12-10","published":true}]}' > "$WORK/notes/release-notes/index.json"
  for l in ru en; do echo '{"version":"1.2.3","changes":["Правка"]}' > "$WORK/notes/release-notes/1.2.3.$l.json"; done
}
notes_root
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.3
check "выпуск: всё на месте" test "$CODE" = 0
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.4
check "выпуск: версии нет в index.json" test "$CODE" != 0
check "выпуск: сказано, чего нет" has "нет версии 1.2.4"
rm "$WORK/notes/release-notes/1.2.3.en.json"
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.3
check "выпуск: без английского текста падает" test "$CODE" != 0
notes_root; echo '{"releases":[{"version":"1.2.3","date":"2026-12-10","published":false}]}' > "$WORK/notes/release-notes/index.json"
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.3
check "выпуск: черновик падает" test "$CODE" != 0
notes_root; echo '{"version":"1.2.3","changes":[]}' > "$WORK/notes/release-notes/1.2.3.ru.json"
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.3
check "выпуск: пустой список изменений падает" test "$CODE" != 0
notes_root; echo '{"version":"1.2.3","title":"Очень длинный заголовок выпуска, который на телефоне займёт три строки","changes":["Правка"]}' > "$WORK/notes/release-notes/1.2.3.ru.json"
run env SHADE_ROOT="$WORK/notes" bash "$HERE/check-release-notes.sh" 1.2.3
check "выпуск: длинный заголовок падает" test "$CODE" != 0
check "выпуск: сказано, сколько знаков" has "нужно до 48"
run env SHADE_ROOT="$ROOT" bash "$HERE/check-release-notes.sh" "$V"
check "выпуск: у текущей версии $V текст есть" test "$CODE" = 0

# --- секреты ---
all_secrets=(MACOS_CERTIFICATE=x MACOS_CERTIFICATE_PASSWORD=x "MACOS_SIGNING_IDENTITY=Shade Beta Signing" TAURI_SIGNING_PRIVATE_KEY=x TAURI_SIGNING_PRIVATE_KEY_PASSWORD=x)
run env -i PATH="$PATH" "${all_secrets[@]}" bash "$HERE/require-secrets.sh"
check "секреты: все на месте" test "$CODE" = 0
run env -i PATH="$PATH" MACOS_CERTIFICATE_PASSWORD=x "MACOS_SIGNING_IDENTITY=Shade Beta Signing" TAURI_SIGNING_PRIVATE_KEY=x TAURI_SIGNING_PRIVATE_KEY_PASSWORD=x bash "$HERE/require-secrets.sh"
check "секреты: нет сертификата, сборка падает" test "$CODE" != 0
check "секреты: ошибка называет секрет" has "Нет секрета MACOS_CERTIFICATE"
check "секреты: ad-hoc не подставляется (сказано)" has "ad-hoc подпись не подставляется"
run env -i PATH="$PATH" MACOS_CERTIFICATE=x MACOS_CERTIFICATE_PASSWORD=x MACOS_SIGNING_IDENTITY=- TAURI_SIGNING_PRIVATE_KEY=x TAURI_SIGNING_PRIVATE_KEY_PASSWORD=x bash "$HERE/require-secrets.sh"
check "секреты: имя «-» (ad-hoc) отклонено" test "$CODE" != 0
run env -i PATH="$PATH" MACOS_CERTIFICATE=x MACOS_CERTIFICATE_PASSWORD=x "MACOS_SIGNING_IDENTITY=Shade Beta Signing" bash "$HERE/require-secrets.sh"
check "секреты: нет ключа обновлений, сборка падает" test "$CODE" != 0

# --- latest.json ---
printf 'c2lnbmF0dXJl\n' > "$WORK/a.sig"
run bash "$HERE/make-latest-json.sh" 0.5.0-beta.1 https://github.com/aidbeisembin/shade/releases/download/v0.5.0-beta.1/Shade_aarch64.app.tar.gz "$WORK/a.sig" "Shade 0.5.0-beta.1"
check "latest.json: код 0" test "$CODE" = 0
check "latest.json: версия" test "$(jq -r .version <<<"$OUT")" = 0.5.0-beta.1
check "latest.json: darwin-aarch64" test "$(jq -r '.platforms["darwin-aarch64"].signature' <<<"$OUT")" = c2lnbmF0dXJl
check "latest.json: darwin-aarch64-app" test "$(jq -r '.platforms["darwin-aarch64-app"].url' <<<"$OUT")" = https://github.com/aidbeisembin/shade/releases/download/v0.5.0-beta.1/Shade_aarch64.app.tar.gz
check "latest.json: дата RFC 3339" bash -c "jq -r .pub_date <<<'$OUT' | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$'"
run bash "$HERE/make-latest-json.sh" 0.5.0 http://example.com/a.tar.gz "$WORK/a.sig"
check "latest.json: адрес не https отклонён" test "$CODE" != 0
run bash "$HERE/make-latest-json.sh" 0.5.0 https://example.com/a.tar.gz "$WORK/missing.sig"
check "latest.json: без подписи отклонён" test "$CODE" != 0

# --- ранние версии ---
run bash "$HERE/early-version.sh" v0.5.0-beta.6 23
check "ранняя: между beta.6 и beta.7" test "$CODE" = 0 -a "$OUT" = 0.5.0-beta.6.23
run bash "$HERE/early-version.sh" v0.5.0 23
check "ранняя: после обычной 0.5.0" test "$CODE" = 0 -a "$OUT" = 0.5.1-early.23
run bash "$HERE/early-version.sh" early 23
check "ранняя: непонятная вышедшая версия падает" test "$CODE" != 0
run bash "$HERE/early-version.sh" v0.5.0-beta.6 ""
check "ранняя: без номера прогона падает" test "$CODE" != 0

conf="$ROOT/frontend/src-tauri/tauri.conf.json"
EARLY_URL=$(sed -n 's/^pub const EARLY_ENDPOINT: &str = "\(.*\)";/\1/p' "$ROOT/frontend/src-tauri/src/early.rs")
STABLE_URL=$(jq -r '.plugins.updater.endpoints[0]' "$conf")
run env -u EARLY_VERSION -u DRY_UPDATER_PUBKEY bash "$HERE/build-config.sh" /bg.png
check "сборка: обычная не меняет версию и обновления" test "$CODE" = 0 -a "$(jq -c '[has("version"), has("plugins")]' <<<"$OUT")" = '[false,false]'
check "сборка: фон .dmg и архив обновления" test "$(jq -r '.bundle | "\(.macOS.dmg.background) \(.createUpdaterArtifacts)"' <<<"$OUT")" = "/bg.png true"
check "сборка: у окна меняется только место кнопок" test "$(jq -cS '.app.windows[0].trafficLightPosition = null | .app.windows' <<<"$OUT")" = "$(jq -cS '.app.windows[0].trafficLightPosition = null | .app.windows' "$conf")"
check "сборка: кнопки окна для SDK 15" test "$(jq -c '.app.windows[0].trafficLightPosition' <<<"$OUT")" = '{"x":17,"y":19}'
run env -u DRY_UPDATER_PUBKEY EARLY_VERSION=0.5.0-beta.6.23 bash "$HERE/build-config.sh" /bg.png
check "сборка: ранняя версия" test "$(jq -r .version <<<"$OUT")" = 0.5.0-beta.6.23
check "сборка: ранний адрес первым, обычный вторым" test -n "$EARLY_URL" -a "$(jq -r '.plugins.updater.endpoints | join(" ")' <<<"$OUT")" = "$EARLY_URL $STABLE_URL"
check "сборка: ключ обновлений ранней прежний" test "$(jq -c '.plugins.updater | has("pubkey")' <<<"$OUT")" = false
run env -u EARLY_VERSION DRY_UPDATER_PUBKEY=k bash "$HERE/build-config.sh" /bg.png
check "сборка: одноразовый ключ" test "$(jq -r '.plugins.updater.pubkey' <<<"$OUT")" = k

# gh подставной: пишет вызовы, на view отвечает списком архивов
stub="$WORK/gh-stub"; mkdir -p "$stub" "$WORK/early-out"
cat > "$stub/gh" <<'GH'
#!/bin/bash
echo "$*" >> "$GH_LOG"
if [ "$1 $2" = "release view" ]; then
  [ "${GH_NO_RELEASE:-0}" = 1 ] && exit 1
  case "$*" in *assets*) printf '%s\n' Shade_aarch64-0.5.0-beta.6.{9,20,21,22,23}.app.tar.gz ;; esac
fi
exit 0
GH
chmod +x "$stub/gh"
for f in Shade_aarch64.dmg Shade_aarch64.app.tar.gz Shade_aarch64.app.tar.gz.sig; do echo "$f" > "$WORK/early-out/$f"; done
echo '{}' > "$WORK/early-out/latest.json"
export GH_LOG="$WORK/gh.log"
run env PATH="$stub:$PATH" bash "$HERE/publish-early.sh" "$WORK/early-out" 0.5.0-beta.6.23 abc123
OUT="$OUT
$(cat "$GH_LOG")"
check "публикация ранней: код 0" test "$CODE" = 0
check "публикация ранней: релиз не создаётся второй раз" bash -c "! grep -q 'release create' '$GH_LOG'"
check "публикация ранней: latest.json после архива" first_then "Shade_aarch64-0.5.0-beta.6.23.app.tar.gz" "latest.json"
check "публикация ранней: latest.json последней загрузкой" test "$(grep 'release upload' "$GH_LOG" | tail -1 | grep -c latest.json)" = 1
check "публикация ранней: старые архивы уходят, три остаются" test "$(grep -o 'delete-asset early Shade_aarch64-[^ ]*gz ' "$GH_LOG" | tr -d '\n')" = "delete-asset early Shade_aarch64-0.5.0-beta.6.9.app.tar.gz delete-asset early Shade_aarch64-0.5.0-beta.6.20.app.tar.gz "
check "публикация ранней: только релиз early" bash -c "! grep '^release ' '$GH_LOG' | grep -vq '^release [a-z-]* early '"
: > "$GH_LOG"
run env PATH="$stub:$PATH" GH_NO_RELEASE=1 bash "$HERE/publish-early.sh" "$WORK/early-out" 0.5.0-beta.6.23 abc123
check "публикация ранней: первый раз создаётся pre-release" bash -c "grep 'release create early' '$GH_LOG' | grep -q -- '--prerelease'"

# --- подпись обновления (minisign, формат Tauri: base64 от файлов minisign) ---
if command -v minisign >/dev/null; then
  cd "$WORK"
  minisign -G -W -p good.pub -s good.key >/dev/null 2>&1
  minisign -G -W -p other.pub -s other.key >/dev/null 2>&1
  printf 'update-bytes' > update.tar.gz
  minisign -S -s good.key -m update.tar.gz -x update.minisig >/dev/null 2>&1
  base64 < update.minisig | tr -d '\n' > update.tar.gz.sig
  conf_for() { jq -n --arg k "$(base64 < "$1" | tr -d '\n')" '{plugins: {updater: {pubkey: $k}}}' > "$2"; }
  conf_for good.pub good.json
  conf_for other.pub other.json
  cd - >/dev/null
  run bash "$HERE/verify-updater-signature.sh" "$WORK/update.tar.gz" "$WORK/update.tar.gz.sig" "$WORK/good.json"
  check "подпись обновления: сходится" test "$CODE" = 0
  printf 'tampered' > "$WORK/update.tar.gz"
  run bash "$HERE/verify-updater-signature.sh" "$WORK/update.tar.gz" "$WORK/update.tar.gz.sig" "$WORK/good.json"
  check "подпись обновления: подменённый файл отклонён" test "$CODE" != 0
  printf 'update-bytes' > "$WORK/update.tar.gz"
  run bash "$HERE/verify-updater-signature.sh" "$WORK/update.tar.gz" "$WORK/update.tar.gz.sig" "$WORK/other.json"
  check "подпись обновления: чужой ключ в конфиге отклонён" test "$CODE" != 0
  check "подпись обновления: сказано, что не поставится" has "обновление не поставится"
elif [ "${SHADE_REQUIRE_MINISIGN:-0}" = 1 ]; then
  fail=$((fail + 1)); echo "FAIL подпись обновления: нет minisign, а в CI он обязателен"
else
  skip=$((skip + 4)); echo "skip подпись обновления: нет minisign"
fi

# --- описание релиза ---
printf 'abc  Shade_aarch64.dmg\n' > "$WORK/SHA256SUMS.txt"
fake_root
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-notes.sh" 0.5.0-beta.1 "$WORK/SHA256SUMS.txt"
check "описание: чат беты из константы репозитория" has "Обсудить в чате беты в Telegram: https://t.me/shadebeta"
sed -i.bak "s|^export const BETA_CHAT_URL = '.*';|export const BETA_CHAT_URL = '';|" "$WORK/root/frontend/src/shade/lib/beta-chat.ts"
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-notes.sh" 0.5.0-beta.1 "$WORK/SHA256SUMS.txt"
check "описание: код 0" test "$CODE" = 0
check "описание: сначала Терминал, потом .dmg" first_then "### 1. Одна строка в Терминале" "### 2. Скачать .dmg"
check "описание: запасная команда xattr" has "xattr -cr /Applications/Shade.app"
check "описание: install.sh сверяет подпись" has "подпись «Shade Beta Signing»"
check "описание: «Всё равно открыть» и про час" has "видна около часа"
check "описание: команда установки" has "curl -fsSL https://aidbeisembin.com/shade/install.sh | bash"
check "описание: суммы" has "abc  Shade_aarch64.dmg"
check "описание: без чата, когда константа пустая" bash -c "! grep -q 'чате беты' <<<'$OUT'"
sed -i.bak "s|^export const BETA_CHAT_URL = '.*';|export const BETA_CHAT_URL = 'https://t.me/shade_beta_test';|" "$WORK/root/frontend/src/shade/lib/beta-chat.ts"
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-notes.sh" 0.5.0-beta.1 "$WORK/SHA256SUMS.txt"
check "описание: чат появляется, когда задан" has "Обсудить в чате беты в Telegram: https://t.me/shade_beta_test"
check "описание: что нового раньше установки" first_then "## Тестовый выпуск" "## Установка"
check "описание: изменения списком" has "- Второе изменение"
check "описание: ссылка на страницу выпуска" has "Подробнее: [https://aidbeisembin.com/shade/whats-new/0-5-0-beta-1]"
check "описание: не обещает, что статистики нет" bash -c "! grep -q 'статистику Shade не собирает' <<<'$OUT'"
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-notes.sh" 0.5.0-beta.2 "$WORK/SHA256SUMS.txt"
check "описание: без текста выпуска сборка падает" test "$CODE" != 0

# --- сводка выпуска для latest.json ---
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-summary.sh" 0.5.0-beta.1 text ru
check "сводка: заголовок первой строкой" test "$(head -n1 <<<"$OUT")" = "Тестовый выпуск"
check "сводка: изменения строками" has "- Первое изменение"
check "сводка: без ссылки и разметки" bash -c "! grep -q '##\\|http' <<<'$OUT'"
run env SHADE_ROOT="$WORK/root" bash "$HERE/release-summary.sh" 0.5.0-beta.1 markdown en
check "сводка: английская страница" has "Details: [https://aidbeisembin.com/shade/en/whats-new/0-5-0-beta-1]"
run env SHADE_ROOT="$ROOT" bash "$HERE/release-summary.sh" "$V" text ru
check "сводка: у текущей версии $V есть" test "$CODE" = 0
NOTES="$OUT"
run bash "$HERE/make-latest-json.sh" "$V" "https://github.com/aidbeisembin/shade/releases/download/v$V/Shade_aarch64.app.tar.gz" "$WORK/a.sig" "$NOTES"
check "latest.json: notes - сводка выпуска" test "$(jq -r .notes <<<"$OUT")" = "$NOTES"

# --- README: тот же порядок способов, запасная команда рядом с инструкцией .dmg ---
# Главный README на английском (страница репозитория), русский в README.ru.md; проверяются оба
OUT=$(cat "$ROOT/README.md")
check "README (en): сначала Терминал, потом .dmg" first_then "### Option 1. One line in Terminal" "### Option 2. Download the .dmg"
check "README (en): команда установки в способе 1" first_then "curl -fsSL https://aidbeisembin.com/shade/install.sh | bash" "### Option 2. Download the .dmg"
check "README (en): xattr после шагов .dmg" first_then "4. In the «Open Shade?» dialog" "xattr -cr /Applications/Shade.app"
OUT=$(cat "$ROOT/README.ru.md")
check "README: сначала Терминал, потом .dmg" first_then "### Способ 1. Одна строка в Терминале" "### Способ 2. Скачать .dmg"
check "README: команда установки в способе 1" first_then "curl -fsSL https://aidbeisembin.com/shade/install.sh | bash" "### Способ 2. Скачать .dmg"
check "README: xattr после шагов .dmg" first_then "<!-- /install-steps -->" "xattr -cr /Applications/Shade.app"

echo
echo "release scripts: ok $pass, fail $fail, skip $skip"
[ "$fail" = 0 ]
