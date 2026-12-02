#!/usr/bin/env python3
"""Fingerprint CAM on-image copy and optionally exact image bytes; no workflow writes."""

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from fractions import Fraction
from pathlib import Path


def normalized(value):
    if not isinstance(value, str):
        raise ValueError("Expected a string")
    return " ".join(unicodedata.normalize("NFC", value).split())


def required(data, key):
    value = normalized(data.get(key, ""))
    if not value:
        raise ValueError(f"Missing nonempty {key}")
    return value


def digest(data):
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def fingerprint(data):
    if not isinstance(data, dict):
        raise ValueError("Input must be a JSON object")
    client = required(data, "client_folder_id")
    course = required(data, "course_key")
    variant = normalized(data.get("variant_key", "primary"))
    if not variant:
        raise ValueError("variant_key must not be empty")
    ratio = required(data, "aspect_ratio")
    match = re.fullmatch(r"([1-9]\d*)\s*:\s*([1-9]\d*)", ratio)
    if not match:
        raise ValueError("aspect_ratio must contain two positive integers, e.g. 4:5")
    reduced = Fraction(int(match[1]), int(match[2]))
    ratio = f"{reduced.numerator}:{reduced.denominator}"
    fields = data.get("on_image_fields")
    if not isinstance(fields, list) or not fields:
        raise ValueError("on_image_fields must be a nonempty ordered list")
    words = []
    for index, field in enumerate(fields):
        if not isinstance(field, dict) or "text" not in field:
            raise ValueError(f"on_image_fields[{index}] requires text")
        value = normalized(field["text"])
        if not value:
            raise ValueError(f"on_image_fields[{index}] has empty text; omit unused fields")
        words.append(value)
    copy_hash = digest({"schema": 1, "printed_fields": words})
    key = digest({"schema": 1, "client_folder_id": client, "course_key": course,
                  "copy_sha256": copy_hash, "aspect_ratio": ratio, "variant_key": variant})
    return {"schema_version": 1, "copy_sha256": copy_hash, "request_sha256": key,
            "aspect_ratio": ratio, "variant_key": variant}


def file_digest(path):
    result = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Concept JSON with client, course, ratio and on-image fields")
    parser.add_argument("--image", type=Path, help="Optional exact image file to hash")
    parser.add_argument("--output", type=Path, help="Optional new JSON output path; otherwise stdout")
    args = parser.parse_args()
    try:
        data = json.loads(args.input.read_text(encoding="utf-8"))
        result = fingerprint(data)
        if args.image:
            result["image_sha256"] = file_digest(args.image)
            result["image_size_bytes"] = args.image.stat().st_size
        output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            with args.output.open("x", encoding="utf-8") as handle:
                handle.write(output)
        else:
            sys.stdout.write(output)
    except (ValueError, OSError) as exc:
        parser.exit(2, f"fingerprint: {exc}\n")


if __name__ == "__main__":
    main()
