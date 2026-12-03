import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeWebBuildTimes } from '../../scripts/deploy/build-ubuntu-artifact.mjs';

test('packaged Admin and early registration manifests are byte-identical across build times', () => {
  const work = mkdtempSync(join(tmpdir(), '11ship-artifact-clock-'));
  const webApps = ['admin-web', 'early-web'];
  const buildManifest = { source_sha: 'a'.repeat(40), fingerprint: 'same-code', files: 7 };
  try {
    const outputs = [];
    for (const [index, time] of ['2026-10-23T01:00:00Z', '2026-10-23T02:00:00Z'].entries()) {
      const stage = join(work, String(index));
      const manifests = webApps.map(app => {
        const folder = join(stage, 'apps', app, 'dist');
        mkdirSync(folder, { recursive: true });
        const file = join(folder, 'build-manifest.json');
        writeFileSync(file, JSON.stringify({ ...buildManifest, app_id: app, built_at: time }));
        return file;
      });
      normalizeWebBuildTimes(stage, 1792713600);
      outputs.push(manifests.map(file => readFileSync(file, 'utf8')));
    }
    assert.deepEqual(outputs[0], outputs[1]);
    for (const [index, app] of webApps.entries()) {
      assert.deepEqual(JSON.parse(outputs[0][index]), {
        ...buildManifest, app_id: app, built_at: new Date(1792713600 * 1000).toISOString(),
      });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
