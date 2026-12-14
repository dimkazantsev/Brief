#!/usr/bin/env bash
# Linux amd64 only. No external database, credentials, SMTP delivery or public ports.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" == "Linux x86_64" ]] || { echo "Requires Linux amd64"; exit 1; }
scratch=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker stop -t 10 "$container" >/dev/null || true; fi
  if [[ -d "$scratch" && "$scratch" == */tmp.?????????? ]]; then rm -rf -- "$scratch"; fi
}
trap cleanup EXIT
download() {
  local name=$1 url=$2 sha=$3
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 120 "$url" -o "$scratch/$name"
  printf '%s  %s\n' "$sha" "$scratch/$name" | sha256sum --check --status
  tar -xJf "$scratch/$name" -C "$scratch"
}
download auth.tar.xz \
  https://github.com/supabase/auth/releases/download/v2.199.0/auth-v2.199.0-amd64.tar.xz \
  056ed85d91c2077746fbf639e19ffdd557460c561139dada217f9560606d6852
download rest.tar.xz \
  https://github.com/PostgREST/postgrest/releases/download/v16.8/postgrest-v16.8-linux-static-x86-64.tar.xz \
  b71a3d14938c9539d04080d14ecfb21bf2ee010feb8f20261abd38eabcaf2fac
echo "Verified Supabase Auth v2.199.0 and PostgREST v16.8"
# Trust a one-use certificate only in this test's throwaway browser HOME and Node process.
nss="$scratch/browser/.local/share/pki/nssdb"
mkdir -p "$nss"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=BRIEF temporary local test' \
  -addext 'basicConstraints=critical,CA:TRUE' -keyout "$scratch/issuer.pem" -out "$scratch/ca.pem" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=127.0.0.1' \
  -keyout "$scratch/key.pem" -out "$scratch/request.csr" 2>/dev/null
printf '%s\n' 'subjectAltName=IP:127.0.0.1' 'basicConstraints=CA:FALSE' 'extendedKeyUsage=serverAuth' > "$scratch/leaf.conf"
openssl x509 -req -in "$scratch/request.csr" -CA "$scratch/ca.pem" -CAkey "$scratch/issuer.pem" \
  -CAcreateserial -days 1 -extfile "$scratch/leaf.conf" -out "$scratch/cert.pem"
rm -- "$scratch/issuer.pem"
certutil -d "sql:$nss" -N --empty-password
certutil -d "sql:$nss" -A -n brief-test -t 'C,,' -i "$scratch/ca.pem"
mkdir -p "$scratch/browser/.pki"
ln -s "$nss" "$scratch/browser/.pki/nssdb"

export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 32)
container=$(docker run --rm -d --publish 127.0.0.1::5432 -e POSTGRES_PASSWORD \
  -e POSTGRES_USER=brief_ci -e POSTGRES_DB=brief_identity_qa postgres:17)
port=$(docker port "$container" 5432/tcp)
[[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ ]]
for i in {1..60}; do
  if pg_isready -h 127.0.0.1 -p "${port##*:}" -U brief_ci -d brief_identity_qa -q; then break; fi
  sleep 1
done
NODE_EXTRA_CA_CERTS="$scratch/ca.pem" node tests/identity-flow.mjs "$scratch" "${port##*:}"
