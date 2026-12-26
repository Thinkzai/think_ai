import { act, fireEvent, render } from '@testing-library/react-native';
import { CodeHint } from '../../lms/screens/CodeHint';
import { LmsApiError, request } from '../../lms/api';

jest.mock('../../lms/api', () => {
  class LmsApiError extends Error {
    status: number;
    code: string;
    constructor(message: string, status: number, code: string) { super(message); this.status = status; this.code = code; }
  }
  return { LmsApiError, request: jest.fn() };
});
const mockRequest = jest.mocked(request);
const props = { code: 'print(x)', language: 'python' as const, errorOutput: 'NameError', question: 'Print a number', online: true, token: 'local-token' };

beforeEach(() => mockRequest.mockReset());
test.each(['python', 'javascript', 'java', 'cpp'] as const)('Get Hint supports %s', async (language) => {
  mockRequest.mockResolvedValue({ hint: 'Check where the variable is defined.' });
  const view = render(<CodeHint {...props} language={language} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Check where the variable is defined.');
  expect(view.getByText('AI-generated hint')).toBeTruthy();
  expect(mockRequest).toHaveBeenCalledWith('/copilot/hint', expect.objectContaining({
    body: expect.objectContaining({ language, codeSnippet: 'print(x)', errorOutput: 'NameError', questionContext: 'Print a number' }),
  }));
});
test('disables hints after five requests and retains one session ID', async () => {
  mockRequest.mockResolvedValue({ hint: 'Review the variable.' });
  const view = render(<CodeHint {...props} />);
  for (let i = 1; i <= 5; i++) {
    fireEvent.press(view.getByText('Get Hint'));
    await view.findByText(i + '/5 hints used in this session');
    await view.findByText('Review the variable.');
  }
  expect(view.getByText('Hint limit reached for this session.')).toBeTruthy();
  fireEvent.press(view.getByText('Get Hint'));
  expect(mockRequest).toHaveBeenCalledTimes(5);
  const ids = mockRequest.mock.calls.map((call) => (call[1]?.body as { sessionId: string }).sessionId);
  expect(new Set(ids).size).toBe(1);
});
test('a server rate limit disables further requests', async () => {
  mockRequest.mockRejectedValue(new LmsApiError('Please wait.', 429, 'RATE_LIMITED'));
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Please wait.');
  expect(view.getByText('5/5 hints used in this session')).toBeTruthy();
});
test('shows request errors without inventing a hint', async () => {
  mockRequest.mockRejectedValue(new Error('Copilot unavailable.'));
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Copilot unavailable.');
  expect(view.queryByText('AI-generated hint')).toBeNull();
});
test('offline and empty code cannot send requests', () => {
  const view = render(<CodeHint {...props} online={false} />);
  fireEvent.press(view.getByText('Get Hint'));
  view.rerender(<CodeHint {...props} code=" " />);
  fireEvent.press(view.getByText('Get Hint'));
  expect(mockRequest).not.toHaveBeenCalled();
});
test('a response for old code is discarded', async () => {
  let finish!: (value: { hint: string }) => void;
  mockRequest.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  view.rerender(<CodeHint {...props} code="print(2)" />);
  await act(async () => { finish({ hint: 'Old code hint' }); });
  expect(view.queryByText('Getting hint...')).toBeNull();
  expect(view.queryByText('Old code hint')).toBeNull();
});

test.each([400, 401, 403])('HTTP %i rejection does not consume a hint', async status => {
  mockRequest.mockRejectedValue(new LmsApiError('Request rejected.', status, 'VALIDATION_ERROR'));
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Request rejected.');
  expect(view.getByText('0/5 hints used in this session')).toBeTruthy();
});

test('uses the server session counter when a hint response provides it', async () => {
  mockRequest.mockResolvedValue({ hint: 'Check your variable.', hintsUsed: 4 });
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Check your variable.');
  expect(view.getByText('4/5 hints used in this session')).toBeTruthy();
});


test('rates a hint using the numeric API contract', async () => {
  mockRequest.mockResolvedValueOnce({ hint: 'Check the variable.', responseId: 'response-123' }).mockResolvedValueOnce({});
  const view = render(<CodeHint {...props} />);
  fireEvent.press(view.getByText('Get Hint'));
  await view.findByText('Check the variable.');
  fireEvent.press(view.getByText('Thumbs down'));
  await view.findByText('Thank you for your feedback.');
  expect(mockRequest).toHaveBeenCalledWith('/copilot/feedback', expect.objectContaining({
    requireCurrentSession: true, body: { responseId: 'response-123', rating: -1 },
  }));
});
