import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { RecommendedNext } from '../../lms/screens/RecommendedNext';
import { request } from '../../lms/api';
jest.mock('../../lms/api', () => ({ request: jest.fn() }));
const mockRequest = jest.mocked(request);
const items = [1, 2, 3].map((id) => ({ lessonId: id, courseId: 7, title: 'Lesson ' + id, courseTitle: 'Python', reason: 'Continue this unfinished lesson.' }));
beforeEach(() => { mockRequest.mockReset(); mockRequest.mockResolvedValue(items); });
test('loads exactly three recommendations from the API', async () => {
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('Lesson 3');
  expect(mockRequest).toHaveBeenCalledWith('/copilot/recommendations', expect.objectContaining({ token: 'local-token' }));
  expect(view.getAllByText(/^Lesson \d$/)).toHaveLength(3);
});
test('Why this explains an item and can be closed', async () => {
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('Lesson 1');
  fireEvent.press(view.getByText('Why this? Lesson 1'));
  expect(view.getByText(items[0]!.reason)).toBeTruthy();
  fireEvent.press(view.getByText('Why this? Lesson 1'));
  expect(view.queryByText(items[0]!.reason)).toBeNull();
});
test('selecting a recommendation opens its course and lesson', async () => {
  const select = jest.fn();
  const view = render(<RecommendedNext token="local-token" onSelect={select} />);
  fireEvent.press(await view.findByText('Lesson 1'));
  expect(select).toHaveBeenCalledWith(7, 1);
});
test('no learning data shows an empty state', async () => {
  mockRequest.mockResolvedValue([]);
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('More learning activity is needed to suggest three lessons.');
});
test('fewer than three suggestions shows the empty state', async () => {
  mockRequest.mockResolvedValue(items.slice(0, 2));
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('More learning activity is needed to suggest three lessons.');
  expect(view.queryByText('Lesson 1')).toBeNull();
});
test('refresh regenerates recommendations', async () => {
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('Lesson 1');
  fireEvent.press(view.getByText('Refresh recommendations'));
  await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
});
test('API failure shows a retryable error', async () => {
  mockRequest.mockRejectedValue(new Error('Recommendations unavailable.'));
  const view = render(<RecommendedNext token="local-token" onSelect={jest.fn()} />);
  await view.findByText('Recommendations unavailable.');
  mockRequest.mockResolvedValue(items);
  fireEvent.press(view.getByText('Refresh recommendations'));
  await view.findByText('Lesson 1');
});
test('late response from a previous account is discarded', async () => {
  let resolve!: (value: typeof items) => void;
  mockRequest.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const view = render(<RecommendedNext token="old-token" onSelect={jest.fn()} />);
  mockRequest.mockResolvedValue([]);
  view.rerender(<RecommendedNext token="new-token" onSelect={jest.fn()} />);
  await view.findByText('More learning activity is needed to suggest three lessons.');
  await act(async () => { resolve(items); });
  expect(view.queryByText('Lesson 1')).toBeNull();
});

test('a feature-service identity error does not claim the verified account was deleted', async () => {
  mockRequest.mockRejectedValue(Object.assign(new Error('The signed-in account no longer exists'), { status: 403 }));
  const view = render(<RecommendedNext token="token" onSelect={jest.fn()} />);
  await view.findByText('Recommendations and study plan are unavailable. Contact support if this continues.');
  expect(view.queryByText('The signed-in account no longer exists')).toBeNull();
});
