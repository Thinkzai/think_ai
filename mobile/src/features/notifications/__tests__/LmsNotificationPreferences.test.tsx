import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { apiData } from '@/api/http';
import { LmsNotificationPreferences } from '../screens/LmsNotificationPreferences';

jest.mock('@/api/http', () => ({ apiData: jest.fn() }));
jest.mock('@/theme/ThemeProvider', () => ({ useTheme: () => ({ palette: {
  textPrimary: '#111', textSecondary: '#555', danger: '#c00', brand: '#60f', border: '#ddd', textOnBrand: '#fff', success: '#080',
} }) }));
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ addListener: jest.fn(), dispatch: jest.fn() }), useFocusEffect: () => undefined }));

const prefs = { inAppEnabled: true, emailEnabled: true, pushEnabled: true, smsEnabled: false,
  categories: { courseUpdates: true, forumReplies: true, paymentAlerts: true, systemAnnouncements: true, liveSessions: true } };
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

describe('LMS notification preferences', () => {
  it('loads and saves the backend channel and category settings', async () => {
    (apiData as jest.Mock).mockResolvedValueOnce(prefs).mockResolvedValueOnce({ ...prefs, emailEnabled: false });
    render(<LmsNotificationPreferences userId="7" />);
    await flush();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    fireEvent(screen.getByLabelText('Email'), 'valueChange', false);
    await act(async () => { fireEvent.press(screen.getByTestId('lms-preferences-save')); });
    await flush();
    expect(apiData).toHaveBeenCalledWith('/v1/users/7/notification-preferences', {
      method: 'PATCH', body: { ...prefs, emailEnabled: false },
    });
    expect(screen.getByText('Preferences saved.')).toBeTruthy();
  });
});
