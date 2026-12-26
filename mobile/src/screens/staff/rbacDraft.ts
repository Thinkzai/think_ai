import type { RbacMatrix } from '@/api/staffApi';

export type RbacDraft = Pick<RbacMatrix, 'grants' | 'overrides'>;
export type RbacChange = { role: string; permission: string } & (
  | { kind: 'grant'; granted: boolean }
  | { kind: 'override'; effect: 'allow' | 'deny' | null }
);

export function copyDraft(source: RbacDraft): RbacDraft {
  return {
    grants: Object.fromEntries(Object.entries(source.grants).map(([role, items]) => [role, [...items]])),
    overrides: Object.fromEntries(Object.entries(source.overrides).map(([role, entries]) => [role, { ...entries }])),
  };
}

export function resolveDraft(matrix: RbacMatrix, draft: RbacDraft, role: string, permission: string) {
  const effect = draft.overrides[role]?.[permission];
  if (effect) return { allowed: effect === 'allow', source: 'override' as const, from: undefined };
  if ((draft.grants[role] ?? []).includes(permission)) return { allowed: true, source: 'direct' as const, from: undefined };
  const index = matrix.inheritance.indexOf(role);
  const from = index < 0 ? undefined : matrix.inheritance.slice(index + 1).find((junior) => (draft.grants[junior] ?? []).includes(permission));
  return from ? { allowed: true, source: 'inherited' as const, from } : { allowed: false, source: 'none' as const, from: undefined };
}

export function listChanges(matrix: RbacMatrix, before: RbacDraft, after: RbacDraft): RbacChange[] {
  const changes: RbacChange[] = [];
  for (const role of matrix.roles) for (const permission of matrix.permissions) {
    const previous = (before.grants[role] ?? []).includes(permission);
    const next = (after.grants[role] ?? []).includes(permission);
    if (previous !== next) changes.push({ kind: 'grant', role, permission, granted: next });
    const oldEffect = before.overrides[role]?.[permission] ?? null;
    const effect = after.overrides[role]?.[permission] ?? null;
    if (oldEffect !== effect) changes.push({ kind: 'override', role, permission, effect });
  }
  return changes;
}

export function applyChange(draft: RbacDraft, change: RbacChange): RbacDraft {
  const next = copyDraft(draft);
  if (change.kind === 'grant') {
    const values = new Set(next.grants[change.role] ?? []);
    if (change.granted) values.add(change.permission); else values.delete(change.permission);
    next.grants[change.role] = [...values];
  } else {
    next.overrides[change.role] ??= {};
    if (change.effect === null) delete next.overrides[change.role]![change.permission];
    else next.overrides[change.role]![change.permission] = change.effect;
  }
  return next;
}
