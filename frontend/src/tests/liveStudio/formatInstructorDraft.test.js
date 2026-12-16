import { expect, it } from 'vitest';
import { formatInstructorDraft } from '../../components/copilot/formatInstructorDraft';

it('formats quiz choices, answer and explanation without losing them', () => {
  const result = formatInstructorDraft({ title: 'Quiz', questions: [{ question: 'Which?', options: ['One', 'Two'], answerIndex: 1, explanation: 'Because.' }] }, 'mcq');
  expect(result).toContain('B. Two');
  expect(result).toContain('Answer: B');
  expect(result).toContain('Explanation: Because.');
});

it('formats outlines and prompts', () => {
  expect(formatInstructorDraft({ title: 'Outline', sections: [{ heading: 'Part', points: ['Point'] }] }, 'outline')).toContain('• Point');
  expect(formatInstructorDraft({ title: 'Prompt', prompt: 'Explain', expectedPoints: ['Why'], rubric: [{ criterion: 'Clarity', points: 2 }] }, 'prompt')).toContain('Clarity: 2 points');
});

it('retains unknown fields in JSON rather than discarding them', () => {
  const draft = { title: 'Draft', questions: [], extra: 'Keep me' };
  expect(JSON.parse(formatInstructorDraft(draft, 'mcq'))).toEqual(draft);
});
