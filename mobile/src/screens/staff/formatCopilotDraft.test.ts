import { formatCopilotDraft } from './formatCopilotDraft';

test('formats multiple choice drafts with their answer and explanation', () => {
  const text = formatCopilotDraft({ title: 'Quiz', questions: [{ question: 'Pick one', options: ['One', 'Two'], answerIndex: 1, explanation: 'Two is correct.' }] }, 'mcq');
  expect(text).toContain('1. Pick one\n   A. One\n   B. Two\nAnswer: B\nExplanation: Two is correct.');
});

test('formats outlines and prompts with their points and rubric', () => {
  expect(formatCopilotDraft({ title: 'Outline', sections: [{ heading: 'Basics', points: ['Start here'] }] }, 'outline')).toBe('Outline\n\nBasics\n• Start here');
  const prompt = formatCopilotDraft({ title: 'Task', prompt: 'Explain it', expectedPoints: ['Clarity'], rubric: [{ criterion: 'Reasoning', points: 5 }] }, 'prompt');
  expect(prompt).toContain('Expected points\n• Clarity');
  expect(prompt).toContain('Rubric\n• Reasoning: 5 points');
});

test('keeps unknown fields and malformed shapes in editable JSON', () => {
  const draft = { title: 'Quiz', questions: [], extra: 'Keep this' };
  expect(JSON.parse(formatCopilotDraft(draft, 'mcq'))).toEqual(draft);
  expect(formatCopilotDraft('Plain draft', 'prompt')).toBe('Plain draft');
});
