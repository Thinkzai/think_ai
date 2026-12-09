import AsyncStorage from '@react-native-async-storage/async-storage';
import { readCredential, writeCredential } from '@/api/credentials';
import { __resetSessionForTests, getSession, restoreSession, signIn, signOut } from '@/api/session';

jest.mock('@/api/credentials', () => ({
  CredentialStorageError: class extends Error {},
  readCredential: jest.fn(),
  writeCredential: jest.fn(),
  deleteCredential: jest.fn(async () => {}),
}));

beforeEach(async () => {
  __resetSessionForTests();
  await AsyncStorage.clear();
  jest.clearAllMocks();
  jest.mocked(readCredential).mockReset().mockResolvedValue(null);
  jest.mocked(writeCredential).mockResolvedValue(undefined);
});

test('opening Copilot after sign-in returns the current token instead of the initial restore result', async () => {
  await restoreSession();
  await signIn('5', 'current-token');
  expect(await restoreSession()).toBe(getSession());
  expect(await restoreSession()).toMatchObject({ userId: '5', token: 'current-token' });
});

test('opening Copilot after account switch uses the new account token', async () => {
  await restoreSession();
  await signIn('5', 'first-token');
  await signIn('6', 'second-token');
  expect(await restoreSession()).toMatchObject({ userId: '6', token: 'second-token' });
});

test('cached restoration cannot resurrect a signed-out session', async () => {
  await restoreSession();
  await signIn('5', 'old-token');
  await signOut();
  expect(await restoreSession()).toMatchObject({ token: null, isSignedIn: false });
});

test('a slow restore cannot overwrite a completed sign-in', async () => {
  let finish!: (value: string | null) => void;
  jest.mocked(readCredential).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = restoreSession();
  await signIn('6', 'new-token');
  finish('5');
  expect(await pending).toMatchObject({ userId: '6', token: 'new-token' });
});

test('a slow restore cannot overwrite sign-out', async () => {
  let finish!: (value: string | null) => void;
  jest.mocked(readCredential).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = restoreSession();
  await signOut();
  finish('5');
  expect(await pending).toMatchObject({ token: null, isSignedIn: false });
});
