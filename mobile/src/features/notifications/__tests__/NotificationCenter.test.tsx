import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { apiData } from '@/api/http';
import { NotificationCenterProvider, useNotificationCenter } from '../NotificationCenter';

const mockHandlers: Record<string, (...args: any[]) => void> = {};
const mockDisconnect = jest.fn();
const mockClient = { fetchCommunityNotifications: jest.fn() };
let mockSession = { userId: '7', token: 'test-token', isSignedIn: true };
jest.mock('socket.io-client', () => ({ io: () => ({
  on: (name: string, handler: (...args: any[]) => void) => { mockHandlers[name] = handler; },
  removeAllListeners: jest.fn(), disconnect: mockDisconnect,
}) }));
jest.mock('@/api/http', () => ({ API_BASE_URL: 'https://test.example/api', apiData: jest.fn() }));
jest.mock('@/hooks/useApiClient', () => ({ useApiClient: () => mockClient }));
jest.mock('@/hooks/useSession', () => ({ useSession: () => mockSession }));
jest.mock('@/theme/ThemeProvider', () => ({ useTheme: () => ({ palette: { surface: '#fff', border: '#ddd', textPrimary: '#111' } }) }));

function Badge() {
  const { unreadCount, eventVersion } = useNotificationCenter();
  return <Text testID="badge">{String(unreadCount)}:{eventVersion}</Text>;
}

describe('NotificationCenterProvider', () => {
  beforeEach(() => { mockSession = { userId: '7', token: 'test-token', isSignedIn: true }; });
  it('loads the unread count and shows a real-time toast only once per event', async () => {
    (apiData as jest.Mock).mockResolvedValue({ unreadCount: 2 });
    const { unmount } = render(<NotificationCenterProvider><Badge /></NotificationCenterProvider>);
    await waitFor(() => expect(screen.getByTestId('badge')).toHaveTextContent('2:0'));
    act(() => mockHandlers['notification:new']?.({ id: 1, message: 'New reply' }));
    await waitFor(() => expect(screen.getByTestId('notification-toast')).toHaveTextContent('New reply'));
    expect(screen.getByTestId('badge')).toHaveTextContent('2:1');
    act(() => mockHandlers['notification:new']?.({ id: 1, message: 'New reply' }));
    expect(screen.getByTestId('badge')).toHaveTextContent('2:1');
    unmount();
    expect(mockDisconnect).toHaveBeenCalled();
  });

  it('does not display an old account’s late socket event after an account switch', async () => {
    (apiData as jest.Mock).mockResolvedValue({ unreadCount: 0 });
    const view = render(<NotificationCenterProvider><Badge /></NotificationCenterProvider>);
    await waitFor(() => expect(screen.getByTestId('badge')).toHaveTextContent('0:0'));
    const oldHandler = mockHandlers['notification:new'];
    mockSession = { userId: '8', token: 'second-token', isSignedIn: true };
    await act(async () => {
      view.rerender(<NotificationCenterProvider><Badge /></NotificationCenterProvider>);
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => oldHandler?.({ id: 100, message: 'Previous account message' }));
    expect(screen.queryByTestId('notification-toast')).toBeNull();
  });
});
