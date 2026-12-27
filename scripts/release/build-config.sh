#!/usr/bin/env bash
# То, чем сборка релиза отличается от tauri.conf.json (pnpm tauri build --config). Сам конфиг не
# меняется: локальная сборка остаётся прежней.
#  - интерфейс уже собран отдельным шагом (beforeBuildCommand снят), включены архивы обновления;
#  - окно .dmg: фон 680x480 pt, места значков совпадают с картинкой (dmg/make-background.swift);
#  - кнопки окна: раннер собирает с SDK macOS 15, и система рисует их прежними, 52 x 12 pt. Место из
#    tauri.conf.json подобрано под кнопки SDK 26 (60 x 14 pt), с ним группа стояла выше и левее
#    центра подложки (WindowBar). Перейдёт раннер на Xcode 26: убрать и посмотреть снимок окна;
#  - EARLY_VERSION: ранняя версия, номер и адрес обновлений (docs/release.md, «Ранние версии»);
#  - DRY_UPDATER_PUBKEY: одноразовый ключ обновлений, signing=throwaway.
# Запуск: bash scripts/release/build-config.sh <фон .dmg>

set -euo pipefail

root="${SHADE_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
background="${1:?фон .dmg}"
early_url=$(sed -n 's/^pub const EARLY_ENDPOINT: &str = "\(.*\)";/\1/p' "$root/frontend/src-tauri/src/early.rs")
[ -n "$early_url" ] || { echo "::error::Нет EARLY_ENDPOINT в early.rs" >&2; exit 1; }

# Списки в --config заменяются целиком: окно берётся из конфига, меняется только место кнопок
jq --arg bg "$background" --arg early "${EARLY_VERSION:-}" --arg url "$early_url" --arg key "${DRY_UPDATER_PUBKEY:-}" '{
  build: { beforeBuildCommand: null },
  bundle: {
    createUpdaterArtifacts: true,
    macOS: { dmg: {
      background: $bg,
      windowSize: { width: 680, height: 480 },
      appPosition: { x: 170, y: 120 },
      applicationFolderPosition: { x: 510, y: 120 }
    } }
  },
  app: { windows: (.app.windows | .[0].trafficLightPosition = { x: 17, y: 19 }) }
}
+ (if $early == "" then {} else { version: $early } end)
+ (if $early == "" and $key == "" then {} else { plugins: { updater: (
    (if $early == "" then {} else { endpoints: ([$url] + .plugins.updater.endpoints) } end)
    + (if $key == "" then {} else { pubkey: $key } end)
  ) } } end)' "$root/frontend/src-tauri/tauri.conf.json"
