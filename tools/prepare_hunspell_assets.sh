#!/usr/bin/env bash
# Готовит закреплённые ресурсы орфографии для сборки APK:
#   app/src/main/cpp/vendor/hunspell        — исходники Hunspell 1.7.2
#   app/src/main/assets/hunspell            — ru_RU.aff / ru_RU.dic + README + PROVENANCE
#   app/src/main/assets/licenses            — полный текст лицензии Hunspell (MPL 1.1)
#
# Версии движка и словаря закреплены коммитами и проверяются по SHA-256:
# подмена словаря или несовпадение хеша останавливает сборку, а не меняет
# поведение проверки молча.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$ROOT/app/src/main/cpp/vendor/hunspell"
ASSETS="$ROOT/app/src/main/assets/hunspell"
LICENSES="$ROOT/app/src/main/assets/licenses"

HUNSPELL_COMMIT="2969be996acad84b91ab3875b1816636fe61a40e"
DICT_COMMIT="32b006a2c22a4ac7e8ed3f03346f7b3d85a970a4"
DICT_BASE="https://raw.githubusercontent.com/LibreOffice/dictionaries/$DICT_COMMIT/ru_RU"

AFF_SHA256="38ce7d4af78e211e9bafe4bf7e3d6a2c420591136cb738ec6648f8fdf6524cd7"
DIC_SHA256="f6047416a0204adbecf3a451b874ec8a97ee37e2cbc714466ef04d8dbcc0d6fc"
README_SHA256="262af2f6ad70a61e5ee1332ff44fa8ee50edca819cf33207d8ad6ba6a0c9be52"

verify() {
  local file="$1" expected="$2"
  local actual
  actual="$(sha256sum "$file" | awk '{print $1}')"
  if [ "$actual" != "$expected" ]; then
    echo "SHA-256 mismatch for $file: $actual != $expected" >&2
    exit 1
  fi
}

mkdir -p "$ASSETS" "$LICENSES" "$(dirname "$VENDOR")"

if [ ! -f "$VENDOR/hunspell.cxx" ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  git -c advice.detachedHead=false clone --filter=blob:none --no-checkout https://github.com/hunspell/hunspell.git "$TMP/hunspell"
  git -C "$TMP/hunspell" fetch --depth=1 origin "$HUNSPELL_COMMIT"
  git -C "$TMP/hunspell" checkout --detach FETCH_HEAD
  rm -rf "$VENDOR"
  cp -R "$TMP/hunspell/src/hunspell" "$VENDOR"
  # Autotools обычно генерирует этот заголовок; статическая сборка Android — нет.
  sed -e 's/@HAVE_VISIBILITY@/1/g' "$VENDOR/hunvisapi.h.in" > "$VENDOR/hunvisapi.h"
  cp "$TMP/hunspell/COPYING.MPL" "$LICENSES/hunspell-MPL-1.1.txt"
fi

if [ ! -f "$ASSETS/ru_RU.dic" ] || [ ! -f "$ASSETS/ru_RU.aff" ]; then
  curl --fail --location --silent --show-error "$DICT_BASE/ru_RU.aff" -o "$ASSETS/ru_RU.aff"
  curl --fail --location --silent --show-error "$DICT_BASE/ru_RU.dic" -o "$ASSETS/ru_RU.dic"
  curl --fail --location --silent --show-error "$DICT_BASE/README_ru_RU.txt" -o "$ASSETS/README_ru_RU.txt"
fi

verify "$ASSETS/ru_RU.aff" "$AFF_SHA256"
verify "$ASSETS/ru_RU.dic" "$DIC_SHA256"
verify "$ASSETS/README_ru_RU.txt" "$README_SHA256"

# Лексикон «ё»: словарь LibreOffice принимает формы с «е» наравне с «ё», поэтому
# строгий режим проверяется отдельным списком слов с «ё», собранным из того же
# закреплённого .dic. Файл генерируется детерминированно.
python3 - "$ASSETS/ru_RU.dic" "$ASSETS/yo-lexicon.txt" <<'PY'
import sys
source, target = sys.argv[1], sys.argv[2]
words = set()
with open(source, encoding="utf-8", errors="replace") as handle:
    for index, line in enumerate(handle):
        if index == 0:
            continue
        word = line.strip().split("/", 1)[0].strip().lower()
        if word and "ё" in word:
            words.add(word)
with open(target, "w", encoding="utf-8") as handle:
    handle.write("\n".join(sorted(words)) + "\n")
print(f"yo-lexicon: {len(words)} words")
PY

cp "$ASSETS/README_ru_RU.txt" "$LICENSES/LibreOffice-ru_RU-README.txt"
printf 'hunspell=%s\ndictionary=%s\naff_sha256=%s\ndic_sha256=%s\n' \
  "$HUNSPELL_COMMIT" "$DICT_COMMIT" "$AFF_SHA256" "$DIC_SHA256" > "$ASSETS/PROVENANCE.txt"

echo "Готово: Hunspell $HUNSPELL_COMMIT, словарь ru_RU $DICT_COMMIT"
