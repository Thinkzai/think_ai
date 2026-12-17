import { act, fireEvent, screen } from '@testing-library/react-native';
import { apiData, apiRequest } from '@/api/http';
import { bulkGradeSubmissions, getGradingQueue, gradeSubmission } from '@/api/staffApi';
import { flushAllPendingWork, renderWithProviders } from '@/tests/helpers';
import { GradingQueueScreen } from './GradingQueueScreen';
import { Alert, Platform } from 'react-native';

jest.mock('@/api/http', () => ({ ApiError: class extends Error {}, apiData: jest.fn(), apiRequest: jest.fn() }));
jest.mock('@/api/staffApi', () => ({ getGradingQueue: jest.fn(), gradeSubmission: jest.fn(), bulkGradeSubmissions: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

test('a blank score cannot be saved individually or as part of a batch', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: null, feedback: '', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  const alert = jest.spyOn(Alert, 'alert');
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('');
    fireEvent.press(screen.getByText('Save grade'));
    expect(screen.getByText('Enter a score between 0 and 10.')).toBeTruthy();
    expect(gradeSubmission).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('Learner'));
    fireEvent.press(screen.getByText('Save selected (1)'));
    expect(screen.getByText("Check Learner's score before batch saving.")).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
  } finally { alert.mockRestore(); }
});

test('an explicitly entered zero remains a valid grade', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: null, feedback: '', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (gradeSubmission as jest.Mock).mockResolvedValue({ ...row, score: 0 });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  fireEvent.changeText(screen.getByLabelText('Score for Learner'), '0');
  await act(async () => { fireEvent.press(screen.getByText('Save grade')); });
  expect(gradeSubmission).toHaveBeenCalledWith(21, 0, '', false);
});

test('keeps refresh and bulk save blocked until all individual saves finish', async () => {
  let finishFirst!: (value: unknown) => void; let finishSecond!: (value: unknown) => void;
  const first = { id: 21, learnerName: 'First', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [] };
  const second = { ...first, id: 22, learnerName: 'Second' };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([first, second]);
  (gradeSubmission as jest.Mock).mockReset()
    .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.press(screen.getByText('First'));
    const firstSave = screen.getAllByText('Save grade')[0]!;
    fireEvent.press(firstSave);
    fireEvent.press(firstSave);
    expect(gradeSubmission).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByText('Save selected (1)'));
    expect(alert).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('Save grade'));
    expect(gradeSubmission).toHaveBeenCalledTimes(2);
    await act(async () => { finishFirst(first); });
    fireEvent.press(screen.getByText('Refresh queue'));
    expect(getGradingQueue).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saving…')).toBeTruthy();
    await act(async () => { finishSecond(second); });
    fireEvent.press(screen.getByText('Refresh queue'));
    await flushAllPendingWork();
    expect(getGradingQueue).toHaveBeenCalledTimes(2);
  } finally { alert.mockRestore(); }
});

test('a pending individual save prevents a previously opened bulk confirmation', async () => {
  let finish!: (value: unknown) => void;
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([row]);
  (gradeSubmission as jest.Mock).mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.press(screen.getByText('Learner'));
    fireEvent.press(screen.getByText('Save selected (1)'));
    const confirm = alert.mock.calls[0]?.[2]?.find(button => button.text === 'Save grades');
    expect(confirm).toBeDefined();
    fireEvent.press(screen.getByText('Save grade'));
    await act(async () => { confirm?.onPress?.(); });
    expect(bulkGradeSubmissions).not.toHaveBeenCalled();
    await act(async () => { finish(row); });
  } finally { alert.mockRestore(); }
});

test('a pending save prevents a previously opened refresh confirmation', async () => {
  let finish!: (value: unknown) => void;
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([row]);
  (gradeSubmission as jest.Mock).mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.changeText(screen.getByLabelText('Score for Learner'), '8');
    fireEvent.press(screen.getByText('Refresh queue'));
    const confirm = alert.mock.calls[0]?.[2]?.find(button => button.text === 'Discard and refresh');
    expect(confirm).toBeDefined();
    fireEvent.press(screen.getByText('Save grade'));
    await act(async () => { confirm?.onPress?.(); });
    expect(getGradingQueue).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ...row, score: 8 }); });
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('8');
  } finally { alert.mockRestore(); }
});

test('keeps each submission protected while its own AI suggestion is pending', async () => {
  let finishFirst!: (value: { hint: string }) => void;
  let finishSecond!: (value: { hint: string }) => void;
  const answer = [{ code: 'return x', language: 'javascript', question: 'Return x' }];
  (getGradingQueue as jest.Mock).mockResolvedValue([
    { id: 21, learnerName: 'First', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: answer },
    { id: 22, learnerName: 'Second', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: answer },
  ]);
  (apiData as jest.Mock).mockReset()
    .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  const switches = screen.getAllByLabelText('AI feedback');
  fireEvent(switches[0]!, 'valueChange', true);
  fireEvent(switches[1]!, 'valueChange', true);
  await act(async () => { finishFirst({ hint: 'First suggestion' }); });
  const feedback = screen.getAllByPlaceholderText('Feedback for learner');
  expect(feedback[0]!.props.editable).toBe(true);
  expect(feedback[1]!.props.editable).toBe(false);
  fireEvent.press(screen.getAllByText('Save grade')[1]!);
  expect(gradeSubmission).not.toHaveBeenCalled();
  await act(async () => { finishSecond({ hint: 'Second suggestion' }); });
  expect(screen.getByLabelText('AI suggestion for Second').props.value).toBe('Second suggestion');
});

test('does not refresh the queue while an AI suggestion is pending', async () => {
  let finish!: (value: { hint: string }) => void;
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true);
  fireEvent.press(screen.getByText('Refresh queue'));
  expect(getGradingQueue).toHaveBeenCalledTimes(1);
  await act(async () => { finish({ hint: 'Review the return value.' }); });
  expect(screen.getByLabelText('AI suggestion for Learner').props.value).toBe('Review the return value.');
});

test('a pending suggestion prevents a previously opened refresh confirmation', async () => {
  let finish!: (value: { hint: string }) => void;
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([row]);
  (apiData as jest.Mock).mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.changeText(screen.getByLabelText('Score for Learner'), '8');
    fireEvent.press(screen.getByText('Refresh queue'));
    const confirm = alert.mock.calls[0]?.[2]?.find(button => button.text === 'Discard and refresh');
    expect(confirm).toBeDefined();
    fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true);
    await act(async () => { confirm?.onPress?.(); });
    expect(getGradingQueue).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ hint: 'Review your answer.' }); });
    expect(screen.getByLabelText('AI suggestion for Learner').props.value).toBe('Review your answer.');
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('8');
  } finally { alert.mockRestore(); }
});

test('blocks edits during a refresh and clears stale selection when it completes', async () => {
  let finish!: (value: unknown[]) => void;
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValueOnce([row]).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  fireEvent.press(screen.getByText('Learner'));
  expect(screen.getByText('Save selected (1)')).toBeTruthy();
  fireEvent.press(screen.getByText('Refresh queue'));
  expect(screen.getByLabelText('Score for Learner').props.editable).toBe(false);
  fireEvent.press(screen.getByText('Save grade'));
  expect(gradeSubmission).not.toHaveBeenCalled();
  await act(async () => { finish([row]); });
  expect(screen.getByText('Save selected (0)')).toBeTruthy();
  expect(screen.getByLabelText('Score for Learner').props.editable).toBe(true);
});

test('refresh asks before discarding unsaved score and feedback edits', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Saved feedback', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([row]);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.changeText(screen.getByLabelText('Score for Learner'), '8');
    fireEvent.changeText(screen.getByPlaceholderText('Feedback for learner'), 'Unsaved feedback');
    fireEvent.press(screen.getByText('Refresh queue'));
    expect(alert).toHaveBeenCalledWith('Discard unsaved changes?', expect.any(String), expect.any(Array));
    expect(getGradingQueue).toHaveBeenCalledTimes(1);
    const buttons = alert.mock.calls[0]?.[2];
    expect(buttons?.find(button => button.text === 'Keep editing')?.style).toBe('cancel');
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('8');
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Unsaved feedback');
    await act(async () => { buttons?.find(button => button.text === 'Discard and refresh')?.onPress?.(); });
    await flushAllPendingWork();
    expect(getGradingQueue).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('5');
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Saved feedback');
  } finally { alert.mockRestore(); }
});

test('failed refresh preserves edits even after discard was confirmed', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [] };
  (getGradingQueue as jest.Mock).mockReset().mockResolvedValueOnce([row]).mockRejectedValueOnce(new Error('offline'));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.changeText(screen.getByLabelText('Score for Learner'), '8');
    fireEvent.press(screen.getByText('Refresh queue'));
    const buttons = alert.mock.calls[0]?.[2];
    await act(async () => { buttons?.find(button => button.text === 'Discard and refresh')?.onPress?.(); });
    await flushAllPendingWork();
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('8');
    expect(screen.getByText('Could not load submissions.')).toBeTruthy();
  } finally { alert.mockRestore(); }
});

test('a TA reviews and edits AI feedback before saving it with the AI flag', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: 'Review the return value.' });
  (gradeSubmission as jest.Mock).mockResolvedValue({ ...row, aiAssisted: true });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  const feedback = screen.getByPlaceholderText('Feedback for learner');
  expect(feedback.props.value).toBe('');
  expect(screen.getByLabelText('AI suggestion for Learner').props.value).toBe('Review the return value.');
  fireEvent.changeText(screen.getByLabelText('AI suggestion for Learner'), 'Please review the return value.');
  fireEvent.press(screen.getByText('Apply AI feedback'));
  expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Please review the return value.');
  await act(async () => { fireEvent.press(screen.getByText('Save grade')); });
  await flushAllPendingWork();
  expect(gradeSubmission).toHaveBeenCalledWith(21, 5, 'Please review the return value.', true);
});

test('saving without applying an AI suggestion preserves manual feedback and its flag', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Manual feedback', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: 'AI suggestion' });
  (gradeSubmission as jest.Mock).mockResolvedValue({ ...row, aiAssisted: false });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  await act(async () => { fireEvent.press(screen.getByText('Save grade')); });
  expect(gradeSubmission).toHaveBeenCalledWith(21, 5, 'Manual feedback', false);
});

test('discarding an unapplied suggestion leaves manual feedback intact', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Manual feedback', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: 'AI suggestion' });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', false);
  expect(screen.queryByLabelText('AI suggestion for Learner')).toBeNull();
  expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Manual feedback');
});

test('web confirmation keeps or clears applied AI feedback when switching it off', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  const confirmDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'confirm');
  const confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  Object.defineProperty(globalThis, 'confirm', { configurable: true, value: confirm });
  try {
    const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Applied feedback', aiAssisted: true, codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
    (getGradingQueue as jest.Mock).mockResolvedValue([row]);
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', false);
    expect(screen.getByLabelText('AI feedback').props.value).toBe(true);
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Applied feedback');
    fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', false);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('AI feedback').props.value).toBe(false);
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('');
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
    if (confirmDescriptor) Object.defineProperty(globalThis, 'confirm', confirmDescriptor);
    else Reflect.deleteProperty(globalThis, 'confirm');
  }
});

test('native confirmation clears applied AI feedback only after approval', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Applied feedback', aiAssisted: true, codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  try {
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', false);
    expect(screen.getByLabelText('AI feedback').props.value).toBe(true);
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Applied feedback');
    const buttons = alert.mock.calls[0]?.[2];
    expect(buttons?.find(button => button.text === 'Cancel')?.style).toBe('cancel');
    fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', false);
    await act(async () => { buttons?.find(button => button.text === 'Clear feedback')?.onPress?.(); });
    expect(screen.getByLabelText('AI feedback').props.value).toBe(false);
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('');
    expect(gradeSubmission).not.toHaveBeenCalled();
  } finally { alert.mockRestore(); }
});

test('web refresh preserves unsaved edits on cancel and reloads only after confirmation', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  const confirmDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'confirm');
  const confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  Object.defineProperty(globalThis, 'confirm', { configurable: true, value: confirm });
  try {
    const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Saved feedback', codingAnswers: [] };
    (getGradingQueue as jest.Mock).mockReset().mockResolvedValue([row]);
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.changeText(screen.getByLabelText('Score for Learner'), '8');
    fireEvent.changeText(screen.getByPlaceholderText('Feedback for learner'), 'Unsaved feedback');
    fireEvent.press(screen.getByText('Refresh queue'));
    expect(getGradingQueue).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('8');
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Unsaved feedback');
    await act(async () => { fireEvent.press(screen.getByText('Refresh queue')); });
    await flushAllPendingWork();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(getGradingQueue).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Score for Learner').props.value).toBe('5');
    expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Saved feedback');
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
    if (confirmDescriptor) Object.defineProperty(globalThis, 'confirm', confirmDescriptor);
    else Reflect.deleteProperty(globalThis, 'confirm');
  }
});

test('web bulk grading saves only after confirmation', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  const confirmDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'confirm');
  const confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  Object.defineProperty(globalThis, 'confirm', { configurable: true, value: confirm });
  try {
    const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Feedback', codingAnswers: [] };
    (getGradingQueue as jest.Mock).mockResolvedValue([row]);
    (bulkGradeSubmissions as jest.Mock).mockResolvedValue([row]);
    renderWithProviders(<GradingQueueScreen />);
    await flushAllPendingWork();
    fireEvent.press(screen.getByText('Learner'));
    fireEvent.press(screen.getByText('Save selected (1)'));
    expect(bulkGradeSubmissions).not.toHaveBeenCalled();
    await act(async () => { fireEvent.press(screen.getByText('Save selected (1)')); });
    await flushAllPendingWork();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(bulkGradeSubmissions).toHaveBeenCalledWith([{ id: 21, score: 5, feedback: 'Feedback', aiAssisted: false }]);
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
    if (confirmDescriptor) Object.defineProperty(globalThis, 'confirm', confirmDescriptor);
    else Reflect.deleteProperty(globalThis, 'confirm');
  }
});

test('does not show AI grading controls for noncoding submissions', async () => {
  (getGradingQueue as jest.Mock).mockResolvedValue([{ id: 21, learnerName: 'Learner', assessmentTitle: 'Essay', totalMarks: 10, score: 5, feedback: '', codingAnswers: [] }]);
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  expect(screen.queryByLabelText('AI feedback')).toBeNull();
});

test('a failed suggestion request leaves existing feedback untouched', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Manual feedback', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockRejectedValue(new Error('AI unavailable'));
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  expect(screen.getByText('AI unavailable')).toBeTruthy();
  expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Manual feedback');
  expect(screen.queryByText('Apply AI feedback')).toBeNull();
});

test('rejects an empty suggestion returned by the server', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Manual feedback', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: '  ' });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  expect(screen.getByText('The AI suggestion was empty. Please try again.')).toBeTruthy();
  expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Manual feedback');
});

test('does not apply an empty edited AI suggestion', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: 'Manual feedback', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: 'AI suggestion' });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  fireEvent.changeText(screen.getByLabelText('AI suggestion for Learner'), '  ');
  fireEvent.press(screen.getByText('Apply AI feedback'));
  expect(screen.getByPlaceholderText('Feedback for learner').props.value).toBe('Manual feedback');
});

test('rates the AI suggestion using its response ID', async () => {
  const row = { id: 21, learnerName: 'Learner', assessmentTitle: 'Code', totalMarks: 10, score: 5, feedback: '', codingAnswers: [{ code: 'return x', language: 'javascript', question: 'Return x' }] };
  (getGradingQueue as jest.Mock).mockResolvedValue([row]);
  (apiData as jest.Mock).mockResolvedValue({ hint: 'Review the return value.', responseId: 'response-1' });
  (apiRequest as jest.Mock).mockResolvedValue({ success: true });
  renderWithProviders(<GradingQueueScreen />);
  await flushAllPendingWork();
  await act(async () => { fireEvent(screen.getByLabelText('AI feedback'), 'valueChange', true); });
  await flushAllPendingWork();
  await act(async () => { fireEvent.press(screen.getByText('Thumbs up')); });
  await flushAllPendingWork();
  expect(apiRequest).toHaveBeenCalledWith('/copilot/feedback', { method: 'POST', body: { responseId: 'response-1', rating: 'up' } });
});
