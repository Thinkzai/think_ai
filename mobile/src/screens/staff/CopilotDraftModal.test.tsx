import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { apiData, apiRequest } from '@/api/http';
import { CopilotDraftModal } from './CopilotDraftModal';

jest.mock('@/api/http', () => ({ apiData: jest.fn(), apiRequest: jest.fn() }));
const api = apiData as jest.Mock;

beforeEach(() => { api.mockReset(); });

test('requires a topic of at least 10 characters before generating', async () => {
  api.mockResolvedValueOnce([]);
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  await act(async () => {});
  fireEvent.changeText(screen.getByLabelText('Topic'), 'short');
  fireEvent.press(screen.getByText('Generate draft'));
  expect(screen.getByText('Enter a topic of at least 10 characters.')).toBeTruthy();
  expect(api).not.toHaveBeenCalledWith('/copilot/generate', expect.anything());
});

test('does not save generated content under a different topic or type', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Different topic');
  fireEvent.press(screen.getByText('Save private draft'));
  expect(screen.getByText('Restore the draft’s original topic and content type, or generate a new draft.')).toBeTruthy();
  expect(api).not.toHaveBeenCalledWith('/copilot/drafts', expect.objectContaining({ method: 'POST' }));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('OUTLINE'));
  fireEvent.press(screen.getByText('Save private draft'));
  expect(api).not.toHaveBeenCalledWith('/copilot/drafts', expect.objectContaining({ method: 'POST' }));
});

test('submits feedback for an identified generated draft', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft', responseId: 'response-1' });
  (apiRequest as jest.Mock).mockResolvedValueOnce({ success: true });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByText('Thumbs up')).toBeTruthy());
  fireEvent.press(screen.getByText('Thumbs up'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/copilot/feedback', { method: 'POST', body: { responseId: 'response-1', rating: 'up' } }));
});

test('generates, edits and saves a private AI draft', async () => {
  api.mockResolvedValueOnce([])
    .mockResolvedValueOnce({ aiDrafted: true, draft: { title: 'Draft' } })
    .mockResolvedValueOnce({ id: 1 })
    .mockResolvedValueOnce([{ id: 1, topic: 'Binary search trees', contentType: 'mcq', content: 'Edited' }]);
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'Edited');
  fireEvent.press(screen.getByText('Save private draft'));
  await waitFor(() => expect(screen.getByText('Saved as a private AI draft. It has not been published.')).toBeTruthy());
  expect(api).toHaveBeenCalledWith('/copilot/drafts', { method: 'POST', body: { topic: 'Binary search trees', contentType: 'mcq', content: 'Edited' } });
  expect(screen.getByText('Binary search trees (mcq)')).toBeTruthy();
});

test('shows a server failure without claiming the draft was saved', async () => {
  api.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Copilot unavailable'));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByText('Copilot unavailable')).toBeTruthy());
  expect(screen.queryByText('Save private draft')).toBeNull();
});

test('identifies a draft returned by the configured mock model as demo content', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Placeholder', metadata: { model: 'thinkz-mock-llm-v1' } });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByText('Demo response: this draft uses a mock AI model and may contain placeholder content.')).toBeTruthy());
});

test('explains that the existing edited draft remains after regeneration fails', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Original draft' }).mockRejectedValueOnce(new Error('Server is starting.'));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'My edited draft');
  fireEvent.press(screen.getByText('Regenerate draft'));
  fireEvent.press(screen.getByText('Replace edits and regenerate'));
  await waitFor(() => expect(screen.getByText('Server is starting. The previous draft is still shown; no new draft was generated.')).toBeTruthy());
  expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('My edited draft');
});

test('keeps raw model output available for review when structured parsing fails', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: null, raw: 'Review this draft' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('Review this draft'));
});

test('warns when a generated draft has no model metadata', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Unverified content' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByText('The model source of this draft is not recorded. It may contain demo content; review it before use.')).toBeTruthy());
});

test('reopens a saved private draft for editing and saving', async () => {
  api.mockResolvedValueOnce([{ id: 1, topic: 'Binary search trees', contentType: 'outline', content: 'Saved content' }])
    .mockResolvedValueOnce({ id: 2 }).mockResolvedValueOnce([]);
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  await waitFor(() => expect(screen.getByText('Binary search trees (outline)')).toBeTruthy());
  fireEvent.press(screen.getByText('Binary search trees (outline)'));
  expect(screen.getByText('The model source of this draft is not recorded. It may contain demo content; review it before use.')).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'Updated content');
  fireEvent.press(screen.getByText('Save private draft'));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/copilot/drafts', { method: 'POST', body: { topic: 'Binary search trees', contentType: 'outline', content: 'Updated content' } }));
  await waitFor(() => expect(screen.getByText('Saved as a private AI draft. It has not been published.')).toBeTruthy());
});

test('rejects an empty provider response instead of showing a draft', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: null, raw: ' ' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByText('The server returned an empty draft.')).toBeTruthy());
  expect(screen.queryByText('Save private draft')).toBeNull();
});

test('accepts a 10-character topic after trimming whitespace', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), '  1234567890  ');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/copilot/generate', { method: 'POST', body: { topic: '1234567890', contentType: 'mcq' } }));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
});

test('preserves an edited draft when saving fails', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft' }).mockRejectedValueOnce(new Error('Save failed'));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'Keep this edit');
  fireEvent.press(screen.getByText('Save private draft'));
  await waitFor(() => expect(screen.getByText('Save failed')).toBeTruthy());
  expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('Keep this edit');
  expect(screen.queryByText('Saved as a private AI draft. It has not been published.')).toBeNull();
});

test('does not allow edits or another generation while generation is pending', async () => {
  api.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(() => {}));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Generating draft')).toBeTruthy());
  expect(screen.getByLabelText('Topic').props.editable).toBe(false);
  fireEvent.press(screen.getByText('Generate draft'));
  expect(api.mock.calls.filter(([path]) => path === '/copilot/generate')).toHaveLength(1);
});

test('ignores rapid duplicate generation requests before the screen rerenders', async () => {
  api.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(() => {}));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  await act(async () => {});
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  const button = screen.getByText('Generate draft');
  act(() => { fireEvent.press(button); fireEvent.press(button); });
  expect(api.mock.calls.filter(([path]) => path === '/copilot/generate')).toHaveLength(1);
});

test('ignores rapid duplicate private draft saves before the screen rerenders', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft' }).mockImplementationOnce(() => new Promise(() => {}));
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  await act(async () => {});
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  const button = screen.getByText('Save private draft');
  act(() => { fireEvent.press(button); fireEvent.press(button); });
  expect(api.mock.calls.filter(([path, options]) => path === '/copilot/drafts' && options?.method === 'POST')).toHaveLength(1);
});

test('clears the saved confirmation when the draft is edited again', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Draft' }).mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce([]);
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.press(screen.getByText('Save private draft'));
  await waitFor(() => expect(screen.getByText('Saved as a private AI draft. It has not been published.')).toBeTruthy());
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft').props.editable).toBe(true));
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'Unsaved edit');
  expect(screen.queryByText('Saved as a private AI draft. It has not been published.')).toBeNull();
});

test('asks before replacing edited text with a saved draft', async () => {
  api.mockResolvedValueOnce([{ id: 1, topic: 'Saved topic', contentType: 'mcq', content: 'Saved text' }]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Generated text' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'My current edit');
  fireEvent.press(screen.getByText('Saved topic (mcq)'));
  expect(screen.getByText('Open saved draft and replace the current text?')).toBeTruthy();
  fireEvent.press(screen.getByText('Keep current text'));
  expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('My current edit');
  fireEvent.press(screen.getByText('Saved topic (mcq)'));
  fireEvent.press(screen.getByText('Open saved draft'));
  expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('Saved text');
});

test('keeps edits until regeneration is explicitly confirmed', async () => {
  api.mockResolvedValueOnce([]).mockResolvedValueOnce({ aiDrafted: true, draft: 'Original' }).mockResolvedValueOnce({ aiDrafted: true, draft: 'Replacement' });
  render(<CopilotDraftModal />);
  fireEvent.press(screen.getByText('Generate content with Copilot'));
  fireEvent.changeText(screen.getByLabelText('Topic'), 'Binary search trees');
  fireEvent.press(screen.getByText('Generate draft'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft')).toBeTruthy());
  fireEvent.changeText(screen.getByLabelText('Edit AI-generated draft'), 'My changes');
  fireEvent.press(screen.getByText('Regenerate draft'));
  fireEvent.press(screen.getByText('Keep edits'));
  expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('My changes');
  expect(api).toHaveBeenCalledTimes(2);
  fireEvent.press(screen.getByText('Regenerate draft'));
  fireEvent.press(screen.getByText('Replace edits and regenerate'));
  await waitFor(() => expect(screen.getByLabelText('Edit AI-generated draft').props.value).toBe('Replacement'));
});
