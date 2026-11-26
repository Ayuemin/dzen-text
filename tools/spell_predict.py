#!/usr/bin/env python3
"""Прогон корпуса через настоящий Hunspell и запись предсказаний.

Детекция — режим `-l` (список отвергнутых слов): он возвращает ровно те слова,
которые Hunspell считает ошибочными, без построчного сопоставления с входом.
Варианты замены — отдельный вызов `-a` для каждого отвергнутого слова: в
пакетном режиме строки легко рассинхронизировать, а здесь ответ однозначен.

    python3 tools/spell_predict.py --hunspell build/hunspell-cli \
        --dict app/src/main/assets/hunspell --words build/corpus-words.json \
        --out build/spell-predictions.json --extra app/src/main/assets/hunspell/extra-words.txt
"""
import argparse
import json
import subprocess
import sys


def run(binary: str, dictionary: str, mode: str, payload: str):
    process = subprocess.run(
        [binary, "-d", dictionary, mode, "-i", "utf-8"],
        input=payload.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if process.returncode != 0:
        print(process.stderr.decode("utf-8", "replace"), file=sys.stderr)
        raise SystemExit(f"hunspell {mode} завершился с ошибкой")
    return process.stdout.decode("utf-8", "replace")


def misspelled(binary: str, dictionary: str, words):
    out = run(binary, dictionary, "-l", "\n".join(words) + "\n")
    return {line.strip() for line in out.splitlines() if line.strip()}


def suggestions(binary: str, dictionary: str, word: str, limit: int = 5):
    out = run(binary, dictionary, "-a", word + "\n")
    for line in out.splitlines():
        if line.startswith("&"):
            _, _, tail = line.partition(":")
            items = [item.strip() for item in tail.split(",") if item.strip()]
            return items[:limit]
        if line.startswith("#"):
            return []
    return []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--hunspell", default="hunspell")
    parser.add_argument("--dict", required=True, help="каталог с ru_RU.aff и ru_RU.dic")
    parser.add_argument("--words", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--extra", default="", help="встроенный список слов, который приложение добавляет к словарю")
    parser.add_argument("--suggest-limit", type=int, default=5)
    args = parser.parse_args()

    with open(args.words, encoding="utf-8") as handle:
        words = json.load(handle)

    extra = set()
    if args.extra:
        with open(args.extra, encoding="utf-8") as handle:
            for line in handle:
                word = line.strip().lower()
                if word and not word.startswith("#"):
                    extra.add(word)
        print(f"extra words applied: {len(extra)}")

    dictionary = args.dict + "/ru_RU"
    bad = misspelled(args.hunspell, dictionary, words)
    # Приложение добавляет встроенный список слов к словарю в рантайме (add()),
    # поэтому для замера те же слова считаются принятыми.
    bad = {word for word in bad if word.lower() not in extra}

    predictions = {}
    for word in words:
        if word in bad:
            predictions[word] = {
                "misspelled": True,
                "suggestions": suggestions(args.hunspell, dictionary, word, args.suggest_limit),
            }
        else:
            predictions[word] = {"misspelled": False, "suggestions": []}

    with open(args.out, "w", encoding="utf-8") as handle:
        json.dump(predictions, handle, ensure_ascii=False, indent=1)
    print(f"predicted {len(predictions)} words, misspelled {len(bad)} -> {args.out}")


if __name__ == "__main__":
    main()
