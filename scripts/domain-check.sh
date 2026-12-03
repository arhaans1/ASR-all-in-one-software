#!/usr/bin/env bash
# End-to-end check of a client's custom domain once it's added in the app:
#   bash scripts/domain-check.sh demo-site.example.com [page-slug]
# Checks the DNS record, the HTTPS certificate, the home page (/) and, if given, /<page-slug>.
set -uo pipefail
host="${1:?usage: domain-check.sh <hostname> [page-slug]}"
slug="${2:-}"
fail=0
body=$(mktemp)
trap 'rm -f "$body"' EXIT
ok() { printf '  ok    %s\n' "$1"; }
bad() { printf '  FAIL  %s\n' "$1"; fail=1; }

echo "DNS"
cname=$(dig +short CNAME "$host" 2>/dev/null | head -1)
a=$(dig +short A "$host" 2>/dev/null | tr '\n' ' ')
if [[ "$cname" == *vercel-dns.com. ]]; then ok "CNAME $cname"
elif [[ "$a" == *76.76.21.21* ]]; then ok "A $a"
elif [[ -z "$cname$a" ]]; then echo "  skip  no dig answer (check DNS at the registrar)"
else bad "points elsewhere: CNAME '$cname' A '$a' (want cname.vercel-dns.com or 76.76.21.21)"; fi

echo "HTTPS"
cert=$(curl -sS -o /dev/null -w '%{ssl_verify_result} %{http_code}' "https://$host/" 2>&1)
if [[ "$cert" == 0\ * ]]; then ok "certificate valid (status ${cert#* })"; else bad "certificate or connection problem: $cert"; fi

check_page() {
  local path="$1" code
  code=$(curl -sS -o "$body" -w '%{http_code}' "https://$host$path" 2>/dev/null)
  if [[ "$code" == 200 ]]; then ok "$path -> 200 ($(grep -o '<title>[^<]*'  "$body" | head -1 | sed 's/<title>//'))"
  else bad "$path -> $code"; fi
}
echo "Pages"
check_page "/"
[[ -n "$slug" ]] && check_page "/$slug"
exit $fail
