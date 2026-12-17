import AsyncStorage from '@react-native-async-storage/async-storage';
import { getSession } from '@/api/session';
import { request } from '@/lms/api';
import { flushAllPendingWork } from '@/tests/helpers';
import { activateWishlist, addToWishlist, getWishlistIds, __resetWishlistForTests } from './wishlistStore';

jest.mock('@/api/session', () => ({ getSession: jest.fn() }));
jest.mock('@/lms/api', () => ({ request: jest.fn() }));

beforeEach(async () => {
  __resetWishlistForTests();
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('keeps prior local saves and binds server sync to the matching account', async () => {
  await AsyncStorage.setItem('thinkz_wishlist_v2:11', JSON.stringify(['1']));
  jest.mocked(getSession).mockReturnValue({ userId: '11', token: 'token-11', isSignedIn: true });
  jest.mocked(request).mockResolvedValue(['2']);
  await activateWishlist('11');
  expect(getWishlistIds('11')).toEqual(['1', '2']);
  await flushAllPendingWork();
  expect(request).toHaveBeenCalledWith('/wishlist', expect.objectContaining({ token: 'token-11', requireCurrentSession: true }));
  expect(request).toHaveBeenCalledWith('/wishlist', expect.objectContaining({ method: 'PUT', body: { courseIds: ['1', '2'] } }));
});

test('does not read or write another account using the active token', async () => {
  jest.mocked(getSession).mockReturnValue({ userId: '22', token: 'token-22', isSignedIn: true });
  await activateWishlist('11');
  addToWishlist('1', '11');
  await flushAllPendingWork();
  expect(request).not.toHaveBeenCalled();
});

test('a late server response does not replace a newer local save', async () => {
  jest.mocked(getSession).mockReturnValue({ userId: '11', token: 'token-11', isSignedIn: true });
  let finish!: (value: string[]) => void;
  jest.mocked(request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const loading = activateWishlist('11');
  await flushAllPendingWork();
  addToWishlist('1', '11');
  finish(['2']);
  await loading;
  expect(getWishlistIds('11')).toEqual(['1']);
});
