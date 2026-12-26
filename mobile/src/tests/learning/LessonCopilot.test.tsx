import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { LessonCopilot } from '../../lms/screens/LessonCopilot';
import { storageKey } from '../../lms/storage';
import * as lmsApi from '../../lms/api';

const mockHandlers = new Map<string, (payload?: any) => void>();
const mockEmit = jest.fn();
jest.mock('socket.io-client', () => ({
  io: () => ({
    once: (name: string, handler: (payload?: any) => void) => mockHandlers.set(name, handler),
    on: (name: string, handler: (payload?: any) => void) => mockHandlers.set(name, handler),
    connect: () => mockHandlers.get('connect')?.(),
    disconnect: () => mockHandlers.get('disconnect')?.(),
  emit: (...args: unknown[]) => mockEmit(...args),
  }),
}));
jest.mock('../../api/http', () => ({ API_BASE_URL: 'https://example.test/api' }));
jest.mock('../../api/session', () => {
  const session = { userId: 'learner-1', token: 'local-token' };
  return { getSession: () => session, restoreSession: async () => session, subscribeToSession: () => () => {} };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  mockHandlers.clear();
  mockEmit.mockClear();
});

test('opens and closes the lesson chat', async () => {
  const view = render(<LessonCopilot lessonId={10} getPosition={() => undefined} />);
  fireEvent.press(view.getByText('Ask Copilot'));
  await view.findByLabelText('Question for Copilot');
  fireEvent.press(view.getByText('Close'));
  expect(view.queryByLabelText('Question for Copilot')).toBeNull();
});

test('video summary suggestion sends the current lesson without requiring a pasted transcript', async () => {
  const view = render(<LessonCopilot lessonId={10} getPosition={() => 43} />);
  fireEvent.press(view.getByText('Ask Copilot'));
  fireEvent.press(view.getByText('Summarize this video'));
  expect(view.getByDisplayValue("Summarize this video's key points using its lesson transcript.")).toBeTruthy();
  await waitFor(() => {
    fireEvent.press(view.getByText('Send'));
    expect(mockEmit).toHaveBeenCalledWith('copilot:ask', expect.objectContaining({
      lessonId: 10, videoTimestamp: 43, contextType: 'lesson',
      question: "Summarize this video's key points using its lesson transcript.",
    }));
  });
});

async function ask() {
  const view = render(<LessonCopilot lessonId={10} getPosition={() => 43} />);
  fireEvent.press(view.getByText('Ask Copilot'));
  fireEvent.changeText(view.getByLabelText('Question for Copilot'), 'Explain this part');
  await waitFor(() => {
    fireEvent.press(view.getByText('Send'));
    expect(mockEmit).toHaveBeenCalledTimes(1);
  });
  const [event, payload] = mockEmit.mock.calls[0];
  expect(event).toBe('copilot:ask');
  expect(payload).toMatchObject({ lessonId: 10, videoTimestamp: 43, question: 'Explain this part' });
  return { view, sessionId: payload.sessionId };
}

test('shows loading and streams the answer into the conversation', async () => {
  const { view, sessionId } = await ask();
  expect(view.getByLabelText('Copilot is answering')).toBeTruthy();
  act(() => mockHandlers.get('copilot:stream')?.({ sessionId, token: 'Hello' }));
  expect(view.getByText('Hello')).toBeTruthy();
  act(() => mockHandlers.get('copilot:stream')?.({ sessionId, isComplete: true }));
  expect(view.queryByLabelText('Copilot is answering')).toBeNull();
});

test('shows the error and restores the question for retry', async () => {
  const { view, sessionId } = await ask();
  act(() => mockHandlers.get('copilot:error')?.({ sessionId, message: 'Copilot is unavailable.' }));
  expect(view.getByText('Copilot is unavailable.')).toBeTruthy();
  expect(view.getByDisplayValue('Explain this part')).toBeTruthy();
});

const savedKey = storageKey('learner-1', 'copilot:history:10');
const pending = { id: 'queued-1', question: 'Offline question', videoTimestamp: 15 };

async function offlineChat() {
  const view = render(<LessonCopilot lessonId={10} getPosition={() => 15} online={false} />);
  fireEvent.press(view.getByText('Ask Copilot (offline)'));
  await view.findByLabelText('Question for Copilot');
  return view;
}

test('shows offline state and does not connect', async () => {
  const view = await offlineChat();
  expect(view.getByText('Queue question')).toBeTruthy();
  expect(mockEmit).not.toHaveBeenCalled();
});

test('loads cached answers with their saved timestamp', async () => {
  await AsyncStorage.setItem(savedKey, JSON.stringify([{ question: 'Earlier', answer: 'Saved answer', answeredAt: '2026-12-02T10:00:00Z' }]));
  const view = await offlineChat();
  await view.findByText('Saved answer');
  expect(view.getByText('Saved ' + new Date('2026-12-02T10:00:00Z').toLocaleString())).toBeTruthy();
});

test('only displays the last ten cached answers', async () => {
  await AsyncStorage.setItem(savedKey, JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ question: 'Q' + i, answer: 'Answer ' + i }))));
  const view = await offlineChat();
  await view.findByText('Answer 11');
  expect(view.queryByText('Answer 1')).toBeNull();
  expect(view.getByText('Answer 2')).toBeTruthy();
});

test('queues a question locally without calling the server', async () => {
  const view = await offlineChat();
  fireEvent.changeText(view.getByLabelText('Question for Copilot'), pending.question);
  await waitFor(() => {
    fireEvent.press(view.getByText('Queue question'));
    expect(view.getByText('1 queued for sync')).toBeTruthy();
  });
  expect(mockEmit).not.toHaveBeenCalled();
  expect(JSON.parse((await AsyncStorage.getItem(savedKey + ':queue'))!)[0]).toMatchObject({
    question: pending.question, videoTimestamp: 15,
  });
});

test('restores pending questions after mounting again', async () => {
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([pending]));
  const first = await offlineChat();
  await first.findByText('1 queued for sync');
  first.unmount();
  const second = await offlineChat();
  await second.findByText('1 queued for sync');
});

test('reconnect attempts to replay the same server session', async () => {
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([pending]));
  const view = await offlineChat();
  await view.findByText('1 queued for sync');
  view.rerender(<LessonCopilot lessonId={10} getPosition={() => undefined} online />);
  await waitFor(() => expect(mockEmit).toHaveBeenCalledWith('copilot:resume', { sessionId: pending.id, lastSeq: 0 }, expect.any(Function)));
});

test('submits the stored question when the server has no matching session', async () => {
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([pending]));
  render(<LessonCopilot lessonId={10} getPosition={() => undefined} />);
  await waitFor(() => expect(mockEmit).toHaveBeenCalled());
  mockEmit.mock.calls[0][2]({ ok: false, code: 'SESSION_NOT_FOUND' });
  expect(mockEmit).toHaveBeenLastCalledWith('copilot:ask', expect.objectContaining({
    question: pending.question, videoTimestamp: 15, sessionId: pending.id,
  }));
});

test('server replay saves the answer and clears the synced entry', async () => {
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([pending]));
  render(<LessonCopilot lessonId={10} getPosition={() => undefined} />);
  await waitFor(() => expect(mockEmit).toHaveBeenCalled());
  await act(async () => {
    mockHandlers.get('copilot:stream')?.({ sessionId: pending.id, token: 'Server answer' });
    mockHandlers.get('copilot:stream')?.({ sessionId: pending.id, isComplete: true });
  });
  expect(JSON.parse((await AsyncStorage.getItem(savedKey))!)[0]).toMatchObject({ answer: 'Server answer', id: pending.id });
  expect(JSON.parse((await AsyncStorage.getItem(savedKey + ':queue'))!)).toEqual([]);
});


test('corrupt history cannot discard valid queued questions', async () => {
  await AsyncStorage.setItem(savedKey, '{broken');
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([pending]));
  const view = await offlineChat();
  await view.findByText('1 queued for sync');
});

test('malformed cached rows and queued requests are ignored without crashing', async () => {
  await AsyncStorage.setItem(savedKey, JSON.stringify([null, {question: 'bad', answer: 4}, {question: 'Good', answer: 'Valid answer'}]));
  await AsyncStorage.setItem(savedKey + ':queue', JSON.stringify([null, {id: 'bad', question: 3}, {...pending, videoTimestamp: -1}, pending]));
  const view = await offlineChat();
  await view.findByText('Valid answer');
  await view.findByText('1 queued for sync');
});


test('submits a numeric thumbs-up for a completed server response', async () => {
  const submit = jest.spyOn(lmsApi, 'request').mockResolvedValue({});
  const { view, sessionId } = await ask();
  act(() => mockHandlers.get('copilot:stream')?.({ sessionId, token: 'Helpful answer' }));
  act(() => mockHandlers.get('copilot:stream')?.({ sessionId, isComplete: true, responseId: 'response-123' }));
  fireEvent.press(view.getByText('Thumbs up'));
  await waitFor(() => expect(submit).toHaveBeenCalledWith('/copilot/feedback', expect.objectContaining({
    requireCurrentSession: true, body: { responseId: 'response-123', rating: 1 },
  })));
  await view.findByText('Thank you for your feedback.');
  submit.mockRestore();
});
