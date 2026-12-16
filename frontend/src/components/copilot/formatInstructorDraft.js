const hasOnly = (value, keys) => Object.keys(value).every((key) => keys.includes(key));

// Unknown shapes remain intact as JSON; the preview must never silently drop data.
export function formatInstructorDraft(draft, type) {
  if (typeof draft === 'string') return draft;
  const fallback = () => JSON.stringify(draft, null, 2) ?? '';
  if (!draft || typeof draft !== 'object' || Array.isArray(draft) || typeof draft.title !== 'string') return fallback();
  if (type === 'mcq' && hasOnly(draft, ['title', 'questions']) && Array.isArray(draft.questions) && draft.questions.every((item) => item && typeof item === 'object' && hasOnly(item, ['question', 'options', 'answerIndex', 'explanation']) && typeof item.question === 'string' && Array.isArray(item.options) && item.options.every((value) => typeof value === 'string') && Number.isInteger(item.answerIndex) && item.answerIndex >= 0 && item.answerIndex < item.options.length && (item.explanation === undefined || typeof item.explanation === 'string'))) {
    return [draft.title, ...draft.questions.map((item, index) => [`${index + 1}. ${item.question}`, ...item.options.map((option, i) => `   ${String.fromCharCode(65 + i)}. ${option}`), `Answer: ${String.fromCharCode(65 + item.answerIndex)}`, ...(item.explanation === undefined ? [] : [`Explanation: ${item.explanation}`])].join('\n'))].join('\n\n');
  }
  if (type === 'outline' && hasOnly(draft, ['title', 'sections']) && Array.isArray(draft.sections) && draft.sections.every((item) => item && typeof item === 'object' && hasOnly(item, ['heading', 'points']) && typeof item.heading === 'string' && Array.isArray(item.points) && item.points.every((point) => typeof point === 'string'))) {
    return [draft.title, ...draft.sections.map((item) => [item.heading, ...item.points.map((point) => `• ${point}`)].join('\n'))].join('\n\n');
  }
  if (type === 'prompt' && hasOnly(draft, ['title', 'prompt', 'expectedPoints', 'rubric']) && typeof draft.prompt === 'string' && Array.isArray(draft.expectedPoints) && draft.expectedPoints.every((point) => typeof point === 'string') && Array.isArray(draft.rubric) && draft.rubric.every((item) => item && typeof item === 'object' && hasOnly(item, ['criterion', 'points']) && typeof item.criterion === 'string' && typeof item.points === 'number')) {
    return [draft.title, draft.prompt, ['Expected points', ...draft.expectedPoints.map((point) => `• ${point}`)].join('\n'), ['Rubric', ...draft.rubric.map((item) => `• ${item.criterion}: ${item.points} points`)].join('\n')].join('\n\n');
  }
  return fallback();
}
