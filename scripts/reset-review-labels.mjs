#!/usr/bin/env node

import { resetReviewLabels } from './progress/review.mjs';

try {
  const { removed } = await resetReviewLabels({
    repo: process.env.GITHUB_REPOSITORY,
    prNumber: process.env.PR_NUMBER,
    token: process.env.GITHUB_TOKEN,
    apiBase: process.env.GITHUB_API_URL || 'https://api.github.com',
  });
  console.log(removed.length ? `removed ${removed.join(', ')} from PR #${process.env.PR_NUMBER}` : `no review labels on PR #${process.env.PR_NUMBER}`);
} catch (error) {
  console.error(`reset review labels failed: ${error.message}`);
  process.exit(1);
}
