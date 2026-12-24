#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const WORKFLOW = '.github/workflows/ci.yml';
const EVENTS = ['pull_request', 'push', 'workflow_dispatch'];

export async function findTrustedProof({ tree, artifacts, run, treeOf }) {
  for (const artifact of artifacts) {
    const from = artifact.workflow_run;
    if (artifact.expired !== false || !from?.id || from.head_repository_id !== from.repository_id) continue;
    try {
      const details = await run(from.id);
      if (details.path?.split('@')[0] !== WORKFLOW || details.status !== 'completed' || details.conclusion !== 'success') continue;
      if (!EVENTS.includes(details.event)) continue;
      if (await treeOf(from.head_sha) !== tree) continue;
      return from.id;
    } catch (error) {
      console.error(`reuse proof from run ${from.id} could not be checked: ${error.message}`);
    }
  }
  return null;
}

async function main() {
  const repo = process.env.REPO;
  const tree = process.env.TREE;
  if (!repo || !/^[0-9a-f]{40}$/.test(tree || '')) throw new Error('REPO and TREE are required');
  const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`], { encoding: 'utf8' }));
  const found = await findTrustedProof({
    tree,
    artifacts: api(`actions/artifacts?name=ci-full-verified-${tree}&per_page=20`).artifacts,
    run: id => api(`actions/runs/${id}`),
    treeOf: sha => api(`git/commits/${sha}`).tree.sha,
  });
  if (found !== null) console.log(found);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
