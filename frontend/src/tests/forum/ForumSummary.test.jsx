import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ForumSummary from '../../components/copilot/ForumSummary';
import api from '../../api/axios';

vi.mock('../../api/axios', () => ({ default: { post: vi.fn() } }));
beforeEach(() => vi.clearAllMocks());

it('only offers a summary for more than ten replies', () => {
  const { rerender } = render(<ForumSummary threadId="thread-1" replyCount={10} />);
  expect(screen.queryByRole('button', { name: 'Summarize thread' })).not.toBeInTheDocument();
  rerender(<ForumSummary threadId="thread-1" replyCount={11} />);
  expect(screen.getByRole('button', { name: 'Summarize thread' })).toBeInTheDocument();
});

it('shows the server summary with AI attribution', async () => {
  api.post.mockResolvedValue({ data: { data: { summary: 'Key decisions: use tests.' } } });
  render(<ForumSummary threadId="thread-1" replyCount={11} />);
  fireEvent.click(screen.getByRole('button', { name: 'Summarize thread' }));
  expect(await screen.findByText('Key decisions: use tests.')).toBeInTheDocument();
  expect(screen.getByText('AI-generated summary. Check the discussion for accuracy.')).toBeInTheDocument();
  expect(api.post).toHaveBeenCalledWith('/copilot/forum/thread-1/summary');
});

it('shows an error when the backend cannot summarize', async () => {
  api.post.mockRejectedValue({ response: { data: { message: 'Copilot unavailable.' } } });
  render(<ForumSummary threadId="thread-1" replyCount={11} />);
  fireEvent.click(screen.getByRole('button', { name: 'Summarize thread' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Copilot unavailable.');
});

it('allows feedback only when a summary has a server-recorded response ID', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { summary: 'Recorded summary', responseId: 'summary-1' } } }).mockResolvedValueOnce({ data: { success: true } });
  render(<ForumSummary threadId="thread-1" replyCount={11} />);
  expect(screen.queryByRole('button', { name: 'Thumbs up' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Summarize thread' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thumbs up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
  expect(api.post).toHaveBeenLastCalledWith('/copilot/feedback', { responseId: 'summary-1', rating: 'up' });
});

it('does not issue overlapping summary requests', async () => {
  let finish;
  api.post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<ForumSummary threadId="thread-1" replyCount={11} />);
  const button = screen.getByRole('button', { name: 'Summarize thread' });
  fireEvent.click(button); fireEvent.click(button);
  expect(api.post).toHaveBeenCalledTimes(1);
  finish({ data: { data: { summary: 'Summary' } } });
  expect(await screen.findByText('Summary')).toBeInTheDocument();
});
