import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { NotificationPreferencesScreen } from '../screens/NotificationPreferencesScreen';
import { registerPushNotificationsWithStatus } from '../pushRegistration';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ addListener: jest.fn(() => jest.fn()), dispatch: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('../hooks/useNotificationPreferences', () => ({
  useNotificationPreferences: () => ({
    prefs: jest.requireActual('../constants').DEFAULT_PREFS,
    loading: false, saving: false, hasUnsavedChanges: false,
    setGroupChannel: jest.fn(), save: jest.fn(),
  }),
}));
jest.mock('../pushRegistration', () => ({ registerPushNotificationsWithStatus: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

test.each([
  ['registered', 'This device is registered. A test notification is still needed to confirm delivery.'],
  ['unsupported', 'Remote notifications need a development or standalone build on a physical device.'],
  ['permission-denied', 'Notifications are off. Allow them in your device settings and try again.'],
  ['failed', 'Could not register this device. Check your connection and push setup, then try again.'],
])('shows an actionable result when registration is %s', async (status, message) => {
  (registerPushNotificationsWithStatus as jest.Mock).mockResolvedValue({ status });
  render(<NotificationPreferencesScreen />);
  fireEvent.press(screen.getByRole('button', { name: 'Enable device notifications' }));
  await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
});
