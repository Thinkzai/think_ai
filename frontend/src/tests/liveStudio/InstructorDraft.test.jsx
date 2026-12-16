import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import InstructorDraft from '../../components/copilot/InstructorDraft';
import api from '../../api/axios';

vi.mock('../../api/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }));
beforeEach(() => { vi.resetAllMocks(); api.get.mockResolvedValue({ data: { data: [] } }); });
function open() { render(<InstructorDraft />); fireEvent.click(screen.getByRole('button', { name: 'Generate content with Copilot' })); }

it('validates topic length before sending', async () => {
  open();
  await act(async () => {});
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'short' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  expect(screen.getByRole('alert')).toHaveTextContent('at least 10 characters');
  expect(api.post).not.toHaveBeenCalled();
});

it('generates, edits and saves privately', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'First draft' } } }).mockResolvedValueOnce({ data: { data: { id: 1 } } });
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  const editor = await screen.findByLabelText('AI-generated draft — review and edit');
  fireEvent.change(editor, { target: { value: 'Edited draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save private draft' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Saved as a private draft');
  expect(api.post).toHaveBeenLastCalledWith('/copilot/drafts', { topic: 'Binary search trees', contentType: 'mcq', content: 'Edited draft' });
});

it('warns when a generated draft has no recorded model source', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Draft without model metadata' } } });
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  expect(await screen.findByText(/model source of this draft is not recorded/i)).toBeInTheDocument();
});

it('warns when reopening a saved draft without recorded model source', async () => {
  api.get.mockResolvedValue({ data: { data: [{ id: 7, topic: 'Binary search trees', contentType: 'mcq', content: 'Saved draft' }] } });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Binary search trees (mcq)' }));
  expect(screen.getByText(/model source of this draft is not recorded/i)).toBeInTheDocument();
  expect(screen.getByLabelText('AI-generated draft — review and edit')).toHaveValue('Saved draft');
});

it('keeps an edited draft when regeneration fails', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'First draft' } } }).mockRejectedValueOnce(new Error('Server unavailable'));
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  fireEvent.change(await screen.findByLabelText('AI-generated draft — review and edit'), { target: { value: 'My edit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate draft' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace edits and regenerate' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('previous draft is still shown');
  expect(screen.getByLabelText('AI-generated draft — review and edit')).toHaveValue('My edit');
});

it('does not save a draft with a different topic', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Draft' } } });
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  await screen.findByLabelText('AI-generated draft — review and edit');
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Different topic' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save private draft' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Restore the original topic');
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('moves focus into the dialog, traps keyboard focus and restores focus on Escape', async () => {
  open();
  await act(async () => {});
  const topic = screen.getByLabelText('Topic');
  const dialog = screen.getByRole('dialog', { name: 'AI content draft' });
  expect(topic).toHaveFocus();
  fireEvent.keyDown(topic, { key: 'Tab', shiftKey: true });
  expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Generate content with Copilot' })).toHaveFocus();
});

it('asks before replacing the current edit with a saved draft', async () => {
  api.get.mockResolvedValue({ data: { data: [{ id: 7, topic: 'Saved topic', contentType: 'mcq', content: 'Saved text' }] } });
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Generated text' } } });
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  const editor = await screen.findByLabelText('AI-generated draft — review and edit');
  fireEvent.change(editor, { target: { value: 'My current edit' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Saved topic (mcq)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep current text' }));
  expect(editor).toHaveValue('My current edit');
  fireEvent.click(screen.getByRole('button', { name: 'Saved topic (mcq)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open saved draft' }));
  expect(editor).toHaveValue('Saved text');
});

it('keeps edits until regeneration is explicitly confirmed', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Original' } } }).mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Replacement' } } });
  open();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  const editor = await screen.findByLabelText('AI-generated draft — review and edit');
  fireEvent.change(editor, { target: { value: 'My changes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate draft' }));
  fireEvent.click(screen.getByRole('button', { name: 'Keep edits' }));
  expect(editor).toHaveValue('My changes'); expect(api.post).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate draft' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace edits and regenerate' }));
  expect(await screen.findByDisplayValue('Replacement')).toBeInTheDocument();
});

it('offers feedback only for a server-recorded generated response', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { aiDrafted: true, draft: 'Draft', responseId: 'response-123' } } }).mockResolvedValueOnce({ data: { success: true } });
  open();
  expect(screen.queryByRole('region', { name: 'Copilot feedback' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Binary search trees' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thumbs up' }));
  await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('/copilot/feedback', { responseId: 'response-123', rating: 'up' }));
});
