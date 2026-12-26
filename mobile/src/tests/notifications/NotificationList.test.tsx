import { act, fireEvent, screen } from '@testing-library/react-native';
import { apiRequest } from '@/api/http';
import { ForumNotificationsScreen } from '@/screens/forum/ForumNotificationsScreen';
import { createCommunityTestClient } from '@/tests/communityClientStub';
import { flushAllPendingWork, renderScreen } from '@/tests/helpers';

const mockRefresh = jest.fn();
jest.mock('@/api/http', () => ({ apiRequest: jest.fn(), API_BASE_URL: 'https://test.example/api' }));
jest.mock('@/hooks/useSession', () => ({ useSession: () => ({ userId: '7', token: 'token', isSignedIn: true }) }));
jest.mock('@/hooks/useForumRealtime', () => ({ useForumRealtime: () => undefined }));
jest.mock('@/features/notifications/NotificationCenter', () => ({ useNotificationCenter: () => ({ eventVersion: 0, refresh: mockRefresh }) }));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));

describe('notification list', () => {
  beforeEach(() => jest.clearAllMocks());
  it('loads later pages and marks the persistent list read', async () => {
    const first = { id: 1, message: 'First update', type: 'system', read: false, createdAt: '2026-01-01T00:00:00Z' };
    const second = { id: 2, message: 'Older update', type: 'system', read: false, createdAt: '2025-01-01T00:00:00Z' };
    (apiRequest as jest.Mock)
      .mockResolvedValueOnce({ data: [first], meta: { totalPages: 2 } })
      .mockResolvedValueOnce({ data: [second], meta: { totalPages: 2 } })
      .mockResolvedValue({ data: [{ ...first, read: true }], meta: { totalPages: 1 } });
    const client = createCommunityTestClient({ markAllCommunityNotificationsRead: jest.fn().mockResolvedValue({ marked: 2 }) });
    renderScreen(ForumNotificationsScreen, { name: 'ForumNotifications', client });
    await flushAllPendingWork();
    expect(screen.getByText('First update')).toBeTruthy();
    await act(async () => { screen.getByTestId('notification-list').props.onEndReached(); });
    await flushAllPendingWork();
    expect(screen.getByText('Older update')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByLabelText('Mark all notifications read')); });
    await flushAllPendingWork();
    expect(client.markAllCommunityNotificationsRead).toHaveBeenCalled();
    expect(mockRefresh).toHaveBeenCalled();
  });

  it('opens a course notification and marks it read', async () => {
    const row = { id: 3, message: 'Course update', type: 'system', read: false, link: '/courses/5', createdAt: '2026-01-01T00:00:00Z' };
    (apiRequest as jest.Mock).mockResolvedValue({ data: [row], meta: { totalPages: 1 } });
    const client = createCommunityTestClient({ markCommunityNotificationRead: jest.fn().mockResolvedValue({ ...row, id: '3', read: true }) });
    const { navigation } = renderScreen(ForumNotificationsScreen, { name: 'ForumNotifications', client });
    await flushAllPendingWork();
    fireEvent.press(screen.getByText('Open'));
    expect(navigation.navigate).toHaveBeenCalledWith('CourseDetail', { courseId: '5' });
    expect(client.markCommunityNotificationRead).toHaveBeenCalledWith('3');
  });
});
