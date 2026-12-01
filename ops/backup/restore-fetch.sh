#!/usr/bin/env bash
# M12-F: bring ONE backup back from Google Drive for a restore or a drill: download -> check -> decrypt -> unpack. Nothing here restores a database and nothing touches the live system.
#   restore-fetch.sh <backup name without extension | latest> <empty output directory>
# Settings: BACKUP_RCLONE_CONFIG, BACKUP_REMOTE, BACKUP_PASSPHRASE_FILE (the passphrase from the Owner's off-VPS copy when the VPS is gone). Exit: 0 done, 1 failed, 64/66 bad input.
# Checks, in this order: size and MD5 against what Drive reports -> SHA-256 of the bundle against the manifest next to it -> decryption -> SHA-256 of every component against the
# manifest inside. Any mismatch stops with a message and leaves nothing that looks like a good result.
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"
want="${1:?backup name (ship11-KIND-STAMP-ID) or latest}"
out="${2:?output directory}"
: "${BACKUP_REMOTE:?}" "${BACKUP_RCLONE_CONFIG:?}" "${BACKUP_PASSPHRASE_FILE:?}"
# Two Drive folders: the main folder (every kind except HOURLY) and the hourly folder. "latest" = the newest COMPLETE copy in either folder. A hourly folder that is missing
# or empty is not an error: the newest daily/other copy is used.
hourly_remote="${BACKUP_REMOTE_HOURLY:-gdrive:11Ship-Backup-Hourly}"
work="$(mktemp -d)"; trap 'rm -rf -- "$work"' EXIT
[[ -r "$BACKUP_PASSPHRASE_FILE" ]] || { echo "REFUSED: passphrase file not readable" >&2; exit 66; }
if [[ -e "$out" && -n "$(ls -A "$out" 2>/dev/null)" ]]; then echo "REFUSED: $out is not empty" >&2; exit 65; fi
mkdir -p "$out"; chmod 700 "$out"

listing_main="$(bk_rclone lsjson --hash --files-only "$BACKUP_REMOTE")" || { echo "Drive listing failed" >&2; exit 1; }
if listing_hourly="$(bk_rclone lsjson --hash --files-only "$hourly_remote" 2>"$work/err")"; then
  :
elif grep -qi 'directory not found\|not found' "$work/err"; then
  listing_hourly='[]'
else
  echo "Drive listing of the hourly folder failed: $(bk_classify <"$work/err")" >&2; exit 1
fi
printf '%s' "$listing_main" >"$work/main.json"; printf '%s' "$listing_hourly" >"$work/hourly.json"
if [[ "$want" == "latest" ]]; then
  pick="$(python3 -c 'import json,sys; a=sys.argv; print(json.dumps([{"remote": a[1], "listing": json.load(open(a[2]))}, {"remote": a[3], "listing": json.load(open(a[4]))}]))' \
    "$BACKUP_REMOTE" "$work/main.json" "$hourly_remote" "$work/hourly.json" | python3 "$BK_TOOLS" newest)"
  [[ -n "$pick" ]] || { echo "no complete backup found in the Drive folders" >&2; exit 1; }
  src_remote="${pick%%$'\t'*}"; want="${pick#*$'\t'}"; want="${want%.tar.enc}"
  if [[ "$src_remote" == "$BACKUP_REMOTE" ]]; then src_list="$work/main.json"; else src_list="$work/hourly.json"; fi
else
  [[ "$want" =~ $BK_NAME_RE ]] || { echo "REFUSED: not a backup name of this job" >&2; exit 64; }
  if python3 "$BK_TOOLS" remote "$want.tar.enc" <"$work/main.json" >/dev/null 2>&1; then src_remote="$BACKUP_REMOTE"; src_list="$work/main.json"
  elif python3 "$BK_TOOLS" remote "$want.tar.enc" <"$work/hourly.json" >/dev/null 2>&1; then src_remote="$hourly_remote"; src_list="$work/hourly.json"
  else echo "the backup is not on Drive" >&2; exit 1; fi
fi
[[ "$want" =~ $BK_NAME_RE ]] || { echo "REFUSED: not a backup name of this job" >&2; exit 64; }
facts="$(python3 "$BK_TOOLS" remote "$want.tar.enc" <"$src_list")" || { echo "the backup is not on Drive" >&2; exit 1; }
bk_rclone copyto "$src_remote/$want.tar.enc" "$out/$want.tar.enc" >/dev/null 2>&1 || { echo "download failed" >&2; exit 1; }
bk_rclone copyto "$src_remote/$want.manifest.json" "$out/$want.manifest.json" >/dev/null 2>&1 || { echo "the manifest could not be downloaded" >&2; exit 1; }
[[ "$(stat -c %s "$out/$want.tar.enc")" == "${facts%% *}" && "$(md5sum "$out/$want.tar.enc" | cut -d' ' -f1)" == "${facts##* }" ]] || { echo "CHECKSUM MISMATCH: the downloaded file differs from what Drive reports" >&2; rm -f "$out/$want.tar.enc"; exit 1; }
python3 - "$out/$want.manifest.json" "$out/$want.tar.enc" <<'PY' || { echo "CHECKSUM MISMATCH: the bundle does not match its manifest" >&2; rm -f "$out/$want.tar.enc"; exit 1; }
import hashlib, json, sys
m = json.load(open(sys.argv[1]))
d = hashlib.sha256()
with open(sys.argv[2], 'rb') as f:
    for chunk in iter(lambda: f.read(1 << 20), b''):
        d.update(chunk)
sys.exit(0 if d.hexdigest() == m['bundle_sha256'] else 1)
PY
openssl enc -d -aes-256-cbc -pbkdf2 -pass "file:$BACKUP_PASSPHRASE_FILE" -in "$out/$want.tar.enc" -out "$out/bundle.tar" 2>/dev/null || { echo "DECRYPTION FAILED: wrong passphrase or damaged file" >&2; rm -f "$out/bundle.tar"; exit 1; }
mkdir -p "$out/contents"
tar --extract --file "$out/bundle.tar" --directory "$out/contents" --no-same-owner --no-same-permissions
rm -f "$out/bundle.tar"
python3 - "$out/contents" <<'PY' || { echo "COMPONENT CHECKSUM MISMATCH" >&2; exit 1; }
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
echo "FETCHED $want -> $out/contents (database.dump, manifest.json$( [[ -f "$out/contents/files.tar" ]] && echo ', files.tar'))"
