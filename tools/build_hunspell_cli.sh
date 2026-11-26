#!/usr/bin/env bash
# Собирает консольный Hunspell закреплённой версии для прогона корпуса.
#
# В репозитории лежит только библиотечная часть (app/src/main/cpp/vendor/hunspell)
# — её использует Android-сборка. Для замера качества нужен ещё CLI-драйвер
# src/tools/hunspell.cxx, поэтому здесь скачивается тот же закреплённый коммит и
# CLI компилируется обычным g++.
#
#   bash tools/build_hunspell_cli.sh [выходной файл]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/build/hunspell-cli}"
HUNSPELL_COMMIT="2969be996acad84b91ab3875b1816636fe61a40e"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git -c advice.detachedHead=false clone --filter=blob:none --no-checkout https://github.com/hunspell/hunspell.git "$TMP/src"
git -C "$TMP/src" fetch --depth=1 origin "$HUNSPELL_COMMIT"
git -C "$TMP/src" checkout --detach FETCH_HEAD

# hunvisapi.h обычно генерируется autotools; берём подготовленную копию из vendor.
VENDOR="$ROOT/app/src/main/cpp/vendor/hunspell"
if [ ! -f "$VENDOR/hunvisapi.h" ]; then
  echo "Нет $VENDOR/hunvisapi.h — сначала запустите tools/prepare_hunspell_assets.sh" >&2
  exit 1
fi

# hunspell.cxx включает config.h, который обычно генерирует autotools.
# Для CLI достаточно пустого файла: все HAVE_* проверяются через #ifdef.
mkdir -p "$TMP/gen" "$(dirname "$OUT")"
printf '/* generated for the corpus build; no autotools detection */\n' > "$TMP/gen/config.h"

# VERSION обычно задаётся configure; CLI печатает его в -vv.
g++ -std=c++11 -O2 -DHUNSPELL_STATIC -DBUILDING_LIBHUNSPELL -DVERSION=\"1.7.2\" \
  -I"$TMP/gen" -I"$VENDOR" -I"$TMP/src/src/hunspell" \
  -o "$OUT" \
  "$TMP/src/src/tools/hunspell.cxx" \
  "$TMP/src/src/hunspell/affentry.cxx" \
  "$TMP/src/src/hunspell/affixmgr.cxx" \
  "$TMP/src/src/hunspell/csutil.cxx" \
  "$TMP/src/src/hunspell/filemgr.cxx" \
  "$TMP/src/src/hunspell/hashmgr.cxx" \
  "$TMP/src/src/hunspell/hunspell.cxx" \
  "$TMP/src/src/hunspell/hunzip.cxx" \
  "$TMP/src/src/hunspell/phonet.cxx" \
  "$TMP/src/src/hunspell/replist.cxx" \
  "$TMP/src/src/hunspell/suggestmgr.cxx" \
  "$TMP/src/src/parsers/firstparser.cxx" \
  "$TMP/src/src/parsers/textparser.cxx" \
  "$TMP/src/src/parsers/htmlparser.cxx" \
  "$TMP/src/src/parsers/xmlparser.cxx" \
  "$TMP/src/src/parsers/manparser.cxx" \
  "$TMP/src/src/parsers/latexparser.cxx" \
  "$TMP/src/src/parsers/odfparser.cxx"

echo "Hunspell CLI собран: $OUT"
