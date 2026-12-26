#!/usr/bin/env bash
# Every unit test of the hcodex harness, in one command. No network, no provider, no built
# hcodex binary: these test the code, the harness test suite (scripts/harness-test.sh) tests
# the binary from the outside.
#
# Usage: scripts/harness-unit.sh [layer ...]
#   (no layer)   all of them, in the order below
#   py           Python: bench scoring, the suite's own library, installers against a fake
#                release, the scripts of the skills, the git part of sync-upstream.sh against
#                throwaway repositories (under a minute)
#   app          hcodex-app: vitest over the libraries (node) and the components (jsdom), then
#                the type check (under a minute)
#   desktop      hcodex-app's Tauri backend: `cargo test` in hcodex-app/src-tauri. Not part of
#                the default run: it compiles Tauri, which on Linux needs the WebKitGTK
#                development packages.
#   rust         the harness patches in codex-rs (minutes; the first run compiles the crates)
#
# Environment:
#   BUILD_JOBS=N       cargo jobs (default 4; the workspace needs ~3 GB per job)
#   CARGO_TEST_NICE=N  run cargo under `nice -n N`
#
# Exit code is non-zero when any layer fails; the other layers still run, and a summary line
# per layer is printed at the end.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
GROUPS_FILE="$HERE/harness-unit-groups.txt"

layers=("$@")
[[ ${#layers[@]} -eq 0 ]] && layers=(py app rust)

declare -a summary=()
failed=0

note() { printf '\n==> %s\n' "$*"; }

finish() { # finish <layer> <exit code> <seconds>
  if [[ $2 -eq 0 ]]; then
    summary+=("ok    $1  (${3}s)")
  else
    summary+=("FAIL  $1  (${3}s)")
    failed=1
  fi
}

python_cmd() {
  # `python3` on Windows can be the Microsoft Store stub that only prints an install hint.
  if command -v python3 >/dev/null 2>&1 && python3 -c "" >/dev/null 2>&1; then
    echo python3
  else
    echo python
  fi
}

run_py() {
  note "py: bench scoring (BN), the test library (HL), installers (IN), skill scripts (SS), upstream sync (SY)"
  local py; py="$(python_cmd)"
  # These areas need no hcodex binary, but the runner prints which one it found.
  "$py" "$HERE/harness-tests/run.py" -k BN- -k HL- -k IN- -k SS- -k SY- --jobs 5
}

run_app() {
  note "app: vitest + type check (hcodex-app)"
  command -v pnpm >/dev/null 2>&1 || { echo "pnpm is not installed (https://pnpm.io/installation)"; return 1; }
  (
    cd "$ROOT/hcodex-app" || exit 1
    [[ -d node_modules/vitest ]] || pnpm install --frozen-lockfile || exit 1
    pnpm test || exit 1
    # Both type checks need src/protocol, generated from an installed hcodex: the tests import
    # the app's sources. Without it, SC07 of the harness suite does them against a built binary.
    if [[ -d src/protocol ]]; then
      pnpm exec tsc --noEmit && pnpm exec tsc --noEmit -p tests
    else
      echo "skipped the type checks: src/protocol is not generated (pnpm gen:protocol needs hcodex)"
    fi
  )
}

run_desktop() {
  note "desktop: the Tauri backend of hcodex-app"
  command -v cargo >/dev/null 2>&1 || { echo "cargo is not installed (https://rustup.rs)"; return 1; }
  # `tauri::generate_context!` embeds the built frontend, so the folder has to exist.
  [[ -d "$ROOT/hcodex-app/dist" ]] || mkdir -p "$ROOT/hcodex-app/dist"
  (cd "$ROOT/hcodex-app/src-tauri" && cargo test -q -j "${BUILD_JOBS:-4}")
}

run_rust() {
  note "rust: harness patches in codex-rs"
  command -v cargo >/dev/null 2>&1 || { echo "cargo is not installed (https://rustup.rs)"; return 1; }
  export RUST_MIN_STACK="${RUST_MIN_STACK:-16777216}"   # core/tui tests overflow the default stack
  local status=0 line
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "${line// }" || "$line" == \#* ]] && continue
    echo "--- cargo test $line"
    # shellcheck disable=SC2086  # the line is a list of cargo arguments on purpose
    if [[ -n "${CARGO_TEST_NICE:-}" ]]; then
      (cd "$ROOT/codex-rs" && nice -n "$CARGO_TEST_NICE" cargo test -q -j "${BUILD_JOBS:-4}" $line) || status=1
    else
      (cd "$ROOT/codex-rs" && cargo test -q -j "${BUILD_JOBS:-4}" $line) || status=1
    fi
  done < "$GROUPS_FILE"
  return $status
}

for layer in "${layers[@]}"; do
  started=$SECONDS
  case "$layer" in
    py) run_py ;;
    app) run_app ;;
    rust) run_rust ;;
    desktop) run_desktop ;;
    *) echo "unknown layer '$layer' (py, app, rust, desktop)"; exit 2 ;;
  esac
  finish "$layer" $? $((SECONDS - started))
done

printf '\nharness unit tests:\n'
printf '  %s\n' "${summary[@]}"
exit $failed
