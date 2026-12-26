import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { apiRequest } from '@/api/http';
import { CopilotConfigScreen } from './CopilotConfigScreen';

jest.mock('@/api/http', () => ({ apiRequest: jest.fn() }));
jest.mock('@/lms/ui', () => {
  const { Text, View } = require('react-native');
  return { Screen: ({ children }: any) => <View>{children}</View>, Card: ({ children }: any) => <View>{children}</View>, Message: ({ text }: any) => <Text>{text}</Text> };
});
jest.mock('./CopilotConfigForm', () => {
  const { Button } = require('react-native');
  return { CopilotConfigForm: ({ initial, onSave }: any) => <Button title="Save test" onPress={() => onSave(initial)} /> };
});
const api = apiRequest as jest.Mock;
const settings = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'model-a', cacheTtlSeconds: 3600 };
beforeEach(() => api.mockReset());
test('loads configuration and clearly shows inactive status', async () => {
  api.mockResolvedValueOnce({ success: true, settings, active: false });
  render(<CopilotConfigScreen />);
  await waitFor(() => expect(screen.getByText('Saved settings are not active yet.')).toBeTruthy());
  expect(api).toHaveBeenCalledWith('/admin/copilot-config');
});
test('sends settings to the API and reports the returned activation status', async () => {
  api.mockResolvedValueOnce({ success: true, settings, active: false }).mockResolvedValueOnce({ success: true, settings, active: true });
  render(<CopilotConfigScreen />);
  await waitFor(() => expect(screen.getByText('Save test')).toBeTruthy());
  fireEvent.press(screen.getByText('Save test'));
  await waitFor(() => expect(screen.getByText('Settings are active on this server. Other servers may take up to 30 seconds to update.')).toBeTruthy());
  expect(api).toHaveBeenLastCalledWith('/admin/copilot-config', { method: 'PATCH', body: settings });
});
test('offers a retry after a loading failure', async () => {
  api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true, settings, active: false });
  render(<CopilotConfigScreen />);
  await waitFor(() => expect(screen.getByText('Could not load Copilot settings.')).toBeTruthy());
  fireEvent.press(screen.getByText('Retry'));
  await waitFor(() => expect(screen.getByText('Saved settings are not active yet.')).toBeTruthy());
});
test('allows the first configuration to be entered when none exists', async () => {
  api.mockResolvedValueOnce({ success: true, settings: null, active: false });
  render(<CopilotConfigScreen />);
  await waitFor(() => expect(screen.getByText('No configuration has been saved yet. Enter the initial settings below.')).toBeTruthy());
  expect(screen.getByText('Save test')).toBeTruthy();
});
