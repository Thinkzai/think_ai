import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ApiError, apiData } from '@/api/http';
import { CopilotFeedbackDashboard } from './CopilotFeedbackDashboard';

jest.mock('@/api/http', () => ({
  apiData: jest.fn(),
  ApiError: class extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } },
}));
const api = apiData as jest.Mock;
beforeEach(() => api.mockReset());
test('loads and displays aggregate feedback', async () => {
  api.mockResolvedValueOnce({ up: 3, down: 1, total: 4, positivePercent: 75 });
  render(<CopilotFeedbackDashboard />);
  await waitFor(() => expect(screen.getByText('75% positive')).toBeTruthy());
  expect(api).toHaveBeenCalledWith('/admin/copilot-analytics/feedback-summary');
});
test('does not show an error when feedback is disabled', async () => {
  api.mockRejectedValueOnce(new ApiError('Unavailable', 404));
  render(<CopilotFeedbackDashboard />);
  await waitFor(() => expect(api).toHaveBeenCalled());
  expect(screen.queryByText('Could not load Copilot feedback.')).toBeNull();
});
test('offers a retry after a server error', async () => {
  api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ up: 0, down: 0, total: 0, positivePercent: null });
  render(<CopilotFeedbackDashboard />);
  await waitFor(() => expect(screen.getByText('Could not load Copilot feedback.')).toBeTruthy());
  fireEvent.press(screen.getByText('Retry feedback'));
  await waitFor(() => expect(screen.getByText('No feedback received yet.')).toBeTruthy());
});
test('starts only one request when retry is pressed repeatedly', async () => {
  let finish!: (value: unknown) => void;
  api.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<CopilotFeedbackDashboard />);
  const retry = await screen.findByText('Retry feedback');
  fireEvent.press(retry);
  fireEvent.press(retry);
  expect(api).toHaveBeenCalledTimes(2);
  await act(async () => { finish({ up: 0, down: 0, total: 0, positivePercent: null }); });
  expect(screen.getByText('No feedback received yet.')).toBeTruthy();
});

test('ignores a pending request after the dashboard unmounts', async () => {
  let finish!: (value: unknown) => void;
  let finishNew!: (value: unknown) => void;
  api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  const view = render(<CopilotFeedbackDashboard />);
  view.unmount();
  render(<CopilotFeedbackDashboard />);
  await act(async () => { finish({ up: 3, down: 1, total: 4, positivePercent: 75 }); });
  expect(screen.queryByText('75% positive')).toBeNull();
  await act(async () => { finishNew({ up: 0, down: 0, total: 0, positivePercent: null }); });
  expect(screen.getByText('No feedback received yet.')).toBeTruthy();
});
