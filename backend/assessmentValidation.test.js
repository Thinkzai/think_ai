const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAssessmentCreate } = require('./validations/assessmentValidation');

const mcq = () => ({ questionText: 'What is 2 + 3?', questionType: 'MCQ', marks: 1,
  options: [{ optionText: '5', isCorrect: true }, { optionText: '6', isCorrect: false }] });
const coding = () => ({ questionText: 'Print hello', questionType: 'CODING', marks: 1,
  testCases: [{ input: '', expectedOutput: 'hello' }] });
function validate(questions, type = 'MCQ') {
  let status, body, next = 0;
  const res = { status(value) { status = value; return this; }, json(value) { body = value; } };
  validateAssessmentCreate({ body: { title: 'QA practice', type, totalMarks: 2,
    duration: 5, moduleId: 6, status: 'INACTIVE', questions } }, res, () => { next++; });
  return { status, body, next };
}
test('valid MCQs reach the controller without a questionType ReferenceError', () => {
  assert.equal(validate([mcq(), mcq()]).next, 1);
});
test('valid coding questions do not require MCQ options', () => {
  assert.equal(validate([coding(), coding()], 'CODING').next, 1);
});
for (const options of [undefined, null, {}, [], [{ optionText: '5', isCorrect: true }]]) {
  test(`malformed MCQ options return 400: ${JSON.stringify(options)}`, () => {
    const q = mcq(); q.options = options;
    const result = validate([q]);
    assert.equal(result.status, 400);
    assert.equal(result.next, 0);
    assert.ok(result.body.errors.includes('questions[0].options must contain at least 2 options'));
  });
}
for (const correct of [false, true]) {
  test(`MCQ with ${correct ? 'two' : 'zero'} correct options has the correct error`, () => {
    const q = mcq(); q.options.forEach(o => { o.isCorrect = correct; });
    const result = validate([q]);
    assert.equal(result.status, 400);
    assert.ok(result.body.errors.includes('questions[0] must have exactly one correct option'));
    assert.ok(result.body.errors.every(e => !e.includes('Coding question')));
  });
}
for (const cases of [undefined, []]) {
  test(`coding question 2 validates its own testCases: ${JSON.stringify(cases)}`, () => {
    const q = coding(); q.testCases = cases;
    const result = validate([coding(), q], 'CODING');
    assert.equal(result.status, 400);
    assert.equal(result.next, 0);
    assert.ok(result.body.errors.some(e => e.startsWith('Coding question 2 must contain')));
  });
}
test('coding options are optional but must be an array when supplied', () => {
  assert.equal(validate([{ ...coding(), options: [] }], 'CODING').next, 1);
  const result = validate([{ ...coding(), options: {} }], 'CODING');
  assert.equal(result.status, 400);
  assert.ok(result.body.errors.includes('questions[0].options must be an array'));
});
test('assessment/question type mismatch is still rejected', () => {
  assert.equal(validate([coding()], 'MCQ').status, 400);
  assert.equal(validate([mcq()], 'CODING').status, 400);
});
test('invalid question objects return 400 without throwing', () => {
  assert.equal(validate([null, []]).status, 400);
});
