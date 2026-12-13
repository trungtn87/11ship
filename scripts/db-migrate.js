'use strict';

const { existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

if (process.env.APP_ENV !== 'test' && existsSync('.env')) {
  try {
    process.loadEnvFile('.env');
  } catch {
    console.error('db:migrate: could not read .env; continuing with the process environment.');
  }
}

if (process.env.APP_ENV === 'staging' || process.env.APP_ENV === 'production') {
  console.error('db:migrate: refused for APP_ENV=staging|production. Use "npm run db:migrate:remote" for remote databases.');
  process.exit(1);
}

if (!process.env.DATABASE_URL) {
  console.error('db:migrate: missing required environment variable: DATABASE_URL');
  process.exit(1);
}

const args = ['up', '--migrations-dir', 'database/migrations', ...process.argv.slice(2)];

const result = spawnSync('node-pg-migrate', args, {
  stdio: 'inherit',
  env: process.env,
  shell: process.platform === 'win32',
});

if (result.error) {
  console.error(`db:migrate: could not start node-pg-migrate (${result.error.code ?? 'UNKNOWN'}). Run it through "npm run db:migrate".`);
  process.exit(1);
}

process.exit(result.status ?? 1);
