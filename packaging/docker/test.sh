#!/bin/sh
# Tests an image of packaging/docker/Dockerfile:  packaging/docker/test.sh IMAGE [PLATFORM]
# One-shot commands without --init, stdin for MCP, non-root, fonts, the token rule, CDP with and without the token,
# the HTTP API, the health check and a stop on SIGTERM. Needs the internet (example.com), curl and Node 22+.
set -eu
test $# -ge 1 || { sed -n '2p' "$0" >&2; exit 2; }
image=$1
platform=${2:+--platform=$2}
here=$(cd "$(dirname "$0")/.." && pwd)
name=bbimg-$$
failed=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; failed=$((failed + 1)); }
check() {
    what=$1; shift
    if out=$("$@" 2>&1); then
        ok "$what"
    else
        status=$?
        bad "$what"
        echo "     check exited $status"
        printf '%s\n' "$out" | tail -5 | sed 's/^/     /'
    fi
}
tmp=$(mktemp -d)
cleanup() {
    docker rm -f "$name" "$name-api" "$name-open" >/dev/null 2>&1 || :
    rm -rf "$tmp"
}
trap cleanup EXIT
run() { docker run --rm $platform "$image" "$@"; }

# Let the servers start and Docker probe health during the one-shot checks.
docker run -d --name "$name" $platform -p 127.0.0.1::9222 -e BLOOD_BROWSER_TOKEN=secret-for-test "$image" >/dev/null
docker run -d --name "$name-open" $platform -p 127.0.0.1::9222 "$image" >/dev/null

# check runs commands in an if condition, so set -e cannot enforce their
# intermediate statuses. Finish each producer before checking its output.
matches() {
    pattern=$1; shift
    "$@" >"$tmp/output" || return $?
    grep -q "$pattern" "$tmp/output"
}
equals() {
    want=$1; shift
    got=$("$@") || return $?
    test "$got" = "$want"
}
png() {
    run screenshot --html '<h1>Hi</h1>' -o - >"$tmp/shot" || return $?
    signature=$(od -An -tx1 -N8 "$tmp/shot") || return 1
    # Normalize od's whitespace between the eight hex bytes.
    set -- $signature
    test "$*" = '89 50 4e 47 0d 0a 1a 0a'
}
bad_host() {
    run html nonexistent.invalid && return 1
    test "$?" -eq 4
}
doctor() {
    status=0
    run doctor >"$tmp/doctor" || status=$?
    cat "$tmp/doctor" >&2 || return 1
    test "$status" -eq 0 || return "$status"
    grep -q 'system font files: [1-9]' "$tmp/doctor" || return 1
    matches 'trusted roots: [1-9]' run doctor
}
check 'version' matches '^blood-browser [0-9.]*$' run version
version_flag() {
    expected=$(run version) || return 1
    actual=$(run "$1" 2>&1) || return 1
    test "$actual" = "$expected"
}
check '--version matches version without server output' version_flag --version
check '-V matches version without server output' version_flag -V
check 'docker run --rm IMAGE html example.com' matches '<title>Example Domain</title>' run html example.com
check 'screenshot to stdout is a PNG' png
check 'exit status comes through (bad host: 4)' bad_host
check 'runs as nobody, not root' equals 65534 docker run --rm $platform --entrypoint id "$image" -u
check 'fonts and CA roots (doctor)' doctor
check 'mcp over stdin and stdout' node "$here/glibc/mcp-check.mjs" docker run --rm -i $platform "$image" mcp
check 'read-only root, no capabilities (as compose.yaml)' matches 'Example Domain' docker run --rm $platform --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true "$image" html example.com

# curl -f alone accepts redirects and empty 204 responses. Never log the
# authorization header or echo an untrusted response on validation failure.
response() {
    endpoint=$1; shift
    code=$(curl -fsS -o "$tmp/body" -w '%{http_code}' "$@" "http://127.0.0.1:$port/$endpoint") || return $?
    test "$code" = 200 || { echo "$endpoint returned HTTP $code"; return 1; }
    case "$endpoint" in
        v1/html) grep -q '<title>Example Domain</title>' "$tmp/body" ;;
        *) node -e '
            const [file, endpoint, port] = process.argv.slice(1);
            try {
                const data = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
                if (endpoint === "ready") {
                    if (data.ready === true) process.exit(0);
                } else {
                    if (typeof data.webSocketDebuggerUrl !== "string") process.exit(1);
                    const url = new URL(data.webSocketDebuggerUrl);
                    if (url.origin === "ws://127.0.0.1:" + port &&
                        /^\/devtools\/browser\/[^/]+$/.test(url.pathname)) process.exit(0);
                }
            } catch {}
            console.error("Invalid " + endpoint + " response");
            process.exit(1);
        ' "$tmp/body" "$endpoint" "$port" ;;
    esac
}

# Without a token the container makes one up and writes it to a file, not the log; nothing answers without it.
address=$(docker port "$name-open" 9222/tcp)
port=${address##*:}
for _ in $(seq 50); do
    logs=$(docker logs "$name-open" 2>&1)
    token_file=$(printf '%s\n' "$logs" | sed -n 's/^Generated token file: //p')
    token=
    if test -n "$token_file"; then token=$(docker exec "$name-open" cat -- "$token_file"); fi
    if test -n "$token" && response json/version -H "Authorization: Bearer $token" >/dev/null 2>&1; then
        break
    fi
    sleep 0.2
done
check 'no token given: one is made up and written to a file' test -n "$token"
token_not_logged() {
    logs=$(docker logs "$name-open" 2>&1) || return 1
    case "$logs" in *"$token"*) return 1;; esac
}
check 'the made-up token is not in the log' token_not_logged
check 'private token directory' equals 700 docker exec "$name-open" stat -c %a "${token_file%/*}"
check 'the token file is readable only by its owner' equals 600 docker exec "$name-open" stat -c %a "$token_file"
check 'CDP refuses a request without the token' equals 401 curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/json/version"
check 'CDP answers with the made-up token' response json/version -H "Authorization: Bearer $token"

# Exercise the entrypoint without starting another listener.
check 'a fresh path despite a pre-existing file or symlink' docker exec -i "$name-open" sh -e <<'SH'
    TMPDIR=$(mktemp -d)
    export TMPDIR
    old=$TMPDIR/blood-browser-token
    echo keep > "$old"
    chmod 644 "$old"
    docker-entrypoint.sh api --help >/dev/null 2>&1
    mv "$old" "$TMPDIR/original"
    ln -s original "$old"
    docker-entrypoint.sh api --help >/dev/null 2>&1
    contents=$(cat "$TMPDIR/original")
    test "$contents" = keep
    test -L "$old"
    set -- "$TMPDIR"/blood-browser.*/token
    test "$#" = 2
SH
read_only_token() {
    status=0
    output=$(docker run --rm $platform --read-only "$image" api --help 2>&1) || status=$?
    test "$status" -eq 1 || return 1
    case "$output" in *BLOOD_BROWSER_TOKEN_FILE*) ;; *) return 1;; esac
    printf '%s\n' "$output" >"$tmp/help" || return 1
    grep -Eq '[0-9a-f]{32}' "$tmp/help" && return 1
    test "$?" -eq 1
}
check 'unwritable /tmp: fail without logging a token' read_only_token

# CDP with a token of our own: a DevTools client loads a page. The health check turns healthy.
address=$(docker port "$name" 9222/tcp)
port=${address##*:}
for _ in $(seq 50); do response json/version -H 'Authorization: Bearer secret-for-test' >/dev/null 2>&1 && break; sleep 0.2; done
check 'CDP: webSocketDebuggerUrl with the token' response json/version -H 'Authorization: Bearer secret-for-test'
check 'CDP: a DevTools client loads example.com' env BLOOD_BROWSER_TOKEN=secret-for-test node "$here/glibc/cdp-check.mjs" "$port" https://example.com/ 'Example Domain'
health=
for _ in $(seq 40); do health=$(docker inspect -f '{{.State.Health.Status}}' "$name"); test "$health" = healthy && break; sleep 1; done
check "health check: $health" test "$health" = healthy
running=$(docker inspect -f '{{.State.Running}}' "$name")
timestamp() {
    now=$(date +%s) || return 1
    case "$now" in ''|*[!0-9]*) return 1;; esac
    echo "$now"
}
start=$(timestamp)
docker stop -t 20 "$name" >/dev/null
exit_code=$(docker inspect -f '{{.State.ExitCode}}' "$name")
finish=$(timestamp)
elapsed=$((finish - start))
# The server handles SIGTERM and exits cleanly. A fast crash is not a clean stop.
clean_stop() {
    test "$running" = true && test "$elapsed" -ge 0 &&
        test "$elapsed" -lt 15 && test "$exit_code" = 0
}
check "stops on SIGTERM in $elapsed s, exit $exit_code" clean_stop

# The HTTP API.
docker run -d --name "$name-api" $platform -p 127.0.0.1::9222 -e BLOOD_BROWSER_TOKEN=secret-for-test "$image" api >/dev/null
address=$(docker port "$name-api" 9222/tcp)
port=${address##*:}
ready=false
for _ in $(seq 50); do
    if response ready -H 'Authorization: Bearer secret-for-test' >/dev/null 2>&1; then
        ready=true
        break
    fi
    sleep 0.2
done
if test "$ready" != true; then bad 'api: /ready did not return HTTP 200 in 50 probes'; fi
check 'api: /v1/html with the token' response v1/html -H 'Authorization: Bearer secret-for-test' -H 'Content-Type: application/json' -d '{"url":"https://example.com"}'
check 'api: 401 without it' equals 401 curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/v1/html" -H 'Content-Type: application/json' -d '{}'

size=$(docker image inspect -f '{{.Size}}' "$image")
printf '%s\n' "$size" | awk '{printf "image size (docker image inspect): %.0f MB\n", $1 / 1e6}'
test "$failed" = 0 && echo 'all passed' || { echo "$failed failed"; exit 1; }
