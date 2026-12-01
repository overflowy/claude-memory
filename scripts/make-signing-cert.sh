#!/bin/bash
# Creates "Claude Memory Signing", a self-signed code-signing certificate, in
# the login keychain, so builds keep their macOS permissions across rebuilds.
# Run it once per Mac. See "Signing" in README.md.
set -Eeuo pipefail

NAME="Claude Memory Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

usage() {
    cat <<USAGE
Usage: scripts/make-signing-cert.sh [--github]

Creates the self-signed certificate "$NAME" in the login keychain and
prints its SHA-1, which goes in SIGNING_CERT in signing.ts.

Options:
  --github    also store the certificate and its key as the GitHub secrets
              MACOS_SIGNING_CERT and MACOS_SIGNING_CERT_PASSWORD of this
              repository, for the release workflow (needs gh)
  -h, --help  show this help
USAGE
}

github=false
for arg in "$@"; do
    case "$arg" in
        --github) github=true ;;
        -h | --help) usage; exit 0 ;;
        *) echo "Unknown argument: $arg" >&2; usage >&2; exit 2 ;;
    esac
done

# find-identity lists the identities whose certificate and private key are
# both in the keychain, with the SHA-1 of the certificate.
existing="$(/usr/bin/security find-identity -p codesigning "$KEYCHAIN" |
    awk -v name="\"$NAME\"" 'index($0, name) { print $2 }' | sort -u)"
if [[ -n "$existing" ]]; then
    echo "\"$NAME\" already exists in the login keychain, SHA-1:"
    echo "$existing"
    if $github; then
        echo >&2
        echo "Its key can't be uploaded from here. In Keychain Access, export \"$NAME\" with its key as a .p12 file, then run:" >&2
        echo "  base64 -i <file>.p12 | gh secret set MACOS_SIGNING_CERT" >&2
        echo "  gh secret set MACOS_SIGNING_CERT_PASSWORD" >&2
        exit 1
    fi
    exit 0
fi

if $github && ! command -v gh >/dev/null 2>&1; then
    echo "gh was not found. Install it with \`brew install gh\`, or run without --github." >&2
    exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cat > "$WORK/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
CNF

# Ten years. codesign refuses an expired certificate; a new one means users
# grant the app its permissions once more.
if ! openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$WORK/cert.cnf" \
    -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>"$WORK/openssl.log"; then
    cat "$WORK/openssl.log" >&2
    exit 1
fi

# The keychain only reads PKCS#12 files with the older algorithms. OpenSSL 3
# and later need -legacy for that; LibreSSL, Apple's openssl, uses them anyway.
PASS="$(openssl rand -hex 16)"
P12_ARGS=(-export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$NAME"
    -out "$WORK/identity.p12" -passout "pass:$PASS")
openssl pkcs12 "${P12_ARGS[@]}" -legacy 2>/dev/null || openssl pkcs12 "${P12_ARGS[@]}"

# The secrets go first: if storing them fails, the keychain doesn't have the
# certificate yet, so running the script again makes a new one.
if $github; then
    base64 -i "$WORK/identity.p12" | gh secret set MACOS_SIGNING_CERT
    printf '%s' "$PASS" | gh secret set MACOS_SIGNING_CERT_PASSWORD
fi

# -T lets codesign use the key without asking.
/usr/bin/security import "$WORK/identity.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null

SHA1="$(openssl x509 -in "$WORK/cert.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"

echo "Created \"$NAME\" in the login keychain, SHA-1:"
echo "$SHA1"
echo "Set SIGNING_CERT in signing.ts to it if it differs, then rebuild."
