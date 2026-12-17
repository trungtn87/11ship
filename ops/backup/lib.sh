#!/usr/bin/env bash

BK_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BK_TOOLS="$BK_HERE/backup_tools.py"
BK_NAME_RE='^ship11-(HOURLY|DAILY|WEEKLY|PRE_MIGRATION|PRE_RESTORE|MANUAL)-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$'

bk_log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
bk_redact() { python3 "$BK_TOOLS" redact; }
bk_classify() { python3 "$BK_TOOLS" classify; }

bk_schema_version() {
  local table
  if [[ "$(sql -c "SELECT to_regclass('app.pgmigrations') IS NOT NULL")" == "t" ]]; then
    table=app.pgmigrations
  elif [[ "$(sql -c "SELECT to_regclass('public.pgmigrations') IS NOT NULL")" == "t" ]]; then
    table=public.pgmigrations
  else
    echo NONE; return 0
  fi
  sql -c "SELECT COALESCE((SELECT name FROM $table ORDER BY id DESC LIMIT 1), 'NONE')"
}

bk_is_weekly_day() { [[ "$(TZ=Asia/Ho_Chi_Minh date -d "@${1:-$(date +%s)}" +%u)" == "7" ]]; }

bk_lock() {
  exec 9>"${1:?lock file}"
  flock -n 9 || return 75
}

bk_rclone() {
  timeout "${BACKUP_RCLONE_TIMEOUT:-7200}" "${BACKUP_RCLONE:-rclone}" --config "${BACKUP_RCLONE_CONFIG:?}" "$@"
}

bk_drive_configured() {
  [[ -n "${BACKUP_REMOTE:-}" && -n "${BACKUP_RCLONE_CONFIG:-}" && -r "${BACKUP_RCLONE_CONFIG}" ]] && command -v "${BACKUP_RCLONE:-rclone}" >/dev/null 2>&1
}

bk_remote_root() { printf '%s:' "${BACKUP_REMOTE%%:*}"; }

bk_in_kind_remote() {
  local kind="${1:?kind}" rc saved="$BACKUP_REMOTE"
  shift
  if [[ "$kind" == "HOURLY" ]]; then BACKUP_REMOTE="${BACKUP_REMOTE_HOURLY:-gdrive:11Ship-Backup-Hourly}"; fi
  "$@"; rc=$?
  BACKUP_REMOTE="$saved"
  return $rc
}

bk_upload_verify() {
  local file="$1" name manifest remote_md5 local_md5 size out code listing facts remote_size
  name="$(basename "$file")"
  manifest="${file%.tar.enc}.manifest.json"
  size="$(stat -c %s "$file")"
  local_md5="$(md5sum "$file" | cut -d' ' -f1)"
  BK_ERR=''
  if out="$(bk_rclone about "$(bk_remote_root)" --json 2>&1)"; then
    local free
    free="$(printf '%s' "$out" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("free", ""))' 2>/dev/null || true)"
    if [[ "$free" =~ ^[0-9]+$ ]] && (( free < size + size / 10 )); then
      BK_ERR=DRIVE_QUOTA
      bk_log "Drive has $free bytes free, the backup needs about $size"
      return 1
    fi
  fi
  if ! out="$(bk_rclone mkdir "$BACKUP_REMOTE" 2>&1)"; then
    code="$(printf '%s' "$out" | bk_classify)"; BK_ERR="$code"; bk_log "mkdir failed ($code): $(printf '%s' "$out" | bk_redact | head -c 300)"; return 1
  fi
  if ! out="$(bk_rclone copyto "$file" "$BACKUP_REMOTE/$name" 2>&1)"; then
    code="$(printf '%s' "$out" | bk_classify)"; BK_ERR="$code"; bk_log "upload failed ($code): $(printf '%s' "$out" | bk_redact | head -c 300)"; return 1
  fi
  if [[ -f "$manifest" ]] && ! out="$(bk_rclone copyto "$manifest" "$BACKUP_REMOTE/$(basename "$manifest")" 2>&1)"; then
    code="$(printf '%s' "$out" | bk_classify)"; BK_ERR="$code"; bk_log "manifest upload failed ($code): $(printf '%s' "$out" | bk_redact | head -c 300)"; return 1
  fi
  if ! listing="$(bk_rclone lsjson --hash --files-only "$BACKUP_REMOTE" 2>&1)"; then
    code="$(printf '%s' "$listing" | bk_classify)"; BK_ERR="$code"; bk_log "listing failed ($code)"; return 1
  fi
  if ! facts="$(printf '%s' "$listing" | python3 "$BK_TOOLS" remote "$name")"; then
    BK_ERR=UPLOAD_VERIFY; bk_log "the uploaded file is not in the Drive folder"; return 1
  fi
  remote_size="${facts%% *}"; remote_md5="${facts##* }"
  if [[ "$remote_size" != "$size" || "$remote_md5" != "$local_md5" ]]; then
    BK_ERR=UPLOAD_VERIFY; bk_log "the copy on Drive differs (size $remote_size/$size)"; return 1
  fi
  if [[ -f "$manifest" ]] && ! printf '%s' "$listing" | python3 "$BK_TOOLS" remote "$(basename "$manifest")" >/dev/null; then
    BK_ERR=UPLOAD_VERIFY; bk_log "the manifest is not in the Drive folder"; return 1
  fi
  return 0
}

bk_remote_copy_verify() {
  local from="$1" to="$2" out listing facts
  BK_ERR=''
  if ! out="$(bk_rclone copyto "$BACKUP_REMOTE/$from" "$BACKUP_REMOTE/$to" 2>&1)"; then
    BK_ERR="$(printf '%s' "$out" | bk_classify)"; bk_log "server-side copy failed ($BK_ERR)"; return 1
  fi
  listing="$(bk_rclone lsjson --hash --files-only "$BACKUP_REMOTE" 2>/dev/null)" || { BK_ERR=UPLOAD_VERIFY; return 1; }
  local a b
  a="$(printf '%s' "$listing" | python3 "$BK_TOOLS" remote "$from")" || { BK_ERR=UPLOAD_VERIFY; return 1; }
  b="$(printf '%s' "$listing" | python3 "$BK_TOOLS" remote "$to")" || { BK_ERR=UPLOAD_VERIFY; return 1; }
  [[ "$a" == "$b" ]] || { BK_ERR=UPLOAD_VERIFY; return 1; }
}

bk_remote_retention() {
  local kind="${1:?kind of the verified run}" protect_id="${2:?id of the verified run}" listing names name
  [[ "$kind" =~ ^(HOURLY|DAILY|WEEKLY|PRE_MIGRATION|PRE_RESTORE|MANUAL)$ ]] || { bk_log "retention refused: unknown kind"; return 0; }
  listing="$(bk_rclone lsjson --files-only "$BACKUP_REMOTE" 2>/dev/null)" || { bk_log "retention skipped: could not list the Drive folder"; return 0; }
  names="$(printf '%s' "$listing" | python3 "$BK_TOOLS" retention "$kind" "$protect_id" | tr -d '\r')" || { bk_log "retention refused by its own safety cap"; return 0; }
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    [[ "$name" =~ ^ship11-${kind}-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\.(tar\.enc|manifest\.json)$ ]] || { bk_log "retention: refusing foreign name"; continue; }
    if ! bk_rclone deletefile "$BACKUP_REMOTE/$name" >/dev/null 2>&1; then
      bk_log "retention STOPPED: could not remove $name; no further copies were removed in this run"
      return 1
    fi
    bk_log "retention: removed $name"
  done <<<"$names"
  bk_log "retention: finished for $kind"
  return 0
}

bk_spool_bytes() { local total=0 f; for f in "${1:?dir}"/ship11-*.tar.enc; do [[ -e "$f" ]] && total=$((total + $(stat -c %s "$f"))); done; echo "$total"; }

bk_free_mb() { df -Pm "${1:?dir}" | awk 'NR==2 {print $4}'; }

bk_spool_prune() {
  local dir="${1:?dir}" keep="${2:-2}" f n=0
  for f in $(ls -1t "$dir"/ship11-*.tar.enc 2>/dev/null); do
    if [[ -e "$f.offsite" ]]; then
      n=$((n + 1))
      if (( n > keep )); then rm -f -- "$f" "$f.offsite" "$f.attempts" "$f.id" "${f%.tar.enc}.manifest.json"; bk_log "spool: removed a verified local copy"; fi
    fi
  done
}

bk_spool_trim_unsent() {
  local dir="${1:?dir}" cap_bytes=$(( ${2:?cap in MB} * 1048576 )) f
  for f in $(ls -1tr "$dir"/ship11-*.tar.enc 2>/dev/null); do
    (( $(bk_spool_bytes "$dir") <= cap_bytes )) && return 0
    [[ -e "$f.offsite" ]] && continue
    [[ "$f" == "$(ls -1t "$dir"/ship11-*.tar.enc | head -1)" ]] && continue
    rm -f -- "$f" "$f.attempts" "$f.id" "${f%.tar.enc}.manifest.json"
    bk_log "spool: over the size cap, dropped the oldest copy that never reached Drive"
  done
}

bk_report() {
  local kind="${1:?BACKUP|RESTORE_TEST}" ok="${2:?true|false}" size="${3:-}" detail="${4:-}" run_id="${5:-}" backup_kind="${6:-}" finished="${7:-}" body
  [[ -n "${BACKUP_OPS_URL:-}" && -r "${BACKUP_INGEST_KEY_FILE:-/nonexistent}" ]] || { bk_log "M13 report skipped: BACKUP_OPS_URL or the ingest key is not set"; return 0; }
  body="$(python3 - "$kind" "$ok" "$size" "$detail" "$run_id" "$backup_kind" "$finished" <<'PY'
import json, sys, datetime
kind, ok, size, detail, run_id, backup_kind, finished = (sys.argv[1:] + [''] * 7)[:7]
b = {'kind': kind, 'ok': ok == 'true', 'finished_at': finished or datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')}
if size.isdigit():
    b['size_bytes'] = int(size)
if detail:
    b['detail_code'] = detail
if run_id:
    b['run_id'] = run_id
if backup_kind:
    b['backup_kind'] = backup_kind
print(json.dumps(b))
PY
)" || body=""
  if [[ -z "$body" ]]; then bk_log "M13 report not built ($kind): nothing sent"; return 0; fi
  if { printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\n\r' <"$BACKUP_INGEST_KEY_FILE")"; } | curl --silent --show-error --fail --max-time 20 --config - \
      -H 'content-type: application/json' --data "$body" "$BACKUP_OPS_URL" >/dev/null 2>&1; then
    bk_log "M13 report sent ($kind ok=$ok ${detail:-})"
  else
    bk_log "M13 report could not be sent ($kind)"
  fi
}

bk_report_old_copy() {
  local file="${1:-}" run_id="${2:-}" finished="${3:-}" base kind size
  if ! [[ "$finished" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}.000Z$ ]]; then
    bk_log "M13 report for an earlier copy not sent: its finish time is missing"
    return 0
  fi
  base="$(basename "$file" .tar.enc)"
  kind="${base#ship11-}"; kind="${kind%%-*}"
  size="$(stat -c %s "$file" 2>/dev/null)" || size=""
  if [[ -z "$size" ]]; then bk_log "M13 report for an earlier copy not sent: its size is unreadable"; return 0; fi
  bk_report BACKUP true "$size" "" "$run_id" "$kind" "$finished" || bk_log "M13 report for an earlier copy could not be sent (the copy stays verified)"
  return 0
}

bk_verify_value() { printf '%s\n' "$1" | sed -n "s/^$2|//p"; }

bk_wallet_check() {
  local verify="${1-}"
  BK_WALLET_ERR=''
  [[ "$(bk_verify_value "$verify" ledger_wallet_difference_vnd)" == "0" ]] || { BK_WALLET_ERR=VERIFY_LEDGER_DIFFERENCE; return 1; }
  [[ "$(bk_verify_value "$verify" shop_ledger_wallet_difference_vnd)" == "0" ]] || { BK_WALLET_ERR=VERIFY_SHOP_LEDGER_DIFFERENCE; return 1; }
  [[ "$(bk_verify_value "$verify" shop_wallet_balance_vs_last_ledger_row_mismatches)" == "0" ]] || { BK_WALLET_ERR=VERIFY_SHOP_LEDGER_DIFFERENCE; return 1; }
  [[ "$(bk_verify_value "$verify" shop_wallet_ledger_sum_vs_balance_mismatches)" == "0" ]] || { BK_WALLET_ERR=VERIFY_SHOP_LEDGER_DIFFERENCE; return 1; }
  return 0
}
