import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import api from '../../api/axios';
import GradingQueue from '../../pages/ta/GradingQueue';

vi.mock('../../api/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
const row = { id: 4, learnerName: 'Demo Learner', assessmentTitle: 'Coding test', totalMarks: 10, score: null, feedback: '', codingAnswers: [{ code: 'print(1)', language: 'python', question: 'Print one' }] };
beforeEach(() => { vi.resetAllMocks(); api.get.mockResolvedValue({ data: { data: [row] } }); });

it('reviews and applies a coding suggestion before saving the AI-assisted grade', async () => {
  api.post.mockResolvedValue({ data: { data: { hint: 'Check your output.' } } });
  api.patch.mockResolvedValue({ data: { data: { ...row, score: 8, feedback: 'Edited suggestion', aiAssisted: true } } });
  render(<GradingQueue />);
  await screen.findByText('Demo Learner');
  fireEvent.click(screen.getByRole('checkbox', { name: 'AI feedback' }));
  const suggestion = await screen.findByLabelText('Review AI suggestion');
  fireEvent.change(suggestion, { target: { value: 'Edited suggestion' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply AI feedback' }));
  fireEvent.change(screen.getByLabelText('Score'), { target: { value: '8' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save grade' }));
  expect(await screen.findByText('Grade saved.')).toBeInTheDocument();
  expect(api.patch).toHaveBeenCalledWith('/ta/submissions/4/grade', { score: 8, feedback: 'Edited suggestion', aiAssisted: true });
});

it('does not offer AI feedback for non-coding submissions', async () => {
  api.get.mockResolvedValue({ data: { data: [{ ...row, codingAnswers: [] }] } });
  render(<GradingQueue />);
  const card = (await screen.findByText('Demo Learner')).closest('article');
  expect(within(card).queryByRole('checkbox', { name: 'AI feedback' })).not.toBeInTheDocument();
});

it('rejects an invalid score without saving', async () => {
  render(<GradingQueue />);
  await screen.findByText('Demo Learner');
  fireEvent.change(screen.getByLabelText('Score'), { target: { value: '11' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save grade' }));
  expect(screen.getByRole('status')).toHaveTextContent('between 0 and 10');
  expect(api.patch).not.toHaveBeenCalled();
});

it('keeps applied feedback if the user cancels disabling it, then clears it when confirmed', async () => {
  api.post.mockResolvedValue({ data: { data: { hint: 'Check output.' } } });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<GradingQueue />);
  await screen.findByText('Demo Learner');
  fireEvent.click(screen.getByRole('checkbox', { name: 'AI feedback' }));
  await screen.findByLabelText('Review AI suggestion');
  fireEvent.click(screen.getByRole('button', { name: 'Apply AI feedback' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'AI feedback' }));
  expect(screen.getByLabelText('Feedback for learner')).toHaveValue('Check output.');
  fireEvent.click(screen.getByRole('checkbox', { name: 'AI feedback' }));
  expect(screen.getByLabelText('Feedback for learner')).toHaveValue('');
  expect(screen.queryByText('AI-assisted feedback')).not.toBeInTheDocument();
  confirm.mockRestore();
});

it('lets the TA inspect the submitted code', async () => {
  render(<GradingQueue />);
  await screen.findByText('Demo Learner');
  fireEvent.click(screen.getByText('View submitted code'));
  expect(screen.getByText('print(1)')).toBeInTheDocument();
  expect(screen.getByText('Print one')).toBeInTheDocument();
});
