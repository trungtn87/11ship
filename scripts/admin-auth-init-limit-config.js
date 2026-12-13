'use strict';

const { existsSync } = require('node:fs');
const path = require('node:path');

const cli = path.join(__dirname, '..', 'apps', 'backend', 'dist', 'admin', 'admin-auth', 'cli', 'admin-auth-cli.js');
if (!existsSync(cli)) {
  console.error('admin-auth:init-limit-config: the compiled application is missing. Run "npm run build" first.');
  process.exit(1);
}
require(cli)
  .runAdminAuthCli('init-limit-config', {
    env: process.env,
    stdin: process.stdin,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  })
  .then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error('admin-auth:init-limit-config: unexpected failure.');
      process.exitCode = 1;
    },
  );
