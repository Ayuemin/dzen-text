#!/usr/bin/env python3
"""Единый пакет правил Дзена: валидация и детерминированный ресурс для APK.

`rules/dzen-rules.json` — единственный сопровождаемый источник. Из него
генерируется `app/src/main/assets/www/js/00-dzen-rules.js`, который грузится
рантаймом. Сборка обязана падать, если пакет невалиден или ресурс устарел.

    python3 tools/check_dzen_rules.py           # проверить и обновить ресурс
    python3 tools/check_dzen_rules.py --check   # только проверить (CI)
"""

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "rules/dzen-rules.json"
TARGET = ROOT / "app/src/main/assets/www/js/00-dzen-rules.js"

SEVERITIES = {"warning", "critical"}
# Провенанс генерации остаётся в JSON для истории, но не попадает в APK:
# рантайму нужны только правила, версия и ручные пункты.
RUNTIME_EXCLUDED = {"generator", "privacy"}
SCOPES = {"all", "title", "body"}
CATEGORY_FIELDS = {"id", "title", "severity", "scope", "phrases", "stems", "explanation"}


def canonical(pack):
    return json.dumps(pack, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def validate(pack):
    errors = []
    if not isinstance(pack, dict):
        return ["$: ожидается объект"]
    if pack.get("schema") != 2:
        errors.append("$.schema: ожидается 2")
    version = pack.get("version")
    if not isinstance(version, str) or not version.strip():
        errors.append("$.version: обязательная непустая версия")
    if not isinstance(pack.get("source_sha256"), str) or not pack["source_sha256"].strip():
        errors.append("$.source_sha256: обязательная контрольная сумма источника")
    categories = pack.get("categories")
    if not isinstance(categories, list) or not categories:
        return errors + ["$.categories: нужен непустой массив"]

    seen = set()
    for index, category in enumerate(categories):
        path = f"$.categories[{index}]"
        if not isinstance(category, dict):
            errors.append(f"{path}: ожидается объект")
            continue
        missing = CATEGORY_FIELDS - set(category)
        if missing:
            errors.append(f"{path}: нет полей {', '.join(sorted(missing))}")
        category_id = category.get("id")
        if not isinstance(category_id, str) or not category_id.strip():
            errors.append(f"{path}.id: обязательный id")
        elif category_id in seen:
            errors.append(f"{path}.id: дубликат «{category_id}»")
        else:
            seen.add(category_id)
        if category.get("severity") not in SEVERITIES:
            errors.append(f"{path}.severity: допустимы {sorted(SEVERITIES)}")
        if category.get("scope") not in SCOPES:
            errors.append(f"{path}.scope: допустимы {sorted(SCOPES)}")
        for field in ("phrases", "stems"):
            values = category.get(field)
            if not isinstance(values, list):
                errors.append(f"{path}.{field}: ожидается массив")
                continue
            for value in values:
                if not isinstance(value, str) or not value.strip():
                    errors.append(f"{path}.{field}: пустое значение")
        score = category.get("min_score")
        if not isinstance(score, (int, float)) or isinstance(score, bool):
            errors.append(f"{path}.min_score: ожидается число")
        title = category.get("title")
        if not isinstance(title, str) or not title.strip():
            errors.append(f"{path}.title: обязательный заголовок")

    manual = pack.get("manual_checks")
    if not isinstance(manual, list) or not all(isinstance(x, str) and x.strip() for x in manual):
        errors.append("$.manual_checks: нужен массив непустых строк")
    return errors


def render(pack, digest):
    body = json.dumps(pack, ensure_ascii=False, sort_keys=True, indent=1)
    return (
        "// Сгенерировано tools/check_dzen_rules.py из rules/dzen-rules.json.\n"
        f"// sha256={digest}\n"
        "// Руками не править: измените JSON и перегенерируйте ресурс.\n"
        "window.DZEN_RULES_PACK = "
        + body
        + ";\nwindow.DZEN_RULES_PACK_META = {\"sourceSha256\": \""
        + digest
        + "\", \"source\": \"rules/dzen-rules.json\"};\n"
    )


def main():
    check_only = "--check" in sys.argv[1:]
    try:
        pack = json.loads(PACK.read_text(encoding="utf-8"))
    except Exception as error:  # noqa: BLE001 - build gate must report any parse error
        raise SystemExit(f"DZEN RULES: rules/dzen-rules.json не разобран: {error}")

    errors = validate(pack)
    if errors:
        raise SystemExit("\n".join("DZEN RULES: " + e for e in errors))

    runtime = {key: value for key, value in pack.items() if key not in RUNTIME_EXCLUDED}
    digest = hashlib.sha256(canonical(runtime).encode("utf-8")).hexdigest()
    rendered = render(runtime, digest)
    current = TARGET.read_text(encoding="utf-8") if TARGET.exists() else ""

    if check_only:
        if current != rendered:
            raise SystemExit(
                "DZEN RULES: ресурс устарел. Запустите python3 tools/check_dzen_rules.py"
            )
    elif current != rendered:
        TARGET.write_text(rendered, encoding="utf-8")

    print(
        "Dzen rules OK: version={version}, categories={count}, sha256={digest}".format(
            version=pack["version"], count=len(pack["categories"]), digest=digest[:16]
        )
    )


if __name__ == "__main__":
    main()
