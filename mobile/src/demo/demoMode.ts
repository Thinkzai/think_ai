/**
 * Local demo mode: opens the app already signed in so every screen can be
 * shown on an emulator without a backend account.
 *
 * Enabled only when BOTH are true:
 *   - a development bundle (__DEV__), and
 *   - EXPO_PUBLIC_DEMO_MODE=true (see mobile/.env.demo).
 * Release builds always have __DEV__ === false, so this can never ship enabled.
 *
 * What it changes (and nothing else):
 *   - session.ts      restoreSession() returns DEMO_SESSION, nothing is persisted
 *   - LmsProvider     account access is DEMO_ACCOUNT, no /profile check
 *   - AccessGate      role checks are skipped so learner, staff and admin
 *                     screens all open
 *   - App.tsx         onboarding is skipped and DemoHome is the first screen
 */
import type { SessionState } from '@/api/session';

export const DEMO_MODE =
  typeof __DEV__ !== 'undefined' && __DEV__ && process.env.EXPO_PUBLIC_DEMO_MODE === 'true';

export const DEMO_ACCOUNT = {
  id: 9001,
  name: 'Demo Learner',
  email: 'demo.learner@thinkz.local',
  role: 'learner',
};

export const DEMO_SESSION: SessionState = {
  userId: String(DEMO_ACCOUNT.id),
  // Placeholder only: never a real JWT. Backend calls made with it return 401.
  token: 'demo-mode-token',
  isSignedIn: true,
  profile: {
    name: DEMO_ACCOUNT.name,
    email: DEMO_ACCOUNT.email,
    role: DEMO_ACCOUNT.role,
    createdAt: null,
  },
  persistenceError: null,
};
