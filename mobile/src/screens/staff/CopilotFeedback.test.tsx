import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CopilotFeedback } from './CopilotFeedback';
import { Platform, ToastAndroid } from 'react-native';

test('shows feedback buttons', () => {
  render(<CopilotFeedback responseId="response-1" onSubmit={jest.fn()} />);
  expect(screen.getByText('Thumbs up')).toBeTruthy(); expect(screen.getByText('Thumbs down')).toBeTruthy();
});
test('submits a positive rating and confirms', async () => {
  const submit = jest.fn().mockResolvedValue(undefined);
  render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Thank you for your feedback.')).toBeTruthy());
  expect(submit).toHaveBeenCalledWith({ responseId: 'response-1', rating: 'up' });
  expect(screen.queryByText('Thumbs up')).toBeNull();
});
test('shows an Android toast once after feedback is accepted', async () => {
  const original = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const toast = jest.spyOn(ToastAndroid, 'show').mockImplementation(() => undefined);
  try {
    const submit = jest.fn().mockResolvedValue(undefined);
    const view = render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
    fireEvent.press(screen.getByText('Thumbs up'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Thank you for your feedback.', ToastAndroid.SHORT));
    view.rerender(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
    expect(toast).toHaveBeenCalledTimes(1);
  } finally {
    toast.mockRestore();
    if (original) Object.defineProperty(Platform, 'OS', original);
  }
});
test('negative rating accepts an optional comment', async () => {
  const submit = jest.fn().mockResolvedValue(undefined);
  render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs down'));
  fireEvent.changeText(screen.getByLabelText('Optional feedback comment'), '  unclear  ');
  fireEvent.press(screen.getByText('Send feedback'));
  await waitFor(() => expect(submit).toHaveBeenCalledWith({ responseId: 'response-1', rating: 'down', comment: 'unclear' }));
});
test('negative feedback can be sent without a comment', async () => {
  const submit = jest.fn().mockResolvedValue(undefined);
  render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs down')); fireEvent.press(screen.getByText('Send feedback'));
  await waitFor(() => expect(submit).toHaveBeenCalledWith({ responseId: 'response-1', rating: 'down' }));
});
test('failed submission can be retried', async () => {
  const submit = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
  render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Could not send feedback. Please try again.')).toBeTruthy());
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Thank you for your feedback.')).toBeTruthy());
  expect(submit).toHaveBeenCalledTimes(2);
});
test('a retry after the server already saved feedback shows confirmation', async () => {
  const error = Object.assign(new Error('conflict'), { status: 409, payload: { code: 'FEEDBACK_ALREADY_SUBMITTED' } });
  render(<CopilotFeedback responseId="response-1" onSubmit={jest.fn().mockRejectedValue(error)} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Thank you for your feedback.')).toBeTruthy());
  expect(screen.queryByText('Could not send feedback. Please try again.')).toBeNull();
});
test('an unrelated conflict is treated as an error', async () => {
  const error = Object.assign(new Error('conflict'), { status: 409, payload: { code: 'OTHER_CONFLICT' } });
  render(<CopilotFeedback responseId="response-1" onSubmit={jest.fn().mockRejectedValue(error)} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Could not send feedback. Please try again.')).toBeTruthy());
});
test('prevents repeated submission while a request is pending', () => {
  const submit = jest.fn(() => new Promise<void>(() => {}));
  render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up')); fireEvent.press(screen.getByText('Thumbs up'));
  expect(submit).toHaveBeenCalledTimes(1);
});
test('does not submit without a response ID', () => {
  const submit = jest.fn(); render(<CopilotFeedback responseId="" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up')); expect(submit).not.toHaveBeenCalled();
});
test('a new response can receive feedback after the previous response was rated', async () => {
  const submit = jest.fn().mockResolvedValue(undefined);
  const view = render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(screen.getByText('Thank you for your feedback.')).toBeTruthy());
  view.rerender(<CopilotFeedback responseId="response-2" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(submit).toHaveBeenCalledWith({ responseId: 'response-2', rating: 'up' }));
});
test('an old submission cannot confirm a newer visit to the same response', async () => {
  let finishOld!: () => void; let finishNew!: () => void;
  const submit = jest.fn()
    .mockImplementationOnce(() => new Promise<void>(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise<void>(resolve => { finishNew = resolve; }));
  const view = render(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  view.rerender(<CopilotFeedback responseId="response-2" onSubmit={submit} />);
  view.rerender(<CopilotFeedback responseId="response-1" onSubmit={submit} />);
  fireEvent.press(screen.getByText('Thumbs up'));
  await act(async () => { finishOld(); });
  expect(screen.queryByText('Thank you for your feedback.')).toBeNull();
  fireEvent.press(screen.getByText('Thumbs up'));
  expect(submit).toHaveBeenCalledTimes(2);
  await act(async () => { finishNew(); });
  await waitFor(() => expect(screen.getByText('Thank you for your feedback.')).toBeTruthy());
});
