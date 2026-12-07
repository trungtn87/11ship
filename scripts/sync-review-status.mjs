#!/usr/bin/env node

import { syncReviewStatus } from './progress/review.mjs';

try {
  const result = await syncReviewStatus({
    repo: process.env.GITHUB_REPOSITORY,
    prNumber: process.env.PR_NUMBER,
    eventHeadSha: process.env.EVENT_HEAD_SHA,
    token: process.env.GITHUB_TOKEN,
    apiBase: process.env.GITHUB_API_URL || 'https://api.github.com',
  });
  const sha = String(result.sha).slice(0, 7);
  console.log(result.written ? `review status ${result.state} written on ${sha} for PR #${process.env.PR_NUMBER}` : `review status not written for PR #${process.env.PR_NUMBER} (${result.skipped}; head ${sha})`);
} catch (error) {
  console.error(`sync review status failed: ${error.message}`);
  process.exit(1);
}
