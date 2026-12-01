#!/bin/bash
# Fails unless the app and the disk image are signed with SIGNING_CERT from
# signing.ts, so a release can't go out signed ad hoc or with another key.
# Usage: verify-signature.sh <app> <dmg>
set -Eeuo pipefail

app="${1:?usage: verify-signature.sh <app> <dmg>}"
dmg="${2:?usage: verify-signature.sh <app> <dmg>}"

expected="$(bun -e 'import { SIGNING_CERT } from "./signing.ts"; console.log(SIGNING_CERT.toLowerCase())')"
if [[ -z "$expected" ]]; then
    echo "SIGNING_CERT in signing.ts is empty." >&2
    exit 1
fi

codesign --verify --deep --strict "$app"
codesign --verify "$dmg"

for target in "$app" "$dmg"; do
    requirement="$(codesign -d -r- "$target" 2>&1)"
    if [[ "$(tr '[:upper:]' '[:lower:]' <<<"$requirement")" != *"certificate leaf = h\"$expected\""* ]]; then
        echo "$target is not signed with $expected:" >&2
        echo "$requirement" >&2
        exit 1
    fi
done
echo "Signed with $expected:"
codesign -d -r- "$app" 2>&1 | sed -n 's/^designated => /  /p'
