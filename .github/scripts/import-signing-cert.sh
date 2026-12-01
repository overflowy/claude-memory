#!/bin/bash
# Imports "Claude Memory Signing" from the secrets MACOS_SIGNING_CERT, a
# base64 .p12, and MACOS_SIGNING_CERT_PASSWORD into a keychain of its own,
# and adds that keychain to the search list, where codesign and signing.ts
# look. It writes the keychain's path to $GITHUB_ENV as SIGNING_KEYCHAIN,
# for the step that deletes it.
set -Eeuo pipefail

: "${MACOS_SIGNING_CERT:?is empty: add the secret with scripts/make-signing-cert.sh --github}"
: "${MACOS_SIGNING_CERT_PASSWORD:?is empty: add the secret with scripts/make-signing-cert.sh --github}"
: "${RUNNER_TEMP:?is not set}"

keychain="$RUNNER_TEMP/signing.keychain-db"
p12="$RUNNER_TEMP/signing.p12"
password="$(openssl rand -base64 24)"

security create-keychain -p "$password" "$keychain"
# Lock it after 6 hours, not after 5 minutes of no use.
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"

trap 'rm -f "$p12"' EXIT
(umask 077 && printf '%s' "$MACOS_SIGNING_CERT" | base64 --decode > "$p12")
# -x makes the key non-extractable: code that runs later in the job can ask
# codesign to sign with it, but can't copy it out of the keychain.
security import "$p12" -k "$keychain" -P "$MACOS_SIGNING_CERT_PASSWORD" -x -T /usr/bin/codesign >/dev/null
# Lets codesign use the key without a dialog, which nobody could answer here.
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null

search=("$keychain")
while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line#\"}"
    search+=("${line%\"}")
done < <(security list-keychains -d user)
security list-keychains -d user -s "${search[@]}"

if [[ -n "${GITHUB_ENV:-}" ]]; then
    echo "SIGNING_KEYCHAIN=$keychain" >> "$GITHUB_ENV"
fi
echo "Imported the signing certificate into $keychain."
