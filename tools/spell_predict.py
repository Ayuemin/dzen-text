#!/usr/bin/env python3
"""Прогон корпуса через настоящий Hunspell и запись предсказаний.

Читает JSON-файл со списком слов, проверяет их пакетно в режиме `-a` и пишет
JSON-карту: слово -> {misspelled, suggestions}. Движок и словарь задаются
аргументами; в CI используется закреплённая сборка Hunspell и закреплённый
ru_RU из assets.

    python3 tools/spell_predict.py --hunspell build/hunspell/src/tools/hunspell \
        --dict app/src/main/assets/hunspell --words /tmp/words.json --out /tmp/pred.json
"""
import argparse
import json
import subprocess
import sys


def predict(binary: str, dictionary: str, words):
    payload = "\n".join(words) + "\n"
    process = subprocess.run(
        [binary, "-d", dictionary, "-a", "-i", "utf-8"],
        input=payload.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    out = process.stdout.decode("utf-8", "replace").splitlines()
    result = {}
    index = 0
    for line in out:
        if not line or line.startswith("@") or line.startswith("Hunspell") or line.startswith("SEARCH"):
            continue
        if line.startswith("&"):
            # & word count offset: suggestion, suggestion
            head, _, tail = line.partition(":")
            parts = head.split()
            word = parts[1] if len(parts) > 1 else ""
            suggestions = [item.strip() for item in tail.split(",") if item.strip()]
            if word:
                result[word] = {"misspelled": True, "suggestions": suggestions[:5]}
        elif line.startswith("#"):
            parts = line.split()
            word = parts[1] if len(parts) > 1 else ""
            if word:
                result[word] = {"misspelled": True, "suggestions": []}
        elif line.startswith("*") or line.startswith("+") or line.startswith("-"):
            parts = line.split()
            word = parts[1] if len(parts) > 1 else ""
            if word:
                result[word] = {"misspelled": False, "suggestions": []}
        else:
            # Строка без префикса — корректное слово.
            word = line.strip()
            if word and index < len(words):
                result[word] = {"misspelled": False, "suggestions": []}
        index += 1
    if process.returncode != 0 and not result:
        print(process.stderr.decode("utf-8", "replace"), file=sys.stderr)
        raise SystemExit("hunspell завершился с ошибкой")
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--hunspell", default="hunspell")
    parser.add_argument("--dict", required=True, help="каталог с ru_RU.aff и ru_RU.dic")
    parser.add_argument("--words", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--extra", default="", help="встроенный список слов, который приложение добавляет к словарю")
    args = parser.parse_args()

    with open(args.words, encoding="utf-8") as handle:
        words = json.load(handle)
    predictions = predict(args.hunspell, args.dict + "/ru_RU", words)

    # Приложение добавляет встроенный список слов в рантайме (add()). Для замера
    # качества применяем тот же список к предсказаниям: это те же слова, что
    # реально не будут помечены на устройстве.
    if args.extra:
        extra = set()
        with open(args.extra, encoding="utf-8") as handle:
            for line in handle:
                word = line.strip().lower()
                if word and not word.startswith("#"):
                    extra.add(word)
        for word in list(predictions):
            if word.lower() in extra:
                predictions[word] = {"misspelled": False, "suggestions": []}
        print(f"extra words applied: {len(extra)}")
    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(predictions, handle, ensure_ascii=False, indent=1)
    print(f"predicted {len(predictions)} words -> {args.out}")


if __name__ == "__main__":
    main()
