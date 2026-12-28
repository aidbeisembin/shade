#!/usr/bin/env bash
# Ранняя версия в отдельный релиз `early` (pre-release). /releases/latest его не видит, поэтому
# лендинг, install.sh и обновления у людей остаются на общем выпуске.
# Архив с версией в имени и latest.json последним: пока идёт загрузка, приложение видит прежнюю
# пару целиком. Старые архивы уходят, остаются три.
# Запуск: bash scripts/release/publish-early.sh <папка сборки> <версия> <коммит> (нужны gh и GH_TOKEN)

set -euo pipefail

out="${1:?папка сборки}" version="${2:?версия}" commit="${3:?коммит}"
repo="${GITHUB_REPOSITORY:-aidbeisembin/shade}"
keep=3
archive="Shade_aarch64-$version.app.tar.gz"
notes="Сборка для проверки перед выпуском, сейчас $version (коммит $commit). Может быть сломана. Обычная версия: https://github.com/$repo/releases/latest

Test build before a release. It may be broken. Regular version: https://github.com/$repo/releases/latest"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$out/Shade_aarch64.app.tar.gz" "$work/$archive"
cp "$out/Shade_aarch64.dmg" "$out/latest.json" "$work/"
(cd "$work" && shasum -a 256 Shade_aarch64.dmg "$archive" latest.json > SHA256SUMS.txt)

if gh release view early --repo "$repo" >/dev/null 2>&1; then
  gh release edit early --repo "$repo" --prerelease --title "Shade: тестовая сборка" --notes "$notes"
else
  gh release create early --repo "$repo" --prerelease --latest=false --target "$commit" --title "Shade: тестовая сборка" --notes "$notes"
fi
gh release upload early --repo "$repo" --clobber "$work/$archive" "$work/Shade_aarch64.dmg" "$work/SHA256SUMS.txt"
gh release upload early --repo "$repo" --clobber "$work/latest.json"

old=$(gh release view early --repo "$repo" --json assets --jq '.assets[].name' | grep '\.app\.tar\.gz$' | grep -vxF "$archive" | sort -V || true)
extra=$(($(grep -c . <<<"$old" || true) - keep + 1))
if [ "$extra" -gt 0 ]; then
  head -n "$extra" <<<"$old" | while read -r name; do gh release delete-asset early "$name" --repo "$repo" --yes; done
fi
echo "Ранняя версия $version: https://github.com/$repo/releases/tag/early"
