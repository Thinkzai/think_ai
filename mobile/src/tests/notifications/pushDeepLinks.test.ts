import { subscribeToNotificationDeepLinks } from '@/features/notifications/pushRegistration';

let mockListener: ((response: any) => void) | undefined;
let mockLast: any = null;
const mockRemove = jest.fn();
const mockClear = jest.fn(async () => undefined);
jest.mock('expo-constants', () => ({ appOwnership: 'standalone', expoConfig: { extra: {} } }));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  addNotificationResponseReceivedListener: (handler: (response: any) => void) => { mockListener = handler; return { remove: mockRemove }; },
  getLastNotificationResponseAsync: async () => mockLast,
  clearLastNotificationResponseAsync: () => mockClear(),
}));

const response = (url: string, identifier = 'one') => ({ actionIdentifier: 'tap', notification: { request: { identifier, content: { data: { url } } } } });
beforeEach(() => { mockListener = undefined; mockLast = null; jest.clearAllMocks(); });

test('delivers and clears a cold-start notification without duplicating a live event', async () => {
  mockLast = response('thinkz://forum/thread/thread-1');
  const onUrl = jest.fn();
  const unsubscribe = subscribeToNotificationDeepLinks(onUrl);
  mockListener?.(mockLast);
  await Promise.resolve(); await Promise.resolve();
  expect(onUrl).toHaveBeenCalledTimes(1);
  expect(onUrl).toHaveBeenCalledWith('thinkz://forum/thread/thread-1');
  expect(mockClear).toHaveBeenCalled();
  unsubscribe(); expect(mockRemove).toHaveBeenCalled();
});

test('normalizes a relative notification link and ignores a response after unsubscribe', async () => {
  const onUrl = jest.fn();
  const unsubscribe = subscribeToNotificationDeepLinks(onUrl);
  mockListener?.(response('/live/session-1'));
  expect(onUrl).toHaveBeenCalledWith('thinkz://live/session-1');
  unsubscribe();
  mockListener?.(response('thinkz://course/2', 'two'));
  expect(onUrl).toHaveBeenCalledTimes(1);
});
