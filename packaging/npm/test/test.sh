#!/bin/sh
# Tests the packed npm packages in clean containers, as users meet them: npx, pnpm dlx, bunx and npm install -g,
# on Node 20, 22 and 24, and the messages for a missing optional package and for musl (Alpine).
#
#   packaging/npm/test/test.sh OUT_DIR [CASE ...]
#
# OUT_DIR is the --out of pack.mjs. A throwaway registry (Verdaccio, in a container on a private Docker
# network) serves the tarballs, and the public npm registry for everything else, so npx resolves exactly as it
# will after the real publish. Nothing leaves this machine. The checks are in check.mjs; they need the internet
# for example.com. Cases default to all that fit this machine's CPU; name some to run only those.
set -eu
test $# -ge 1 || { sed -n '5p' "$0" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "$1" && pwd)
shift
case $(uname -m) in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "no program for $(uname -m)" >&2; exit 1 ;; esac
main=$(ls "$out"/context-dot-dev-blood-browser-[0-9]*.tgz)
platform=$(ls "$out"/context-dot-dev-blood-browser-linux-$arch-*.tgz)
version=$(basename "$main" .tgz | sed 's/^context-dot-dev-blood-browser-//')
pkg=@context-dot-dev/blood-browser
id=bbnpm-$$
work=$(mktemp -d "${TMPDIR:-/tmp}/$id.XXXXXX")
cleanup() { docker rm -f "$id-registry" >/dev/null 2>&1 || :; docker network rm "$id" >/dev/null 2>&1 || :; rm -rf "$work"; }
trap cleanup EXIT INT TERM

cat >"$work/config.yaml" <<'EOF'
storage: /verdaccio/storage/data
auth:
  htpasswd:
    file: /verdaccio/storage/htpasswd
    max_users: 10
uplinks:
  npmjs:
    url: https://registry.npmjs.org/
max_body_size: 200mb
packages:
  '@context-dot-dev/blood-browser*':
    access: $all
    publish: $authenticated
  '**':
    access: $all
    proxy: npmjs
log: { type: stdout, format: pretty, level: warn }
EOF
docker network create "$id" >/dev/null
docker run -d --name "$id-registry" --network "$id" -p 127.0.0.1::4873 \
    -v "$work/config.yaml:/verdaccio/conf/config.yaml:ro" verdaccio/verdaccio:6 >/dev/null
port=$(docker port "$id-registry" 4873/tcp | head -1 | sed 's/.*://')
registry=http://127.0.0.1:$port/
for _ in $(seq 60); do curl -fsS "$registry-/ping" >/dev/null 2>&1 && break; sleep 1; done
token=$(curl -fsS -X PUT -H 'Content-Type: application/json' "${registry}-/user/org.couchdb.user:test" \
    -d '{"name":"test","password":"test-only-registry"}' | tr -d ' \n' | sed 's/.*"token":"\([^"]*\)".*/\1/')
printf '//127.0.0.1:%s/:_authToken=%s\n' "$port" "$token" >"$work/npmrc"
for tarball in "$out"/*.tgz; do
    npm publish --userconfig "$work/npmrc" --registry "$registry" "$tarball" >"$work/publish.log" 2>&1 ||
        { cat "$work/publish.log" >&2; echo "the test registry refused $tarball" >&2; exit 1; }
done
echo "Test registry has $pkg@$version and $(ls "$out"/*.tgz | wc -l | tr -d ' ') tarballs"

mkdir "$work/direct"
tar -xzf "$platform" -C "$work/direct"
cp "$here/check.mjs" "$here/launcher-systems.cjs" "$work/"
tar -xzf "$main" -C "$work" package/launcher.cjs package/package.json
inner=http://$id-registry:4873/
# A case: NAME IMAGE SCRIPT. As root it adds the CA store, as any machine that uses TLS has (Node brings its own,
# the program uses the system's); then the script runs as the image's ordinary user (uid 1000) with the registry
# set for npm, pnpm and bun.
case_() {
    name=$1 image=$2 script=$3
    if test -n "$only" && ! printf ' %s ' "$only" | grep -qF " $name "; then return; fi
    user=$(docker run --rm --entrypoint awk "$image" -F: '$3 == 1000 { print $1 }' /etc/passwd 2>/dev/null || :)
    test -n "$user" || { echo "$image has no user 1000" >&2; exit 1; }
    printf '\n== %s (%s)\n' "$name" "$image"
    if docker run --rm --network "$id" -e HOME=/tmp/home -e npm_config_registry="$inner" \
        -e NPM_CONFIG_REGISTRY="$inner" -e BUN_CONFIG_REGISTRY="$inner" -e npm_config_update_notifier=false \
        -e npm_config_fund=false -e npm_config_audit=false -e CI=1 \
        -v "$work:/t:ro" -w /tmp --entrypoint sh "$image" -c "
            grep -qs 'VERSION_ID=\"11\"' /etc/os-release && sed -i '/security/d' /etc/apt/sources.list  # gone from the mirrors
            if command -v apt-get >/dev/null; then apt-get update -qq && apt-get install -y -qq ca-certificates; fi >/dev/null 2>&1
            mkdir -p /tmp/home && chown $user /tmp/home && exec su -m -s /bin/sh $user -c \"\$0\"" "$script" >"$work/$name.log" 2>&1; then
        cat "$work/$name.log"; echo "PASS $name" | tee -a "$work/summary"
    else
        cat "$work/$name.log"; echo "FAIL $name" | tee -a "$work/summary"
    fi
}
only="$*"
direct=/t/direct/package/bin/blood-browser
npx="npx -y $pkg@$version"
for node in 20 22 24; do
    case_ "npx-node$node" "node:$node-bookworm-slim" "node /t/check.mjs '$npx' $direct"
done
case_ npx-node22-bullseye node:22-bullseye-slim "node /t/check.mjs '$npx' $direct"
case_ pnpm-node22 node:22-bookworm-slim \
    "npm install -g --prefix /tmp/home/g pnpm@10 >/dev/null && PATH=/tmp/home/g/bin:\$PATH node /t/check.mjs 'pnpm dlx $pkg@$version' $direct"
case_ bunx oven/bun:1-debian "bun /t/check.mjs 'bunx $pkg@$version' $direct"
case_ npm-global-node24 node:24-bookworm-slim \
    "npm install -g --prefix /tmp/home/g $pkg@$version >/dev/null && PATH=/tmp/home/g/bin:\$PATH node /t/check.mjs blood-browser $direct"
# One line on stderr, status 1, nothing on stdout.
expect_message='out=$(cat /tmp/o) err=$(cat /tmp/e); echo "status $rc, stderr: $err"; test "$rc" = 1 && test -z "$out" && test "$(printf "%s\n" "$err" | wc -l)" = 1 && printf "%s" "$err" | grep -q'
case_ omit-optional node:22-bookworm-slim \
    "mkdir /tmp/p && cd /tmp/p && npm init -y >/dev/null && npm install --omit=optional $pkg@$version >/dev/null 2>&1; rc=0; npx blood-browser version >/tmp/o 2>/tmp/e || rc=\$?; $expect_message 'blood-browser: the package @context-dot-dev/blood-browser-linux-$arch is missing'"
case_ alpine-musl node:22-alpine \
    "rc=0; $npx version >/tmp/o 2>/tmp/e || rc=\$?; $expect_message 'blood-browser: the Linux program needs glibc, and this system uses musl'"
case_ other-systems node:22-bookworm-slim "node /t/launcher-systems.cjs /t/package/launcher.cjs"
echo
cat "$work/summary"
! grep -q '^FAIL' "$work/summary"
