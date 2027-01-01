#!/usr/bin/env bash
# release-local.sh: an hcodex release built and tested on your own machines.
#
# For when GitHub has no runner for a platform (0.1.8: no macOS arm64 runner for three days).
# Each machine builds, or takes from a CI run, the archive of its own platform, runs the
# harness suite on that very archive and puts it into a DRAFT release. `publish` turns the
# draft into the release once both platforms are there and both were tested. Steps and file
# names are those of .github/workflows/hcodex-release.yml.
#
#   on the Mac:    scripts/release-local.sh build 0.1.8 --ref <commit>   # build, pack, test
#                                           (--no-verify: pack only, `verify` later)
#                  scripts/release-local.sh upload 0.1.8
#   on Windows:    scripts/release-local.sh fetch-ci 0.1.8 <run id>      # the archive a CI run built
#                  scripts/release-local.sh verify 0.1.8                 # (or `build`, as on the Mac)
#                  scripts/release-local.sh upload 0.1.8
#   on either:     scripts/release-local.sh status 0.1.8
#                  scripts/release-local.sh publish 0.1.8 [--dry-run]
#
# Needs git, gh (signed in), python 3 and, for `build`, rustup. Works in bash 3.2 (macOS) and
# Git Bash. Nothing in the checkout it is started from changes: the build happens in a git
# worktree of the commit, under $HCODEX_RELEASE_DIR (default ~/hcodex-release).
#
#   HCODEX_RELEASE_DIR    where archives, logs, the worktree and the cargo target live
#   HCODEX_RELEASE_REPO   owner/name on GitHub (default: taken from the `origin` remote)
#   HCODEX_RELEASE_JOBS   test files the suite runs at once (default 4)

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() { echo "release-local: $*" >&2; exit 1; }
say() { echo "== $*"; }
# Whether what a binary printed for `--version` names $VERSION as a word of its own:
# `hcodex-cli 0.1.10` is not version 0.1.1.
says_version() { local said=" ${1//$'\r'/} "; [[ "$said" == *" $VERSION "* ]]; }

usage() {
  sed -n '2,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-2}"
}

# ---- what this machine builds ------------------------------------------------------------
# The lists are those of the build matrix in hcodex-release.yml (test RL04 compares them).
platform() {
  local system="${HCODEX_RELEASE_PLATFORM:-$(uname -s)/$(uname -m)}"   # the override is for tests
  case "$system" in
    Darwin/arm64)
      TARGET=aarch64-apple-darwin
      BINARIES="hcodex codex-code-mode-host"
      ARCHIVE=tar.gz; EXE="" ;;
    MINGW*/x86_64|MSYS*/x86_64)
      TARGET=x86_64-pc-windows-msvc
      BINARIES="hcodex codex-code-mode-host codex-windows-sandbox-setup codex-windows-sandbox-service codex-command-runner"
      ARCHIVE=zip; EXE=".exe" ;;
    *) die "releases are built on macOS (Apple Silicon) and Windows x64 (Git Bash); this is $system" ;;
  esac
  ASSET="hcodex-$TARGET.$ARCHIVE"
}
ALL_ASSETS="hcodex-aarch64-apple-darwin.tar.gz hcodex-x86_64-pc-windows-msvc.zip"

# ---- small tools -------------------------------------------------------------------------
python_bin() {
  local candidate
  for candidate in python3 python; do
    # On Windows `python3` can be the Store stub, which exists and does not run.
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 9))' >/dev/null 2>&1; then
      PY="$candidate"; return
    fi
  done
  die "python 3.9 or newer is needed"
}

# A path a Windows program accepts (Git Bash hands /c/... to them only as an argument).
native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi; }

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1 | tr -d '\\'
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

need() { local tool; for tool in "$@"; do command -v "$tool" >/dev/null 2>&1 || die "$tool is not installed"; done; }

github_repo() {
  if [[ -n "${HCODEX_RELEASE_REPO:-}" ]]; then GH_REPO_NAME="$HCODEX_RELEASE_REPO"; return; fi
  local url
  url="$(git -C "$REPO" remote get-url origin 2>/dev/null)" || die "no \`origin\` remote; set HCODEX_RELEASE_REPO=owner/name"
  GH_REPO_NAME="$(printf '%s\n' "$url" | sed -E 's#^(git@github\.com:|ssh://git@github\.com/|https://github\.com/)##; s#\.git$##; s#/$##')"
  [[ "$GH_REPO_NAME" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "cannot read owner/name from origin ($url); set HCODEX_RELEASE_REPO"
}

set_version() {
  VERSION="${1#hcodex-v}"; VERSION="${VERSION#v}"
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "version '$1' must look like x.y.z"
  [[ "$VERSION" != "0.0.0" ]] || die "0.0.0 means 'source build' and disables update checks"
  TAG="hcodex-v$VERSION"
  BASE="${HCODEX_RELEASE_DIR:-$HOME/hcodex-release}"
  # Git Bash: tar reads `C:/...` as a host name, so the folder is kept in the /c/... form.
  if command -v cygpath >/dev/null 2>&1; then BASE="$(cygpath -u "$BASE")"; fi
  OUT="$BASE/$VERSION"
  SRC="$OUT/src"
}

resolve_commit() {
  local ref="$1" commit
  if ! commit="$(git -C "$REPO" rev-parse --verify -q "$ref^{commit}")"; then
    git -C "$REPO" fetch -q origin || die "cannot fetch from origin to find $ref"
    commit="$(git -C "$REPO" rev-parse --verify -q "$ref^{commit}")" || die "no commit named $ref here or on origin"
  fi
  COMMIT="$commit"
}

saved_commit() {
  [[ -f "$OUT/commit" ]] || die "nothing built or fetched for $VERSION in $OUT yet"
  COMMIT="$(tr -d '[:space:]' < "$OUT/commit")"
}

# A clean checkout of the commit, apart from the checkout this script runs from.
src_tree() {
  if [[ -d "$SRC" ]] && [[ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null)" == "$COMMIT" ]]; then
    git -C "$SRC" checkout -q -- . && return
  fi
  if [[ -e "$SRC" ]]; then
    git -C "$REPO" worktree remove --force "$SRC" >/dev/null 2>&1 || die "cannot replace the old worktree $SRC; remove it with: git worktree remove --force \"$SRC\""
  fi
  git -C "$REPO" worktree prune
  git -C "$REPO" worktree add -q --detach "$SRC" "$COMMIT"
}

# The V8 the release links: the archive CI uses, checked against the manifest in the tree.
# (.github/actions/setup-rusty-v8 does the same on a runner.)
v8_prebuilt() {
  local version profile=ptrcomp_sandbox_release dir archive binding sums trusted want got
  # The version Cargo.lock resolved; read here because the repo's own helper
  # (.github/scripts/rusty_v8_bazel.py) needs Python 3.11 and a Mac may only have 3.9.
  version="$(awk '/^name = "v8"$/ { getline; gsub(/version = |"|\r/, ""); print; exit }' "$SRC/codex-rs/Cargo.lock")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "cannot read the v8 version from Cargo.lock"
  dir="$BASE/rusty_v8/$version"
  if [[ "$TARGET" == *-pc-windows-msvc ]]; then archive="rusty_v8_${profile}_${TARGET}.lib.gz"
  else archive="librusty_v8_${profile}_${TARGET}.a.gz"; fi
  binding="src_binding_${profile}_${TARGET}.rs"
  sums="rusty_v8_${profile}_${TARGET}.sha256"
  trusted="$SRC/third_party/v8/rusty_v8_${version//./_}_release_manifests.sha256"
  [[ -f "$trusted" ]] || die "no V8 manifest for $version in the tree ($trusted)"
  mkdir -p "$dir"
  local name url="https://github.com/openai/codex/releases/download/rusty-v8-v${version}"
  for name in "$sums" "$archive" "$binding"; do
    [[ -s "$dir/$name" ]] || curl -fsSL --retry 3 -o "$dir/$name" "$url/$name" || die "cannot download $name"
  done
  # `|| true`: without a line for this platform the message below is what ends the run, not `set -e`.
  want="$(grep -F "  $sums" "$trusted" | cut -d' ' -f1 || true)"
  got="$(sha256_of "$dir/$sums")"
  [[ -n "$want" && "$want" == "$got" ]] || die "the V8 checksum list $sums is not the one the tree trusts (remove $dir and run again)"
  while read -r want name; do
    [[ -n "$name" ]] || continue
    name="${name#\*}"
    [[ "$(sha256_of "$dir/$name")" == "$want" ]] || die "V8 file $name does not match its checksum (remove $dir and run again)"
  done < <(tr -d '\r' < "$dir/$sums")
  RUSTY_V8_ARCHIVE="$(native "$dir/$archive")"
  RUSTY_V8_SRC_BINDING_PATH="$(native "$dir/$binding")"
  export RUSTY_V8_ARCHIVE RUSTY_V8_SRC_BINDING_PATH
}

# ---- build -------------------------------------------------------------------------------
pack() {
  local from="$1" stage="$OUT/stage-$TARGET" binary got hash
  rm -rf "$stage"; mkdir -p "$stage"
  for binary in $BINARIES; do
    [[ -f "$from/$binary$EXE" ]] || die "no $binary$EXE in $from"
    cp "$from/$binary$EXE" "$stage/$binary$EXE"
  done
  got="$("$stage/hcodex$EXE" --version)" || die "the built hcodex does not start"
  says_version "$got" || die "the built binary says '$got', not $VERSION"
  rm -f "$OUT/$ASSET" "$OUT/$ASSET.sha256" "$OUT/verified-$TARGET.txt"
  if [[ "$ARCHIVE" == zip ]]; then
    "$PY" - "$(native "$stage")" "$(native "$OUT/$ASSET")" <<'PY'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name in sorted(os.listdir(stage)):
        z.write(os.path.join(stage, name), name)
PY
  else
    # Debug info is not shipped (the sidecar symbols are not either).
    local members=""
    for binary in $BINARIES; do
      strip -x "$stage/$binary" 2>/dev/null || true
      members="$members ./$binary"
    done
    # By name: a strip that fails can leave its temporary file in the folder.
    # shellcheck disable=SC2086
    tar -C "$stage" -czf "$OUT/$ASSET" $members
  fi
  hash="$(sha256_of "$OUT/$ASSET")"
  printf '%s  %s\n' "$hash" "$ASSET" > "$OUT/$ASSET.sha256"
  rm -rf "$stage"
  say "packed $OUT/$ASSET ($got)"
  cat "$OUT/$ASSET.sha256"
}

cmd_build() {
  local ref=HEAD from="" verify=true
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --ref) [[ $# -ge 2 ]] || die "--ref needs a commit"; ref="$2"; shift 2 ;;
      --from-dir) [[ $# -ge 2 ]] || die "--from-dir needs a folder"; from="$2"; shift 2 ;;
      --no-verify) verify=false; shift ;;
      *) die "build: unknown argument $1" ;;
    esac
  done
  need git; python_bin; platform
  resolve_commit "$ref"
  mkdir -p "$OUT"
  if [[ -n "$from" ]]; then
    # Binaries that are already built from that commit with that version (e.g. after a
    # build that was interrupted while packing).
    [[ -d "$from" ]] || die "no folder $from"
  else
    need cargo rustup curl
    say "building hcodex $VERSION for $TARGET from ${COMMIT:0:10}"
    src_tree
    # The workspace version is 0.0.0 (= "source build", no update checks). Only this worktree
    # is stamped, and the stamp is taken back before the suite reads the tree.
    "$PY" - "$VERSION" "$(native "$SRC/codex-rs/Cargo.toml")" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[2])
s, n = re.subn(r'^version = "0\.0\.0"', f'version = "{sys.argv[1]}"', p.read_text(encoding="utf-8"), count=1, flags=re.M)
assert n == 1, "workspace version 0.0.0 not found in Cargo.toml"
p.write_bytes(s.encode("utf-8"))
PY
    v8_prebuilt
    local args="" binary
    for binary in $BINARIES; do args="$args --bin $binary"; done
    (
      cd "$SRC/codex-rs"
      export STABLE_GIT_COMMIT="$COMMIT" CARGO_INCREMENTAL=0
      export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$(native "$BASE/target")}"
      [[ "$TARGET" == x86_64-pc-windows-msvc ]] && export LIBSQLITE3_FLAGS=SQLITE_DISABLE_INTRINSIC
      rustup target add "$TARGET" >/dev/null
      # shellcheck disable=SC2086
      cargo build --release --target "$TARGET" $args
    )
    git -C "$SRC" checkout -q -- .
    from="${CARGO_TARGET_DIR:-$BASE/target}/$TARGET/release"
  fi
  pack "$from"
  printf '%s\n' "$COMMIT" > "$OUT/commit"
  # `upload` takes the archive only after `verify` passed; --no-verify leaves that for later.
  if [[ "$verify" == true ]]; then cmd_verify; else say "not tested yet: run verify $VERSION"; fi
}

# ---- the archive a CI run built ------------------------------------------------------------
cmd_fetch_ci() {
  [[ $# -eq 1 && "$1" =~ ^[0-9]+$ ]] || die "fetch-ci needs the id of a hcodex-release run"
  local run="$1" dir
  need git gh; python_bin; platform; github_repo
  mkdir -p "$OUT"
  dir="$OUT/ci-$run"
  rm -rf "$dir"
  say "taking hcodex-$TARGET from run $run of $GH_REPO_NAME"
  gh run download "$run" --repo "$GH_REPO_NAME" -n "hcodex-$TARGET" -D "$(native "$dir")"
  [[ -f "$dir/$ASSET" && -f "$dir/$ASSET.sha256" ]] || die "run $run has no $ASSET"
  [[ "$(cut -d' ' -f1 < "$dir/$ASSET.sha256")" == "$(sha256_of "$dir/$ASSET")" ]] || die "$ASSET from run $run does not match its .sha256"
  rm -f "$OUT/verified-$TARGET.txt"
  mv -f "$dir/$ASSET" "$dir/$ASSET.sha256" "$OUT/"
  rm -rf "$dir"
  gh run view "$run" --repo "$GH_REPO_NAME" --json headSha --jq .headSha > "$OUT/commit"
  saved_commit
  say "$OUT/$ASSET is the build of ${COMMIT:0:10}; next: verify $VERSION"
}

# ---- the suite on the archive ---------------------------------------------------------------
cmd_verify() {
  need git; python_bin; platform
  [[ -f "$OUT/$ASSET" && -f "$OUT/$ASSET.sha256" ]] || die "no $ASSET in $OUT; run build or fetch-ci first"
  saved_commit
  local hash bin log got summary code
  hash="$(sha256_of "$OUT/$ASSET")"
  [[ "$(cut -d' ' -f1 < "$OUT/$ASSET.sha256")" == "$hash" ]] || die "$ASSET does not match its .sha256"
  rm -f "$OUT/verified-$TARGET.txt"
  resolve_commit "$COMMIT"
  src_tree
  bin="$OUT/verify-bin-$TARGET"
  rm -rf "$bin"; mkdir -p "$bin"
  if [[ "$ARCHIVE" == zip ]]; then
    "$PY" -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$(native "$OUT/$ASSET")" "$(native "$bin")"
  else
    tar -xzf "$OUT/$ASSET" -C "$bin"
  fi
  HCODEX_BIN="$(native "$bin/hcodex$EXE")"; export HCODEX_BIN
  got="$("$bin/hcodex$EXE" --version)" || die "the hcodex in $ASSET does not start"
  says_version "$got" || die "the hcodex in $ASSET says '$got', not $VERSION"
  log="$OUT/harness-tests-$TARGET.log"
  say "harness suite on $ASSET ($got), commit ${COMMIT:0:10}: about ten minutes, log in $log"
  set +e
  (cd "$SRC" && "$PY" scripts/harness-tests/run.py --jobs "${HCODEX_RELEASE_JOBS:-4}") > "$log" 2>&1
  code=$?
  set -e
  grep -a -Ev '^ok ' "$log" | tail -40 || true
  summary="$(grep -a '^harness tests:' "$log" | tail -1 || true)"
  [[ $code -eq 0 && -n "$summary" ]] || die "the suite did not pass on $ASSET (log: $log)"
  # No path, user or host name in here: the file goes into the draft release.
  {
    echo "asset: $ASSET"
    echo "sha256: $hash"
    echo "commit: $COMMIT"
    echo "version: $got"
    echo "suite: $summary"
    echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$OUT/verified-$TARGET.txt"
  rm -rf "$bin"
  say "verified: $summary"
}

# ---- the draft release -----------------------------------------------------------------------
release_field() { gh release view "$TAG" --repo "$GH_REPO_NAME" --json "$1" --jq ".$1" 2>/dev/null; }

field_of() { sed -n "s/^$2: //p" "$1" | head -1; }

cmd_upload() {
  need git gh; python_bin; platform; github_repo
  saved_commit
  local marker="$OUT/verified-$TARGET.txt" draft target
  [[ -f "$OUT/$ASSET" && -f "$marker" ]] || die "$ASSET has not passed the suite here; run verify $VERSION"
  [[ "$(field_of "$marker" sha256)" == "$(sha256_of "$OUT/$ASSET")" ]] || die "$ASSET changed since it was verified; run verify $VERSION"
  [[ "$(field_of "$marker" commit)" == "$COMMIT" ]] || die "the verified archive is of another commit; run verify $VERSION"
  if draft="$(release_field isDraft)"; then
    [[ "$draft" == true ]] || die "$TAG is already published; a published release is not changed from here"
    target="$(release_field targetCommitish)"
    [[ "$target" == "$COMMIT" ]] || die "the draft $TAG is for commit ${target:0:10}, this archive is of ${COMMIT:0:10}"
  else
    say "creating the draft release $TAG at ${COMMIT:0:10}"
    gh release create "$TAG" --repo "$GH_REPO_NAME" --draft --target "$COMMIT" --title "hcodex $VERSION" \
      --notes "Draft of hcodex $VERSION. Not published yet." >/dev/null
  fi
  gh release upload "$TAG" --repo "$GH_REPO_NAME" --clobber \
    "$(native "$OUT/$ASSET")" "$(native "$OUT/$ASSET.sha256")" "$(native "$marker")"
  say "$ASSET is in the draft $TAG"
  cmd_status
}

cmd_status() {
  need gh; github_repo
  local names name
  if [[ -d "$OUT" ]]; then
    say "here ($OUT):"
    for name in $ALL_ASSETS; do
      if [[ -f "$OUT/$name" ]]; then echo "  $name  $(cut -d' ' -f1 < "$OUT/$name.sha256" 2>/dev/null || echo 'no .sha256')"; fi
    done
    for name in "$OUT"/verified-*.txt; do
      if [[ -f "$name" ]]; then echo "  $(basename "$name"): $(field_of "$name" suite)"; fi
    done
  fi
  if ! names="$(gh release view "$TAG" --repo "$GH_REPO_NAME" --json assets --jq '.assets[].name' 2>/dev/null)"; then
    say "on GitHub: no release $TAG yet"; return 0
  fi
  say "on GitHub: $TAG, draft=$(release_field isDraft), commit $(release_field targetCommitish | cut -c1-10)"
  printf '%s\n' "$names" | sed 's/^/  /'
  for name in $ALL_ASSETS; do
    printf '%s\n' "$names" | grep -qx "$name" || echo "  missing: $name"
  done
}

cmd_publish() {
  local dry=false
  while [[ $# -gt 0 ]]; do
    case "$1" in --dry-run) dry=true; shift ;; *) die "publish: unknown argument $1" ;; esac
  done
  need git gh; python_bin; github_repo
  local draft tmp names name target id digest listed marker prev prerelease=false latest=true
  draft="$(release_field isDraft)" || die "no release $TAG on $GH_REPO_NAME; upload both archives first"
  [[ "$draft" == true ]] || die "$TAG is already published"
  COMMIT="$(release_field targetCommitish)"
  resolve_commit "$COMMIT"
  id="$(release_field databaseId)"
  names="$(gh release view "$TAG" --repo "$GH_REPO_NAME" --json assets --jq '.assets[].name')"
  SCRATCH="$(mktemp -d)"; tmp="$SCRATCH"   # global: the trap runs after this function is gone
  trap 'rm -rf "$SCRATCH"' EXIT
  for name in $ALL_ASSETS; do
    target="${name#hcodex-}"; target="${target%.tar.gz}"; target="${target%.zip}"
    for listed in "$name" "$name.sha256" "verified-$target.txt"; do
      printf '%s\n' "$names" | grep -qx "$listed" || die "the draft has no $listed: on that platform's machine run verify and upload"
    done
  done
  gh release download "$TAG" --repo "$GH_REPO_NAME" -D "$(native "$tmp")" -p '*.sha256' -p 'verified-*.txt'
  for name in $ALL_ASSETS; do
    target="${name#hcodex-}"; target="${target%.tar.gz}"; target="${target%.zip}"
    marker="$tmp/verified-$target.txt"
    listed="$(cut -d' ' -f1 < "$tmp/$name.sha256")"
    [[ "$(field_of "$marker" sha256)" == "$listed" ]] || die "$name was uploaded again after it was verified"
    [[ "$(field_of "$marker" commit)" == "$COMMIT" ]] || die "$name was verified for another commit than the draft's"
    case "$(field_of "$marker" suite)" in *" 0 failed"*) ;; *) die "$name: the suite line is not a pass: $(field_of "$marker" suite)" ;; esac
    # What GitHub holds is what was verified: its own digest of the asset, where it gives one.
    digest="$(gh api "repos/$GH_REPO_NAME/releases/$id/assets" --jq ".[] | select(.name == \"$name\") | .digest // \"\"")"
    if [[ -n "$digest" ]]; then
      [[ "$digest" == "sha256:$listed" ]] || die "GitHub's copy of $name is not the verified one ($digest)"
    else
      echo "release-local: GitHub gives no digest for $name; its .sha256 is what was checked" >&2
    fi
    echo "  $name  $listed  $(field_of "$marker" suite)"
  done
  git -C "$REPO" show "$COMMIT:scripts/install/hcodex-install.sh" > "$tmp/install.sh"
  git -C "$REPO" show "$COMMIT:scripts/install/hcodex-install.ps1" > "$tmp/install.ps1"
  # The installers download <asset>.sha256; the list is for people.
  for name in $ALL_ASSETS; do cat "$tmp/$name.sha256"; done > "$tmp/SHA256SUMS.txt"
  if [[ "$VERSION" == *-* ]]; then prerelease=true; latest=false; fi
  prev="$(gh api "repos/$GH_REPO_NAME/releases/latest" --jq .tag_name 2>/dev/null || true)"
  {
    echo "hcodex ${VERSION} (commit ${COMMIT:0:9}; built and tested on the maintainer's machines, see scripts/release-local.sh)"
    echo
    echo "Install or update:"
    echo
    echo '```sh'
    echo "curl -fsSL https://github.com/${GH_REPO_NAME}/releases/download/${TAG}/install.sh | sh"
    echo '```'
    echo '```powershell'
    echo "irm https://github.com/${GH_REPO_NAME}/releases/download/${TAG}/install.ps1 | iex"
    echo '```'
    echo
    if [[ -n "$prev" && "$prev" != "$TAG" ]] && git -C "$REPO" fetch -q origin "refs/tags/$prev:refs/tags/$prev" 2>/dev/null; then
      echo "Changes since ${prev}:"
      echo
      git -C "$REPO" log --no-merges --format='- %s' -n 60 "${prev}..${COMMIT}"
    fi
    echo
    echo "Upstream base: $(git -C "$REPO" merge-base "$COMMIT" origin/main 2>/dev/null | cut -c1-9 || echo unknown)"
  } > "$tmp/notes.md"
  if [[ "$dry" == true ]]; then
    say "dry run: $TAG would be published at ${COMMIT:0:10} with these notes, nothing was changed"
    cat "$tmp/notes.md"
    return 0
  fi
  gh release upload "$TAG" --repo "$GH_REPO_NAME" --clobber \
    "$(native "$tmp/install.sh")" "$(native "$tmp/install.ps1")" "$(native "$tmp/SHA256SUMS.txt")"
  gh release edit "$TAG" --repo "$GH_REPO_NAME" --draft=false --title "hcodex $VERSION" \
    --notes-file "$(native "$tmp/notes.md")" --prerelease="$prerelease" --latest="$latest" >/dev/null
  # The markers did their work; a release holds the same files as one the workflow made.
  for name in $ALL_ASSETS; do
    target="${name#hcodex-}"; target="${target%.tar.gz}"; target="${target%.zip}"
    gh release delete-asset "$TAG" "verified-$target.txt" --repo "$GH_REPO_NAME" --yes >/dev/null \
      || echo "release-local: could not remove verified-$target.txt from the release" >&2
  done
  say "published"
  # Publishing creates the tag, and a pushed hcodex-v* tag starts hcodex-release.yml: it would
  # build both platforms again and put its own archives over the verified ones. Workflows
  # from this commit on stop by themselves when the release is already out; one tagged at an
  # older commit does not, so the run is stopped here.
  local run="" tries=0
  while [[ -z "$run" && $tries -lt 12 ]]; do
    sleep 5; tries=$((tries + 1))
    run="$(gh run list --repo "$GH_REPO_NAME" --workflow hcodex-release.yml --event push --branch "$TAG" \
      --json databaseId,status --jq '[.[] | select(.status != "completed")][0].databaseId // empty' 2>/dev/null || true)"
  done
  if [[ -n "$run" ]]; then
    if gh run cancel "$run" --repo "$GH_REPO_NAME" >/dev/null 2>&1; then say "stopped the workflow run $run the new tag started"
    else echo "release-local: could not stop workflow run $run that the tag started; cancel it on GitHub" >&2; fi
  else
    say "the tag started no workflow run within a minute"
  fi
  gh release view "$TAG" --repo "$GH_REPO_NAME" --json url,assets --jq '.url, (.assets[].name)'
}

# ---- entry -----------------------------------------------------------------------------------
[[ $# -ge 1 ]] || usage
command="$1"; shift
case "$command" in -h|--help|help) usage 0 ;; esac
[[ $# -ge 1 ]] || die "$command needs a version (x.y.z)"
set_version "$1"; shift
case "$command" in
  build) cmd_build "$@" ;;
  fetch-ci) cmd_fetch_ci "$@" ;;
  verify) [[ $# -eq 0 ]] || die "verify takes only a version"; cmd_verify ;;
  upload) [[ $# -eq 0 ]] || die "upload takes only a version"; cmd_upload ;;
  status) [[ $# -eq 0 ]] || die "status takes only a version"; cmd_status ;;
  publish) cmd_publish "$@" ;;
  *) die "unknown command $command (build, fetch-ci, verify, upload, status, publish)" ;;
esac
