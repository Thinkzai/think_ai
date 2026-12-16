type DraftType = 'mcq' | 'prompt' | 'outline';
const onlyKeys = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

/** Turn known provider draft shapes into editable text without hiding answers. */
export function formatCopilotDraft(draft: unknown, kind: DraftType): string {
  if (typeof draft === 'string') return draft;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return JSON.stringify(draft, null, 2) ?? '';
  const value = draft as Record<string, unknown>;
  if (typeof value.title !== 'string') return JSON.stringify(draft, null, 2);
  const title = value.title;
  if (kind === 'mcq' && onlyKeys(value, ['title', 'questions']) && Array.isArray(value.questions) && value.questions.every((item: any) =>
    item && typeof item === 'object' && onlyKeys(item, ['question', 'options', 'answerIndex', 'explanation']) && typeof item.question === 'string' && Array.isArray(item.options) &&
    item.options.every((option: unknown) => typeof option === 'string') &&
    Number.isInteger(item.answerIndex) && item.answerIndex >= 0 && item.answerIndex < item.options.length &&
    typeof item.explanation === 'string')) {
    return [title, ...value.questions.map((item: any, index: number) => [
      `${index + 1}. ${item.question}`,
      ...item.options.map((option: string, i: number) => `   ${String.fromCharCode(65 + i)}. ${option}`),
      `Answer: ${String.fromCharCode(65 + item.answerIndex)}`,
      `Explanation: ${item.explanation}`,
    ].join('\n'))].join('\n\n');
  }
  if (kind === 'outline' && onlyKeys(value, ['title', 'sections']) && Array.isArray(value.sections) && value.sections.every((item: any) =>
    item && typeof item === 'object' && onlyKeys(item, ['heading', 'points']) && typeof item.heading === 'string' && Array.isArray(item.points) && item.points.every((point: unknown) => typeof point === 'string'))) {
    return [title, ...value.sections.map((item: any) => [item.heading, ...item.points.map((point: string) => `• ${point}`)].join('\n'))].join('\n\n');
  }
  if (kind === 'prompt' && onlyKeys(value, ['title', 'prompt', 'expectedPoints', 'rubric']) && typeof value.prompt === 'string' && Array.isArray(value.expectedPoints) &&
    value.expectedPoints.every((point: unknown) => typeof point === 'string') && Array.isArray(value.rubric) &&
    value.rubric.every((item: any) => item && typeof item === 'object' && onlyKeys(item, ['criterion', 'points']) && typeof item.criterion === 'string' && typeof item.points === 'number')) {
    return [title, value.prompt, ['Expected points', ...value.expectedPoints.map(point => `• ${point}`)].join('\n'),
      ['Rubric', ...value.rubric.map((item: any) => `• ${item.criterion}: ${item.points} points`)].join('\n')].join('\n\n');
  }
  // Unknown shapes stay intact and editable rather than silently losing content.
  return JSON.stringify(draft, null, 2);
}
