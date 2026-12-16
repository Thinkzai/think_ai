import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

const mockGetExpoPushTokenAsync = jest.fn(async () => ({ data: 'ExpoPushToken[device-1]' }));
const mockGetPermissionsAsync = jest.fn(async () => ({ status: 'granted' }));
const mockRequestPermissionsAsync = jest.fn(async () => ({ status: 'granted' }));
const mockSetNotificationChannelAsync = jest.fn(async () => undefined);
const mockApiData = jest.fn(async (_path?: unknown, _options?: unknown) => ({ id: 1 }));
const mockApiRequest = jest.fn(async (_path?: unknown, _options?: unknown) => ({
  success: true,
  data: { removed: 1 },
}));

jest.mock('expo-constants', () => ({
  appOwnership: 'standalone',
  expoConfig: { extra: {} },
  easConfig: { projectId: 'project-1' },
}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: () => mockGetPermissionsAsync(),
  requestPermissionsAsync: () => mockRequestPermissionsAsync(),
  setNotificationChannelAsync: mockSetNotificationChannelAsync,
  getExpoPushTokenAsync: () => mockGetExpoPushTokenAsync(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { DEFAULT: 3 },
}));
jest.mock('@/api/http', () => ({
  apiData: (path?: unknown, options?: unknown) => mockApiData(path, options),
  apiRequest: (path?: unknown, options?: unknown) => mockApiRequest(path, options),
}));

import {
  registerPushNotifications,
  registerPushNotificationsWithStatus,
  unregisterPushNotifications,
} from '@/features/notifications/pushRegistration';

beforeEach(() => {
  jest.clearAllMocks();
});

test('unregisterPushNotifications deletes the remembered device token', async () => {
  await registerPushNotifications();
  expect(await AsyncStorage.getItem('thinkz_push_token')).toBe('ExpoPushToken[device-1]');

  await expect(unregisterPushNotifications()).resolves.toBe(true);

  expect(mockApiRequest).toHaveBeenCalledWith('/notifications/device-token', {
    method: 'DELETE',
    body: { expoPushToken: 'ExpoPushToken[device-1]' },
  });
  expect(await AsyncStorage.getItem('thinkz_push_token')).toBeNull();
});

test('a failed revocation keeps the token for a later retry', async () => {
  await registerPushNotifications();
  mockApiRequest.mockRejectedValueOnce(new Error('offline'));

  await expect(unregisterPushNotifications()).resolves.toBe(false);

  expect(await AsyncStorage.getItem('thinkz_push_token')).toBe('ExpoPushToken[device-1]');
});

test('reports denied permission without registering a device', async () => {
  mockGetPermissionsAsync.mockResolvedValueOnce({ status: 'denied' });
  mockRequestPermissionsAsync.mockResolvedValueOnce({ status: 'denied' });
  await expect(registerPushNotificationsWithStatus()).resolves.toEqual({ status: 'permission-denied' });
  expect(mockApiData).not.toHaveBeenCalled();
});

test('creates the Android notification channel before requesting permission', async () => {
  const original = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  try {
    mockGetPermissionsAsync.mockResolvedValueOnce({ status: 'undetermined' });
    await expect(registerPushNotificationsWithStatus()).resolves.toEqual({ status: 'registered', token: 'ExpoPushToken[device-1]' });
    expect(mockSetNotificationChannelAsync).toHaveBeenCalled();
    expect(mockSetNotificationChannelAsync.mock.invocationCallOrder[0]).toBeLessThan(mockRequestPermissionsAsync.mock.invocationCallOrder[0]!);
  } finally {
    if (original) Object.defineProperty(Platform, 'OS', original);
  }
});

test('reports a backend registration failure and permits a later retry', async () => {
  mockApiData.mockRejectedValueOnce(new Error('offline'));
  await expect(registerPushNotificationsWithStatus()).resolves.toEqual({ status: 'failed' });
  await expect(registerPushNotificationsWithStatus()).resolves.toEqual({ status: 'registered', token: 'ExpoPushToken[device-1]' });
});

test('sign-out cancels registration still waiting for a device token', async () => {
  let resolveToken!: (value: { data: string }) => void;
  mockGetExpoPushTokenAsync.mockReturnValueOnce(new Promise(resolve => { resolveToken = resolve; }));
  const registering = registerPushNotificationsWithStatus();
  await waitFor(() => expect(mockGetExpoPushTokenAsync).toHaveBeenCalled());
  const signingOut = unregisterPushNotifications();
  resolveToken({ data: 'ExpoPushToken[device-1]' });
  await signingOut;
  expect(await registering).toEqual({ status: 'failed' });
  expect(mockApiData).not.toHaveBeenCalled();
});

test('sign-out revokes after an already-sent registration finishes', async () => {
  let completePut!: (value: { id: number }) => void;
  mockApiData.mockReturnValueOnce(new Promise(resolve => { completePut = resolve; }));
  const registering = registerPushNotificationsWithStatus();
  await waitFor(() => expect(mockApiData).toHaveBeenCalled());
  const signingOut = unregisterPushNotifications();
  expect(mockApiRequest).not.toHaveBeenCalled();
  completePut({ id: 1 });
  await expect(registering).resolves.toEqual({ status: 'failed' });
  await expect(signingOut).resolves.toBe(true);
  expect(mockApiRequest).toHaveBeenCalledWith('/notifications/device-token', {
    method: 'DELETE', body: { expoPushToken: 'ExpoPushToken[device-1]' },
  });
});
