import { createCommunityClient } from '@/api/communityClient';

jest.mock('@/api/session', () => ({
  restoreSession: jest.fn().mockResolvedValue(undefined),
  getSession: () => ({ userId: '7', token: 'test-token', isSignedIn: true }),
}));

describe('authenticated notification client', () => {
  afterEach(() => jest.restoreAllMocks());
  it('normalizes numeric notification IDs and uses the persistent mark-all endpoint', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: [{ id: 12, message: 'Hi', read: false }] }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: { marked: 1, unreadCount: 0 } }) } as Response);
    const client = createCommunityClient();
    const rows = await client.fetchCommunityNotifications();
    expect(rows[0]?.id).toBe('12');
    expect(rows[0]?.userId).toBe('7');
    await client.markAllCommunityNotificationsRead();
    expect(fetchSpy).toHaveBeenLastCalledWith(expect.stringContaining('/v1/notifications/read-all'), expect.objectContaining({ method: 'PATCH' }));
  });
});
