import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findTrustedProof } from '../../scripts/ci/reuse-proof.mjs';

const tree = 'a'.repeat(40);
const artifact = (id, extra = {}) => ({ expired: false, workflow_run: { id, repository_id: 1, head_repository_id: 1, head_sha: 'b'.repeat(40) }, ...extra });
const run = (extra = {}) => ({ path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', event: 'pull_request', ...extra });
const lookup = (runs, trees = {}) => ({
  run: async id => runs[id],
  treeOf: async sha => trees[sha] ?? tree,
});

test('a green ci.yml run whose head commit is exactly this tree is trusted', async () => {
  assert.equal(await findTrustedProof({ tree, artifacts: [artifact(7)], ...lookup({ 7: run() }) }), 7);
});

test('a run path with a ref suffix is still ci.yml', async () => {
  assert.equal(await findTrustedProof({ tree, artifacts: [artifact(7)], ...lookup({ 7: run({ path: '.github/workflows/ci.yml@refs/heads/main' }) }) }), 7);
});

test('an artifact with the right name is not enough', async () => {
  const refused = [
    [artifact(7), run({ path: '.github/workflows/other.yml' }), {}],
    [artifact(7), run({ conclusion: 'failure' }), {}],
    [artifact(7), run({ status: 'in_progress', conclusion: null }), {}],
    [artifact(7), run({ event: 'pull_request_target' }), {}],
    [artifact(7), run(), { ['b'.repeat(40)]: 'c'.repeat(40) }],
    [artifact(7, { expired: true }), run(), {}],
    [artifact(7, { workflow_run: { id: 7, repository_id: 1, head_repository_id: 2, head_sha: 'b'.repeat(40) } }), run(), {}],
    [artifact(7, { workflow_run: undefined }), run(), {}],
  ];
  for (const [a, r, trees] of refused) {
    assert.equal(await findTrustedProof({ tree, artifacts: [a], ...lookup({ 7: r }, trees) }), null, JSON.stringify([a, r, trees]));
  }
});

test('a lookup that fails refuses that candidate and keeps looking', async () => {
  const found = await findTrustedProof({
    tree,
    artifacts: [artifact(7), artifact(8)],
    run: async id => { if (id === 7) throw new Error('api'); return run(); },
    treeOf: async () => tree,
  });
  assert.equal(found, 8);
});

test('ci.yml decides reuse through the provenance check and runs its tests', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.ok(ci.includes('node scripts/ci/reuse-proof.mjs'));
  assert.equal(/select\(\.expired == false\)\] \| length/.test(ci), false);
  assert.ok(ci.includes('tests/ci/reuse-proof.test.mjs'));
});
