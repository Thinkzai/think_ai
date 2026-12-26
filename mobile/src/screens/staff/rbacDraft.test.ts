import { applyChange, copyDraft, listChanges, resolveDraft } from './rbacDraft';
import type { RbacMatrix } from '@/api/staffApi';

const matrix: RbacMatrix = { roles: ['Admin', 'Instructor', 'TA', 'Learner', 'Moderator'], permissions: ['view', 'edit'], inheritance: ['Admin', 'Instructor', 'TA', 'Learner'], grants: { Admin: [], Instructor: [], TA: [], Learner: ['view'], Moderator: [] }, overrides: {}, effective: {} };

test('resolves inherited grants, role-only overrides and direct grants in server order', () => {
  let draft = copyDraft(matrix);
  expect(resolveDraft(matrix, draft, 'Instructor', 'view')).toEqual({ allowed: true, source: 'inherited', from: 'Learner' });
  draft = applyChange(draft, { kind: 'override', role: 'Learner', permission: 'view', effect: 'deny' });
  expect(resolveDraft(matrix, draft, 'Learner', 'view').allowed).toBe(false);
  expect(resolveDraft(matrix, draft, 'Instructor', 'view').allowed).toBe(true);
  expect(resolveDraft(matrix, draft, 'Moderator', 'view').allowed).toBe(false);
  draft = applyChange(draft, { kind: 'grant', role: 'Instructor', permission: 'edit', granted: true });
  expect(resolveDraft(matrix, draft, 'Instructor', 'edit').source).toBe('direct');
  expect(resolveDraft(matrix, draft, 'Admin', 'edit').from).toBe('Instructor');
});

test('tracks direct grants and clearing overrides without mutating the saved state', () => {
  const original = copyDraft({ ...matrix, overrides: { TA: { view: 'deny' } } });
  let draft = applyChange(original, { kind: 'override', role: 'TA', permission: 'view', effect: null });
  draft = applyChange(draft, { kind: 'grant', role: 'TA', permission: 'edit', granted: true });
  expect(listChanges(matrix, original, draft)).toEqual([
    { kind: 'override', role: 'TA', permission: 'view', effect: null },
    { kind: 'grant', role: 'TA', permission: 'edit', granted: true },
  ]);
  expect(original.overrides.TA?.view).toBe('deny');
  expect(resolveDraft(matrix, draft, 'TA', 'view').source).toBe('inherited');
});
