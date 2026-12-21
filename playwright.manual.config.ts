import { defineConfig } from '@playwright/test';
import browserConfig from './playwright.config';
import { ROOT_TEST_IGNORE } from './playwright/root-spec-pattern.mjs';

export default defineConfig({
  ...browserConfig,
  // The specs the root project ignores, and only those (one list:
  // playwright/root-spec-pattern.mjs).
  testMatch: ROOT_TEST_IGNORE,
  testIgnore: [],
  // Manual review runs are interactive: keep serving the report on failure
  // rather than inheriting the gate's `open: 'never'` (cloudlands-fe#3392).
  // verify:changed never selects these specs.
  reporter: [['list'], ['html', { open: 'on-failure' }]],
});
