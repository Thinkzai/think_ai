#!/usr/bin/env node
/**
 * `npm run demo`: starts Expo in local demo mode (see src/demo/demoMode.ts).
 * A demo learner is signed in, onboarding and role checks are skipped, and the
 * learning screens use the built-in mock data. Development bundles only.
 * Extra arguments are passed to `expo start`, e.g. `npm run demo -- --android`.
 */
const { spawn } = require('child_process');

const env = {
  ...process.env,
  EXPO_PUBLIC_DEMO_MODE: 'true',
  EXPO_PUBLIC_USE_MOCK_API: 'true',
  // Android emulator address of the backend on this computer.
  EXPO_PUBLIC_API_URL: process.env.DEMO_API_URL || 'http://10.0.2.2:5000/api',
};

const child = spawn('npx', ['expo', 'start', '--clear', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});
child.on('exit', (code) => process.exit(code ?? 0));
