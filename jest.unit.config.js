'use strict';

module.exports = {
  rootDir: '.',
  roots: ['<rootDir>/.test-dist/apps/backend/src', '<rootDir>/.test-dist/apps/admin-web/src'],
  testMatch: ['**/*.spec.js'],
  testEnvironment: 'node',
  clearMocks: true,
};
