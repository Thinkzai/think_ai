import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import CopilotFeedback from '../../components/copilot/CopilotFeedback';
import api from '../../api/axios';
vi.mock('../../api/axios', () => ({ default: { post: vi.fn() } }));
beforeEach(() => vi.resetAllMocks());

it('sends helpful feedback once for the recorded response', async () => {
  api.post.mockResolvedValue({ data: { success: true } });
  render(<CopilotFeedback responseId="response-1" />);
  fireEvent.click(screen.getByRole('button', { name: 'Thumbs up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
  expect(api.post).toHaveBeenCalledWith('/copilot/feedback', { responseId: 'response-1', rating: 'up' });
  expect(screen.queryByRole('button', { name: 'Thumbs up' })).not.toBeInTheDocument();
});
it('submits an optional negative comment and allows retry on failure', async () => {
  api.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { success: true } });
  render(<CopilotFeedback responseId="response-2" />);
  fireEvent.click(screen.getByRole('button', { name: 'Thumbs down' }));
  fireEvent.change(screen.getByLabelText('Optional feedback comment'), { target: { value: ' Please explain more ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Please try again');
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Thank you'));
  expect(api.post).toHaveBeenLastCalledWith('/copilot/feedback', { responseId: 'response-2', rating: 'down', comment: 'Please explain more' });
});
it('treats the specific already-submitted conflict as success', async () => {
  api.post.mockRejectedValue({ response: { status: 409, data: { code: 'FEEDBACK_ALREADY_SUBMITTED' } } });
  render(<CopilotFeedback responseId="response-3" />);
  fireEvent.click(screen.getByRole('button', { name: 'Thumbs up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
});
