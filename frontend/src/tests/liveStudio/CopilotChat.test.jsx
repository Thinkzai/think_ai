import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import api from '../../api/axios';
import CopilotChat from '../../components/copilot/CopilotChat';
import { streamCopilot } from '../../services/copilotStream';

vi.mock('../../api/axios', () => ({ default: { post: vi.fn() } }));
vi.mock('../../services/copilotStream', () => ({ streamCopilot: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

it('sends a question and shows the backend response', async () => {
  api.post.mockResolvedValue({ data: { data: { answer: 'A helpful answer.' } } });
  render(<CopilotChat />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Copilot' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Explain loops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('A helpful answer.')).toBeInTheDocument();
  expect(api.post).toHaveBeenCalledWith('/copilot/chat', { question: 'Explain loops', contextType: 'general', stream: false }, expect.any(Object));
});

it('shows an error without showing a fabricated answer', async () => {
  api.post.mockRejectedValue({ response: { data: { message: 'Copilot is unavailable.' } } });
  render(<CopilotChat />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Copilot' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Explain loops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Copilot is unavailable.');
  expect(screen.getByLabelText('Your question')).toHaveValue('Explain loops');
});

it('sends the selected lesson ID in lesson mode', async () => {
  streamCopilot.mockImplementation(async (_body, { onToken }) => onToken('Lesson answer.'));
  render(<CopilotChat lessonId={42} getVideoPosition={() => 83.9} inline />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask about this lesson' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Explain this topic' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Lesson answer.')).toBeInTheDocument();
  expect(streamCopilot).toHaveBeenCalledWith({ question: 'Explain this topic', contextType: 'lesson', lessonId: 42, videoTimestampSeconds: 83 }, expect.objectContaining({ onToken: expect.any(Function) }));
});

it('offers feedback after a recorded non-streamed response', async () => {
  api.post.mockResolvedValueOnce({ data: { data: { answer: 'Answer', responseId: 'chat-1' } } }).mockResolvedValueOnce({ data: { success: true } });
  render(<CopilotChat />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Copilot' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Explain loops' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thumbs up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
  expect(api.post).toHaveBeenLastCalledWith('/copilot/feedback', { responseId: 'chat-1', rating: 'up' });
});

it('offers feedback after a recorded lesson stream completes', async () => {
  streamCopilot.mockImplementationOnce(async (_body, { onToken }) => { onToken('Lesson answer'); return { responseId: 'stream-1' }; });
  api.post.mockResolvedValueOnce({ data: { success: true } });
  render(<CopilotChat lessonId={42} inline />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask about this lesson' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Explain this' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thumbs up' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Thank you');
  expect(api.post).toHaveBeenLastCalledWith('/copilot/feedback', { responseId: 'stream-1', rating: 'up' });
});
