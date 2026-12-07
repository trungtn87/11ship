'use strict';

module.exports = {
  rootDir: '.',
  roots: ['<rootDir>/.test-dist/tests/integration'],
  testMatch: ['**/*.spec.js'],
  testEnvironment: 'node',
  globalSetup: '<rootDir>/.test-dist/tests/integration/support/global-setup.js',
  testTimeout: 60000,
  maxWorkers: 1,
};
