#!/usr/bin/env bash
# Makes the fonts of the editorial document style (docs/DOCUMENTS.md "Styles") from the full TrueType files:
#   pip install fonttools brotli && scripts/document-fonts.sh <folder with the Poppins and Fira Sans .ttf files>
# Sources: github.com/google/fonts, ofl/poppins and ofl/firasans.
set -euo pipefail
src=$1
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chars="U+0020-007E,U+00A0-017F,U+0218-021B,U+02C6,U+02DA,U+02DC,U+2002-200A,U+2010-2015,U+2018-2022,U+2026,U+202F,U+2030,U+2032,U+2033,U+2039,U+203A,U+203C,U+2044,U+20AC,U+20B9,U+2122,U+2190-2193,U+2212,U+2215,U+2219,U+221A,U+221E,U+2248,U+2260,U+2264,U+2265,U+25CF"
out="$root/packages/core/src/document-fonts.generated.ts"
{
  echo "// Poppins and Fira Sans (SIL Open Font License, packages/core/fonts/documents), Latin subset, base64 TrueType. Made by"
  echo "// scripts/document-fonts.sh; imported only when an editorial PDF is made."
  echo "export const DOCUMENT_FONTS: Record<string, string> = {"
  for name in Poppins-Regular Poppins-Medium Poppins-Bold FiraSans-Regular FiraSans-SemiBold FiraSans-Italic FiraSans-SemiBoldItalic; do
    pyftsubset "$src/$name.ttf" --unicodes="$chars" --layout-features='kern,liga,mark,mkmk,ccmp,locl' --no-hinting --desubroutinize --output-file="$tmp/$name.ttf"
    pyftsubset "$src/$name.ttf" --unicodes="$chars" --layout-features='kern,liga,mark,mkmk,ccmp,locl,tnum' --no-hinting --flavor=woff2 --output-file="$root/apps/web/src/components/billing-doc/fonts/$name.woff2"
    echo "  \"$name\": \"$(base64 -w0 "$tmp/$name.ttf")\","
  done
  echo "};"
} > "$out"
