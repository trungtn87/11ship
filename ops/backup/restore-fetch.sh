#!/usr/bin/env bash
# M12-F: bring ONE backup back from Google Drive for a restore or a drill: download -> check -> decrypt -> unpack. Nothing here restores a database and nothing touches the live system.
#   restore-fetch.sh <backup name without extension | latest> <empty output directory>
# Settings: BACKUP_RCLONE_CONFIG, BACKUP_REMOTE (main folder), BACKUP_REMOTE_HOURLY (hourly folder, default gdrive:11Ship-Backup-Hourly), BACKUP_PASSPHRASE_FILE
# (the passphrase from the Owner's off-VPS copy when the VPS is gone). Exit: 0 done, 1 failed, 64/65/66 bad input.
#
# "latest": every COMPLETE copy of both folders is a candidate, newest first. Each candidate is downloaded into a private work directory and checked in this order: size and
# MD5 against what Drive reports -> SHA-256 of the bundle against the manifest next to it -> decryption -> SHA-256 of every component against the manifest inside. A
# candidate that fails any check is skipped and the next older one is tried. Results are published into the output directory ONLY after the chosen candidate passed every
# check. When no candidate is good, the script fails and publishes nothing.
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"
want="${1:?backup name (ship11-KIND-STAMP-ID) or latest}"
out="${2:?output directory}"
: "${BACKUP_REMOTE:?}" "${BACKUP_RCLONE_CONFIG:?}" "${BACKUP_PASSPHRASE_FILE:?}"
hourly_remote="${BACKUP_REMOTE_HOURLY:-gdrive:11Ship-Backup-Hourly}"
[[ -r "$BACKUP_PASSPHRASE_FILE" ]] || { echo "REFUSED: passphrase file not readable" >&2; exit 66; }
if [[ -e "$out" && -n "$(ls -A "$out" 2>/dev/null)" ]]; then echo "REFUSED: $out is not empty" >&2; exit 65; fi
mkdir -p "$out"; chmod 700 "$out"
# The work directory lives inside the output directory (same filesystem, so publishing is a move) and is removed on every exit.
work="$(mktemp -d "$out/.work.XXXXXX")"; trap 'rm -rf -- "$work"' EXIT

listing_main="$(bk_rclone lsjson --hash --files-only "$BACKUP_REMOTE")" || { echo "Drive listing of the main folder failed" >&2; exit 1; }
if listing_hourly="$(bk_rclone lsjson --hash --files-only "$hourly_remote" 2>"$work/err")"; then
  :
elif grep -qi 'directory not found\|not found' "$work/err"; then
  listing_hourly='[]'   # no hourly folder yet: not an error, the daily copies are used
else
  echo "Drive listing of the hourly folder failed: $(bk_classify <"$work/err")" >&2; exit 1
fi
printf '%s' "$listing_main" >"$work/main.json"; printf '%s' "$listing_hourly" >"$work/hourly.json"

# Candidates "remote<TAB>name", best first.
python3 -c 'import json,sys; a=sys.argv; print(json.dumps([{"remote": a[1], "listing": json.load(open(a[2]))}, {"remote": a[3], "listing": json.load(open(a[4]))}]))' \
  "$BACKUP_REMOTE" "$work/main.json" "$hourly_remote" "$work/hourly.json" | python3 "$BK_TOOLS" candidates | tr -d '\r' >"$work/candidates.tsv"
if [[ "$want" != "latest" ]]; then
  [[ "$want" =~ $BK_NAME_RE ]] || { echo "REFUSED: not a backup name of this job" >&2; exit 64; }
  awk -F'\t' -v n="$want.tar.enc" '$2 == n' "$work/candidates.tsv" >"$work/one.tsv"
  [[ -s "$work/one.tsv" ]] || { echo "the backup is not on Drive as a complete copy" >&2; exit 1; }
  mv "$work/one.tsv" "$work/candidates.tsv"
fi
[[ -s "$work/candidates.tsv" ]] || { echo "no complete backup found in the Drive folders" >&2; exit 1; }

# Checks one candidate into its own directory. Sets REASON on failure. Never touches $out.
REASON=""
check_candidate() {
  local remote="$1" name="$2" dir="$3" list facts
  if [[ "$remote" == "$BACKUP_REMOTE" ]]; then list="$work/main.json"; else list="$work/hourly.json"; fi
  [[ "$name" =~ $BK_NAME_RE ]] || { REASON="not a backup name of this job"; return 1; }
  mkdir -p "$dir"
  facts="$(python3 "$BK_TOOLS" remote "$name.tar.enc" <"$list" 2>/dev/null | tr -d '\r')" || { REASON="not on Drive"; return 1; }
  bk_rclone copyto "$remote/$name.tar.enc" "$dir/$name.tar.enc" >/dev/null 2>&1 || { REASON="download failed"; return 1; }
  bk_rclone copyto "$remote/$name.manifest.json" "$dir/$name.manifest.json" >/dev/null 2>&1 || { REASON="the manifest could not be downloaded"; return 1; }
  [[ "$(stat -c %s "$dir/$name.tar.enc")" == "${facts%% *}" && "$(md5sum "$dir/$name.tar.enc" | cut -d' ' -f1)" == "${facts##* }" ]] || { REASON="CHECKSUM MISMATCH: the downloaded file differs from what Drive reports"; return 1; }
  python3 - "$dir/$name.manifest.json" "$dir/$name.tar.enc" <<'PY' || { REASON="CHECKSUM MISMATCH: the bundle does not match its manifest"; return 1; }
import hashlib, json, sys
m = json.load(open(sys.argv[1]))
d = hashlib.sha256()
with open(sys.argv[2], 'rb') as f:
    for chunk in iter(lambda: f.read(1 << 20), b''):
        d.update(chunk)
sys.exit(0 if d.hexdigest() == m['bundle_sha256'] else 1)
PY
  openssl enc -d -aes-256-cbc -pbkdf2 -pass "file:$BACKUP_PASSPHRASE_FILE" -in "$dir/$name.tar.enc" -out "$dir/bundle.tar" 2>/dev/null || { REASON="DECRYPTION FAILED: wrong passphrase or damaged file"; rm -f "$dir/bundle.tar"; return 1; }
  mkdir -p "$dir/contents"
  tar --extract --file "$dir/bundle.tar" --directory "$dir/contents" --no-same-owner --no-same-permissions 2>/dev/null || { REASON="the bundle could not be unpacked"; rm -f "$dir/bundle.tar"; return 1; }
  rm -f "$dir/bundle.tar"
  python3 - "$dir/contents" <<'PY' || { REASON="COMPONENT CHECKSUM MISMATCH"; return 1; }
import hashlib, json, sys
root = sys.argv[1]
for c in json.load(open(root + '/manifest.json'))['components']:
    d = hashlib.sha256()
    with open(root + '/' + c['name'], 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            d.update(chunk)
    if d.hexdigest() != c['sha256']:
        raise SystemExit(1)
PY
  return 0
}

tried=0; chosen=""; chosen_name=""
while IFS=$'\t' read -r remote name; do
  [[ -n "$name" ]] || continue
  name="${name%.tar.enc}"
  tried=$((tried + 1))
  dir="$work/candidate-$tried"
  if check_candidate "$remote" "$name" "$dir"; then
    chosen="$dir"; chosen_name="$name"; break
  fi
  echo "skipped $name: $REASON" >&2
done <"$work/candidates.tsv"

[[ -n "$chosen" ]] || { echo "NO GOOD BACKUP: all $tried complete candidate(s) failed a check; nothing was published" >&2; exit 1; }

# Publish ONLY the chosen candidate, after all its checks passed.
mv "$chosen/$chosen_name.tar.enc" "$chosen/$chosen_name.manifest.json" "$out/"
mv "$chosen/contents" "$out/contents"
echo "FETCHED $chosen_name -> $out/contents (database.dump, manifest.json$( [[ -f "$out/contents/files.tar" ]] && echo ', files.tar'))"
