#!/usr/bin/env bash
# Place (or remove) canary decoy files for THIS machine on macOS / Linux / Raspberry Pi.
# Reads household/tokens.json. Idempotent; never overwrites or deletes a file that is not our decoy.
# Host names match case-insensitively. Registry os mapping: mac -> macOS; pi, linux -> Linux.
# Requires: jq.
#
# Usage: place-unix.sh [--dry-run] [--remove] [--host NAME] [--dir DIR]
set -euo pipefail

DRY=0; REMOVE=0
HOST="$(hostname -s 2>/dev/null || hostname)"
DIR="$(cd "$(dirname "$0")/.." && pwd)/household"

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --remove)  REMOVE=1 ;;
    --host)    HOST="${2:?--host needs a value}"; shift ;;
    --dir)     DIR="${2:?--dir needs a value}"; shift ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

command -v jq >/dev/null 2>&1 || { echo "jq is required (brew install jq / sudo apt install jq)" >&2; exit 1; }
REG="$DIR/tokens.json"
[ -f "$REG" ] || { echo "registry not found: $REG" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux)  OS=linux ;;
  *) echo "unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac

expand() { # expand a leading ~ to $HOME
  case "$1" in "~") printf '%s' "$HOME" ;; "~/"*) printf '%s/%s' "$HOME" "${1#\~/}" ;; *) printf '%s' "$1" ;; esac
}

# After removing a decoy, delete its folder if now empty, but only for folders at least two
# levels under $HOME (e.g. ~/Documents/ssh-and-vpn-keys-export, never ~/Documents) and never in synced folders.
tidy_parent() {
  local parent rel
  parent="$(dirname "$1")"; rel="${parent#"$HOME"/}"
  [ -z "$2" ] || return 0
  [ "$rel" != "$parent" ] && [ "${rel#*/}" != "$rel" ] || return 0
  if rmdir -- "$parent" 2>/dev/null; then say "REMOVED $parent (empty folder)"; fi
}

say() { printf '%s\n' "$*"; }
placed=0; ok=0; skipped=0; removed=0

# One row per token for this host and OS. Fields joined by \x1f (unit separator) so empty fields
# survive `read`; the trailing "." stops the last real field absorbing a separator.
rows="$(jq -r --arg h "$HOST" --arg os "$OS" '
  .tokens[]
  | select((.host | ascii_downcase) == ($h | ascii_downcase))
  | select(.os == $os or ($os == "linux" and (.os == "pi" or .os == "linux")))
  | [.id, .path, (.artifact // ""), (.status // ""), (.embedded_in // ""), (.cloud // ""), "."]
  | join("\u001f")' "$REG")"

if [ -z "$rows" ]; then
  echo "No tokens in the registry for host '$HOST' (os=$OS)." >&2
  echo "Hosts in the registry: $(jq -r '[.tokens[].host] | unique | join(", ")' "$REG")" >&2
  echo "Use --host NAME if this machine's name differs from the registry." >&2
  exit 1
fi

while IFS=$'\x1f' read -r id path artifact status embedded cloud _; do
  [ -n "$id" ] || continue
  if [ -n "$embedded" ]; then say "INSIDE  $id (its text lives in $embedded's file)"; continue; fi
  target="$(expand "$path")"

  if [ "$REMOVE" -eq 1 ]; then
    if [ ! -e "$target" ] && [ ! -L "$target" ]; then say "ABSENT  $id $target"; continue; fi
    # Safety: only delete a regular file that is byte-identical to our decoy, never a real user file.
    if [ -n "$artifact" ] && [ -f "$DIR/$artifact" ] && [ -f "$target" ] && [ ! -L "$target" ] \
       && cmp -s -- "$DIR/$artifact" "$target"; then
      if [ "$DRY" -eq 1 ]; then say "WOULD REMOVE $id $target"
      else rm -f -- "$target"; say "REMOVED $id $target"; tidy_parent "$target" "$cloud"; fi
      removed=$((removed+1))
    else
      say "KEPT    $id $target (differs from the decoy; not touched)"
    fi
    continue
  fi

  case "$status" in minted|placed) ;; *) say "SKIP    $id (status=$status; only minted or placed tokens are placed)"; skipped=$((skipped+1)); continue ;; esac
  src="$DIR/$artifact"
  [ -n "$artifact" ] && [ -f "$src" ] || { say "SKIP    $id (artifact missing: $artifact)"; skipped=$((skipped+1)); continue; }

  if [ -e "$target" ] || [ -L "$target" ]; then
    if [ -f "$target" ] && cmp -s -- "$src" "$target"; then say "OK      $id $target (already placed)"; ok=$((ok+1))
    else say "EXISTS  $id $target (a different file is there; left alone)"; skipped=$((skipped+1)); fi
    continue
  fi

  if [ "$DRY" -eq 1 ]; then
    say "WOULD PLACE $id -> $target"
  else
    mkdir -p -- "$(dirname "$target")"
    cp -- "$src" "$target"
    chmod 600 "$target"   # BSD chmod (macOS) rejects "--"
    say "PLACED  $id -> $target"
  fi
  placed=$((placed+1))
done <<< "$rows"

say "---"
if [ "$REMOVE" -eq 1 ]; then say "host=$HOST removed=$removed dry_run=$DRY"
else say "host=$HOST placed=$placed already_ok=$ok skipped=$skipped dry_run=$DRY"; fi
