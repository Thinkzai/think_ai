import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { StudyPlan } from '@/lms/screens/StudyPlan';
import { request } from '@/lms/api';
jest.mock('@/lms/api', () => ({ request: jest.fn() }));
const mockRequest = jest.mocked(request);
const step = (title: string) => [{ lessonId: 10, courseId: 7, title, reason: 'Review weak assessment concepts.', position: 1 }];
const props = { userId: '5', token: 'token', onSelect: jest.fn() };
beforeEach(() => { jest.clearAllMocks(); mockRequest.mockResolvedValue(step('Before assessment')); });

test('returning to the screen fetches the plan again with updated assessment results', async () => {
  const view = render(<StudyPlan {...props} active />);
  await view.findByText('1. Before assessment');
  view.rerender(<StudyPlan {...props} active={false} />);
  mockRequest.mockResolvedValue(step('After assessment'));
  view.rerender(<StudyPlan {...props} active />);
  await view.findByText('1. After assessment');
  expect(mockRequest).toHaveBeenCalledTimes(2);
});

test('successful plans can be manually refreshed', async () => {
  const view = render(<StudyPlan {...props} />);
  await view.findByText('1. Before assessment');
  mockRequest.mockResolvedValue(step('Refreshed'));
  fireEvent.press(view.getByText('Refresh study plan'));
  await view.findByText('1. Refreshed');
});

test('blur cancels a stale response and focus starts a fresh request', async () => {
  let resolve!: (value: ReturnType<typeof step>) => void;
  mockRequest.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const view = render(<StudyPlan {...props} active />);
  view.rerender(<StudyPlan {...props} active={false} />);
  await act(async () => resolve(step('Stale plan')));
  expect(view.queryByText('1. Stale plan')).toBeNull();
  view.rerender(<StudyPlan {...props} active />);
  await view.findByText('1. Before assessment');
});

test('a failure preserves the specific error and supports retry', async () => {
  mockRequest.mockRejectedValueOnce(new Error('Copilot is not available on this server yet.'));
  const view = render(<StudyPlan {...props} />);
  await view.findByText('Copilot is not available on this server yet.');
  fireEvent.press(view.getByText('Refresh study plan'));
  await waitFor(() => expect(view.getByText('1. Before assessment')).toBeTruthy());
});


test('a feature-service identity error does not claim the verified account was deleted', async () => {
  mockRequest.mockRejectedValue(Object.assign(new Error('The signed-in account no longer exists'), { status: 403 }));
  const view = render(<StudyPlan {...props} />);
  await view.findByText('Recommendations and study plan are unavailable. Contact support if this continues.');
  expect(view.queryByText('The signed-in account no longer exists')).toBeNull();
});
