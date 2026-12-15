#!/usr/bin/env bash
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
work="$(mktemp -d "$out/.work.XXXXXX")"; trap 'rm -rf -- "$work"' EXIT

listing_main="$(bk_rclone lsjson --hash --files-only "$BACKUP_REMOTE")" || { echo "Drive listing of the main folder failed" >&2; exit 1; }
if listing_hourly="$(bk_rclone lsjson --hash --files-only "$hourly_remote" 2>"$work/err")"; then
  :
elif grep -qi 'directory not found\|not found' "$work/err"; then
  listing_hourly='[]'
else
  echo "Drive listing of the hourly folder failed: $(bk_classify <"$work/err")" >&2; exit 1
fi
printf '%s' "$listing_main" >"$work/main.json"; printf '%s' "$listing_hourly" >"$work/hourly.json"

python3 -c 'import json,sys; a=sys.argv; print(json.dumps([{"remote": a[1], "listing": json.load(open(a[2]))}, {"remote": a[3], "listing": json.load(open(a[4]))}]))' \
  "$BACKUP_REMOTE" "$work/main.json" "$hourly_remote" "$work/hourly.json" | python3 "$BK_TOOLS" candidates | tr -d '\r' >"$work/candidates.tsv"
if [[ "$want" != "latest" ]]; then
  [[ "$want" =~ $BK_NAME_RE ]] || { echo "REFUSED: not a backup name of this job" >&2; exit 64; }
  awk -F'\t' -v n="$want.tar.enc" '$2 == n' "$work/candidates.tsv" >"$work/one.tsv"
  [[ -s "$work/one.tsv" ]] || { echo "the backup is not on Drive as a complete copy" >&2; exit 1; }
  mv "$work/one.tsv" "$work/candidates.tsv"
fi
[[ -s "$work/candidates.tsv" ]] || { echo "no complete backup found in the Drive folders" >&2; exit 1; }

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
  mkdir -p "$dir/contents"; chmod 700 "$dir/contents"
  local why rc=0
  why="$(python3 -I - "$dir/bundle.tar" "$dir/contents" 2>/dev/null <<'PY'
import os, subprocess, sys
source, target = sys.argv[1:3]
allowed = (b'database.dump', b'manifest.json', b'files.tar')
block = 512

def refuse(why):
    print(why)
    sys.exit(3)

def damaged():
    sys.exit(1)

def number(field):
    if field[0] == 0x80:
        return int.from_bytes(field[1:], 'big')
    digits = field.strip(b' \0')
    if not digits or digits.strip(b'01234567'):
        damaged()
    return int(digits, 8)

def chunks(handle, size):
    while size:
        chunk = handle.read(min(size, 1 << 20))
        if not chunk:
            damaged()
        size -= len(chunk)
        yield chunk

members = {}
with open(source, 'rb') as bundle:
    total = os.fstat(bundle.fileno()).st_size
    if total % block:
        damaged()
    while True:
        header = bundle.read(block)
        if len(header) != block:
            damaged()
        if header == bytes(block):
            break
        if number(header[148:156]) != sum(header[:148]) + 8 * ord(' ') + sum(header[156:]):
            damaged()
        if header[156:157] not in (b'0', b'\0'):
            refuse('it holds a member that is not a regular file')
        name = header[:100].rstrip(b'\0')
        if name not in allowed:
            refuse('it holds a member that is not one of database.dump, manifest.json, files.tar')
        if header[257:265] != b'ustar  \0':
            refuse('it is not in the GNU tar format that backup.sh writes')
        if name in members:
            refuse('a file appears more than once')
        size = number(header[124:136])
        start = bundle.tell()
        following = start + (size + block - 1) // block * block
        if following > total:
            damaged()
        members[name] = (start, size)
        bundle.seek(following)
    padding = 0
    for chunk in iter(lambda: bundle.read(1 << 20), b''):
        if chunk.count(0) != len(chunk):
            damaged()
        padding += len(chunk)
    if padding < block:
        damaged()
    if not {b'database.dump', b'manifest.json'} <= members.keys():
        refuse('database.dump or manifest.json is missing')
    listed = subprocess.run(['tar', '--list', '--force-local', '--quoting-style=literal', '--file', source], capture_output=True, env={'PATH': os.environ['PATH'], 'LC_ALL': 'C'})
    if listed.returncode or listed.stderr:
        refuse('GNU tar reports a problem while listing it')
    if listed.stdout != b''.join(name + b'\n' for name in members):
        refuse('GNU tar and the bundle reader do not list the same members')
    for name, (start, size) in members.items():
        handle = os.open(os.path.join(target, name.decode('ascii')), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(handle, 'wb') as out:
            bundle.seek(start)
            for chunk in chunks(bundle, size):
                out.write(chunk)
PY
)" || rc=$?
  rm -f "$dir/bundle.tar"
  if (( rc == 3 )); then REASON="UNSAFE BUNDLE: $why"; return 1; fi
  (( rc == 0 )) || { REASON="the bundle could not be unpacked"; return 1; }
  rc=0
  why="$(python3 -I - "$dir/contents" 2>/dev/null <<'PY'
import hashlib, json, os, sys
root = os.path.realpath(sys.argv[1])
allowed = ('database.dump', 'files.tar')

def refuse(why):
    print(why)
    sys.exit(3)

def open_inside(name):
    path = os.path.join(root, name)
    if os.path.dirname(os.path.realpath(path)) != root:
        refuse('a component is outside the bundle folder')
    return os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb')

try:
    with open_inside('manifest.json') as handle:
        components = [(c['name'], c['sha256']) for c in json.load(handle)['components']]
except (OSError, ValueError, KeyError, TypeError):
    refuse('it could not be read')
names = [name for name, _ in components]
if any(name not in allowed for name in names) or len(names) != len(set(names)):
    refuse('it names a component that is not database.dump or files.tar, or names one twice')
if set(names) != set(os.listdir(root)) - {'manifest.json'}:
    sys.exit(1)
for name, expected in components:
    digest = hashlib.sha256()
    with open_inside(name) as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        sys.exit(1)
PY
)" || rc=$?
  if (( rc == 3 )); then REASON="UNSAFE MANIFEST: $why"; return 1; fi
  (( rc == 0 )) || { REASON="COMPONENT CHECKSUM MISMATCH"; return 1; }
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

mv "$chosen/$chosen_name.tar.enc" "$chosen/$chosen_name.manifest.json" "$out/"
mv "$chosen/contents" "$out/contents"
echo "FETCHED $chosen_name -> $out/contents (database.dump, manifest.json$( [[ -f "$out/contents/files.tar" ]] && echo ', files.tar'))"
