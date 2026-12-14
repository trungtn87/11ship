#!/usr/bin/env bash
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = "true" ] || { echo "refused: this test only runs in GitHub Actions" >&2; exit 1; }
[ "${SYSTEMD_PROBE_CONFIRM:-}" = "disposable-ci-runner" ] || { echo "refused: set SYSTEMD_PROBE_CONFIRM=disposable-ci-runner" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "refused: run with sudo" >&2; exit 1; }
[ -d /run/systemd/system ] || { echo "refused: systemd is not PID 1 here" >&2; exit 1; }

repo="$PWD"
unit=11ship-staging
pass=0
ok() { pass=$((pass + 1)); echo "ok - $*"; }
die() { echo "NOT OK - $*" >&2; journalctl -u "$unit" --no-pager -n 30 >&2 || true; exit 1; }
prop() { systemctl show "$unit" -p "$1" --value; }

id ship11 >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin ship11
release=/opt/11ship/releases/probe
install -d -m 755 /opt/11ship /opt/11ship/releases "$release/apps/backend/dist"
cat > "$release/apps/backend/dist/main.js" <<'JS'
// Fake application of the probe. Exits 1 at once unless the environment says PROBE_OK=1 (a stand-in for an invalid configuration).
const http = require('node:http');
if (process.env.PROBE_OK !== '1') {
  console.error('probe: invalid configuration. Check environment variable(s): PROBE_OK');
  process.exit(1);
}
const server = http.createServer((req, res) => {
  res.statusCode = req.url === '/v1/health/ready' ? 200 : 404;
  res.end(JSON.stringify({ user: process.getuid(), cwd: process.cwd(), nodeOptions: process.env.NODE_OPTIONS ?? '' }));
});
server.listen(3000, '127.0.0.1', () => console.log('probe: listening'));
process.on('SIGTERM', () => {
  console.log('probe: SIGTERM received, closing');
  server.close(() => process.exit(0));
});
JS
chown -R root:root "$release"
ln -sfn "$release" /opt/11ship/current.new && mv -T /opt/11ship/current.new /opt/11ship/current

node_bin="$(command -v node)"
[ -x /usr/local/bin/node ] || ln -s "$node_bin" /usr/local/bin/node

install -d -m 750 -o root -g ship11 /etc/11ship
( umask 027; printf 'PROBE_OK=0\n' > /etc/11ship/staging.env )
chown root:ship11 /etc/11ship/staging.env; chmod 640 /etc/11ship/staging.env

install -m 644 "$repo/ops/vinahost/11ship-staging.service" "/etc/systemd/system/$unit.service"
cmp -s "$repo/ops/vinahost/11ship-staging.service" "/etc/systemd/system/$unit.service" || die "installed unit differs from the repository file"
systemctl daemon-reload
systemd-analyze verify "/etc/systemd/system/$unit.service" || die "systemd-analyze verify"
[ "$(prop StartLimitBurst)" = "10" ] && [ "$(prop StartLimitIntervalUSec)" = "10min" ] || die "start limit properties: $(prop StartLimitBurst) / $(prop StartLimitIntervalUSec)"
[ "$(prop RestartUSec)" = "10s" ] && [ "$(prop Restart)" = "on-failure" ] || die "restart properties"
ok "unit verifies; StartLimitBurst=10 in 10min with RestartSec=10 (the loop cannot outrun the limit)"

systemctl start "$unit" --no-block
state=""
for _ in $(seq 1 240); do
  state="$(prop ActiveState)"; [ "$state" = "failed" ] && break; sleep 1
done
[ "$state" = "failed" ] || die "service did not reach the failed state within 240 s (state=$state): the restart loop is not bounded"
result="$(prop Result)"
case "$result" in start-limit-hit | exit-code) ;; *) die "unexpected Result=$result" ;; esac
journalctl -u "$unit" --no-pager | grep -q 'Start request repeated too quickly' || die "systemd did not report the start limit being hit"
restarts="$(prop NRestarts)"
[ "$restarts" -ge 8 ] && [ "$restarts" -le 10 ] || die "unexpected NRestarts=$restarts"
ok "failing service stopped after a finite number of attempts (NRestarts=$restarts; systemd: Start request repeated too quickly)"
sleep 20
[ "$(prop NRestarts)" = "$restarts" ] && [ "$(prop ActiveState)" = "failed" ] || die "the service restarted again after the limit was hit"
journalctl -u "$unit" --no-pager | grep -q 'Check environment variable' || die "the failure reason is not in the journal"
ok "no further restarts after the limit; the reason (variable NAMES only) is in the journal"

if systemctl start "$unit" 2>/dev/null; then die "start succeeded while the start limit was hit and the environment still wrong"; fi
sed -i 's/^PROBE_OK=0$/PROBE_OK=1/' /etc/11ship/staging.env
systemctl reset-failed "$unit"
systemctl start "$unit"
for _ in $(seq 1 20); do curl -fsS http://127.0.0.1:3000/v1/health/ready >/tmp/probe.json 2>/dev/null && break; sleep 1; done
[ "$(prop ActiveState)" = "active" ] || die "service not active after reset-failed and start"
ok "after fixing the environment, reset-failed + start recovers the service"

[ "$(prop User)" = "ship11" ] && [ "$(prop Group)" = "ship11" ] || die "User/Group"
[ "$(prop WorkingDirectory)" = "/opt/11ship/current" ] || die "WorkingDirectory"
[ "$(prop NoNewPrivileges)" = "yes" ] && [ "$(prop ProtectSystem)" = "strict" ] || die "hardening"
[ "$(prop KillSignal)" = "15" ] || die "KillSignal"
grep -q '"user":'"$(id -u ship11)" /tmp/probe.json || die "the process does not run as ship11: $(cat /tmp/probe.json)"
grep -q '"cwd":"/opt/11ship/releases/probe"' /tmp/probe.json || die "the working directory is not the release root: $(cat /tmp/probe.json)"
grep -q -- '--max-old-space-size=384' /tmp/probe.json || die "heap limit missing"
ok "runs as ship11 from the release root with the 384 MB heap limit and hardening"

systemctl stop "$unit"
[ "$(prop Result)" = "success" ] || die "stop was not clean: Result=$(prop Result)"
journalctl -u "$unit" --no-pager | grep -q 'SIGTERM received, closing' || die "the application did not see SIGTERM"
ok "systemctl stop sends SIGTERM and the service exits cleanly (Result=success)"

echo; echo "systemd-probe: $pass checks passed"
