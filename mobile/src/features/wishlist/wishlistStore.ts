import AsyncStorage from '@react-native-async-storage/async-storage';
import { getSession } from '@/api/session';
import { request } from '@/lms/api';

/**
 * Keep local saved-course IDs isolated by account. Authenticated changes are
 * synced to the server, with a dirty marker retained when sync is unavailable.
 */
export const WISHLIST_STORAGE_KEY = 'thinkz_wishlist_v2';
const ANONYMOUS_USER = 'anonymous';

let activeUserId = ANONYMOUS_USER;
let ids: string[] = [];
let hydratePromise: Promise<string[]> | null = null;
let hydrated = false;
let mutationVersion = 0;
let selectionGeneration = 0;
const listeners = new Set<() => void>();
const pendingWrites = new Map<string, Promise<void>>();
const remoteWrites = new Map<string, Promise<void>>();
const revisions = new Map<string, number>();

function normalizeUserId(userId?: string | null): string {
  return userId?.trim() || ANONYMOUS_USER;
}

function storageKey(userId: string): string {
  return `${WISHLIST_STORAGE_KEY}:${encodeURIComponent(userId)}`;
}

function remoteToken(userId: string): string | null {
  const session = getSession();
  return userId !== ANONYMOUS_USER && session.userId === userId ? session.token : null;
}

function syncRemote(userId: string, next: string[], revision: number): void {
  const token = remoteToken(userId);
  if (!token) return;
  const previous = remoteWrites.get(userId) ?? Promise.resolve();
  const write = previous.catch(() => undefined).then(async () => {
    if (remoteToken(userId) !== token) return;
    await request('/wishlist', { method: 'PUT', body: { courseIds: next }, token, requireCurrentSession: true });
    const key = storageKey(userId);
    const pending = pendingWrites.get(key) ?? Promise.resolve();
    const acknowledge = pending.catch(() => undefined).then(async () => {
      if ((revisions.get(userId) ?? 0) !== revision) return;
      await AsyncStorage.setItem(`${key}:synced`, '1');
      if ((revisions.get(userId) ?? 0) === revision) await AsyncStorage.removeItem(`${key}:dirty`);
    });
    pendingWrites.set(key, acknowledge);
    void acknowledge.finally(() => { if (pendingWrites.get(key) === acknowledge) pendingWrites.delete(key); });
  }).catch(() => undefined);
  remoteWrites.set(userId, write);
  void write.finally(() => { if (remoteWrites.get(userId) === write) remoteWrites.delete(userId); });
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

function selectUser(userId: string): void {
  if (userId === activeUserId) return;
  activeUserId = userId;
  selectionGeneration += 1;
  ids = [];
  hydratePromise = null;
  hydrated = false;
  mutationVersion = 0;
  notify();
}

function parseStored(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (value, index, all): value is string =>
        typeof value === 'string' && value.length > 0 && all.indexOf(value) === index,
    );
  } catch {
    return [];
  }
}

function persist(userId: string, next: string[]): Promise<void> {
  const key = storageKey(userId);
  const revision = (revisions.get(userId) ?? 0) + 1;
  revisions.set(userId, revision);
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const write = previous
    .catch(() => undefined)
    .then(async () => {
      await AsyncStorage.setItem(key, JSON.stringify(next));
      await AsyncStorage.setItem(`${key}:dirty`, '1');
      syncRemote(userId, next, revision);
    })
    .catch(() => {
      // Keep this local preference usable for the current app run if storage is unavailable.
    });
  pendingWrites.set(key, write);
  void write.finally(() => {
    if (pendingWrites.get(key) === write) pendingWrites.delete(key);
  });
  return write;
}

function loadActiveUser(): Promise<string[]> {
  if (hydratePromise) return hydratePromise;
  const userId = activeUserId;
  const loadVersion = mutationVersion;
  const generation = selectionGeneration;
  const isCurrent = () => activeUserId === userId && selectionGeneration === generation && mutationVersion === loadVersion;
  const pendingWrite = pendingWrites.get(storageKey(userId)) ?? Promise.resolve();
  hydratePromise = pendingWrite
    .then(() => AsyncStorage.getItem(storageKey(userId)))
    .then(async (raw) => {
      const stored = parseStored(raw);
      const token = remoteToken(userId);
      if (token) {
        const dirty = await AsyncStorage.getItem(`${storageKey(userId)}:dirty`);
        if (dirty) {
          if (isCurrent()) syncRemote(userId, stored, revisions.get(userId) ?? 0);
        }
        else {
          try {
            const remote = await request<string[]>('/wishlist', { token, requireCurrentSession: true });
            if (isCurrent() && remoteToken(userId) === token && Array.isArray(remote)) {
              const previouslySynced = await AsyncStorage.getItem(`${storageKey(userId)}:synced`);
              if (!isCurrent() || remoteToken(userId) !== token) return stored;
              const remoteIds = remote.filter((value): value is string => typeof value === 'string');
              ids = previouslySynced ? remoteIds : [...new Set([...stored, ...remoteIds])];
              if (!previouslySynced) {
                void persist(userId, ids);
              } else {
                const key = storageKey(userId);
                const revision = revisions.get(userId) ?? 0;
                const write = (pendingWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
                  if ((revisions.get(userId) ?? 0) === revision) await AsyncStorage.setItem(key, JSON.stringify(remoteIds));
                });
                pendingWrites.set(key, write);
                void write.finally(() => { if (pendingWrites.get(key) === write) pendingWrites.delete(key); });
              }
              return ids;
            }
          } catch { /* Keep the local list when the server is unavailable. */ }
        }
      }
      if (isCurrent()) ids = stored;
      return activeUserId === userId ? ids : stored;
    })
    .catch(() => (activeUserId === userId ? ids : []))
    .finally(() => {
      if (activeUserId === userId && selectionGeneration === generation) {
        hydrated = true;
        notify();
      }
    });
  return hydratePromise;
}

export function getWishlistIds(userId?: string | null): string[] {
  return normalizeUserId(userId) === activeUserId ? ids : [];
}

export function isWishlistHydrated(userId?: string | null): boolean {
  return normalizeUserId(userId) === activeUserId && hydrated;
}

export function getActiveWishlistUserId(): string {
  return activeUserId;
}

export function subscribeToWishlist(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Selects and loads one account's saved IDs. */
export function activateWishlist(userId?: string | null): Promise<string[]> {
  selectUser(normalizeUserId(userId));
  return loadActiveUser();
}

/** Loads the active account once for this app run. */
export function hydrateWishlist(userId?: string | null): Promise<string[]> {
  const target = normalizeUserId(userId);
  if (target !== activeUserId) return activateWishlist(target);
  return loadActiveUser();
}

function updateWishlist(
  userId: string,
  next: string[],
): string[] {
  if (userId !== activeUserId) return ids;
  ids = next;
  mutationVersion += 1;
  notify();
  void persist(userId, next);
  return ids;
}

export function toggleWishlist(
  courseId: string,
  userId: string | null | undefined = activeUserId,
): string[] {
  const target = normalizeUserId(userId);
  const next = ids.includes(courseId)
    ? ids.filter((id) => id !== courseId)
    : [courseId, ...ids];
  return updateWishlist(target, next);
}

export function addToWishlist(
  courseId: string,
  userId: string | null | undefined = activeUserId,
): string[] {
  const target = normalizeUserId(userId);
  if (target !== activeUserId || ids.includes(courseId)) return ids;
  return updateWishlist(target, [courseId, ...ids]);
}

export function removeFromWishlist(
  courseId: string,
  userId: string | null | undefined = activeUserId,
): string[] {
  const target = normalizeUserId(userId);
  if (target !== activeUserId || !ids.includes(courseId)) return ids;
  return updateWishlist(target, ids.filter((id) => id !== courseId));
}

/** Test seam: resets in-memory state and listeners between suites. */
export function __resetWishlistForTests(): void {
  activeUserId = ANONYMOUS_USER;
  ids = [];
  hydratePromise = null;
  hydrated = false;
  mutationVersion = 0;
  selectionGeneration += 1;
  pendingWrites.clear();
  remoteWrites.clear();
  revisions.clear();
  listeners.clear();
}
