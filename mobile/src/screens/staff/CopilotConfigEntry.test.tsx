import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { apiRequest } from '@/api/http';
import { allowsAudience, routeAudience } from '@/lms/access';
import { CopilotConfigEntry } from './CopilotConfigEntry';

jest.mock('@/api/http', () => ({ apiRequest: jest.fn() }));
jest.mock('@/components/common/AppButton', () => {
  const { Button } = require('react-native');
  return { AppButton: ({ title, onPress }: { title: string; onPress: () => void }) => <Button title={title} onPress={onPress} /> };
});
const api = apiRequest as jest.Mock;
beforeEach(() => api.mockReset());

test('shows the entry only when the authenticated endpoint is available', async () => {
  api.mockResolvedValueOnce({ success: true, active: false });
  const open = jest.fn(); render(<CopilotConfigEntry onOpen={open} />);
  await waitFor(() => expect(screen.getByText('Copilot settings')).toBeTruthy());
  fireEvent.press(screen.getByText('Copilot settings')); expect(open).toHaveBeenCalledTimes(1);
});
test('hides the entry when the endpoint is unavailable', async () => {
  api.mockRejectedValueOnce(new Error('not available'));
  render(<CopilotConfigEntry onOpen={jest.fn()} />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText('Copilot settings')).toBeNull();
});
test('the configuration route requires admin access', () => {
  expect(routeAudience.CopilotConfig).toBe('admin');
  expect(allowsAudience('admin', 'Learner')).toBe(false);
  expect(allowsAudience('admin', 'TA')).toBe(false);
  expect(allowsAudience('admin', 'Admin')).toBe(true);
});
