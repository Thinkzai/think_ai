import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { io } from 'socket.io-client';

import { API_BASE_URL, apiData } from '@/api/http';
import { useApiClient } from '@/hooks/useApiClient';
import { useSession } from '@/hooks/useSession';
import { useTheme } from '@/theme/ThemeProvider';

interface NotificationCenterValue {
  unreadCount: number | null;
  eventVersion: number;
  refresh: () => Promise<void>;
}

const Center = createContext<NotificationCenterValue>({ unreadCount: null, eventVersion: 0, refresh: async () => undefined });
export const useNotificationCenter = () => useContext(Center);

export function NotificationCenterProvider({ children }: { children: ReactNode }) {
  const client = useApiClient();
  const session = useSession();
  const { palette } = useTheme();
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const [eventVersion, setEventVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const request = useRef(0);
  const seen = useRef(new Set<string>());
  const identity = useRef({ userId: session.userId, token: session.token, signedIn: session.isSignedIn });
  identity.current = { userId: session.userId, token: session.token, signedIn: session.isSignedIn };

  const refresh = useCallback(async () => {
    const revision = ++request.current;
    if (!session.isSignedIn || !session.token) {
      setUnreadCount(null);
      return;
    }
    try {
      const count = /^\d+$/.test(session.userId)
        ? (await apiData<{ unreadCount: number }>('/v1/notifications/unread-count')).unreadCount
        : (await client.fetchCommunityNotifications(true)).filter((item) => !item.read).length;
      if (revision === request.current && identity.current.signedIn && identity.current.userId === session.userId && identity.current.token === session.token) {
        setUnreadCount(Number.isSafeInteger(count) && count >= 0 ? count : null);
      }
    } catch {
      if (revision === request.current && identity.current.signedIn && identity.current.userId === session.userId && identity.current.token === session.token) setUnreadCount(null);
    }
  }, [client, session.isSignedIn, session.token, session.userId]);

  useEffect(() => {
    setUnreadCount(null);
    setToast(null);
    seen.current.clear();
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (!session.isSignedIn || !session.token) return undefined;
    const origin = API_BASE_URL.replace(/\/api\/?$/, '');
    const namespace = /^\d+$/.test(session.userId) ? '/notifications' : '/forum';
    const socket = io(`${origin}${namespace}`, {
      auth: { token: session.token }, transports: ['websocket', 'polling'],
      reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 10000,
    });
    socket.on('connect', () => void refresh());
    socket.on('notification:new', (value: unknown) => {
      if (!identity.current.signedIn || identity.current.userId !== session.userId || identity.current.token !== session.token) return;
      if (!value || typeof value !== 'object' || !('id' in value) || !('message' in value)) return;
      const message = (value as { message?: unknown }).message;
      if (typeof message !== 'string' || !message.trim()) return;
      const id = String((value as { id: unknown }).id);
      if (seen.current.has(id)) return;
      seen.current.add(id);
      if (seen.current.size > 100) seen.current.delete(seen.current.values().next().value as string);
      setToast(message);
      setEventVersion((version) => version + 1);
      void refresh();
    });
    return () => { socket.removeAllListeners(); socket.disconnect(); };
  }, [refresh, session.isSignedIn, session.token, session.userId]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const value = useMemo(() => ({ unreadCount, eventVersion, refresh }), [unreadCount, eventVersion, refresh]);
  return (
    <Center.Provider value={value}>
      <View style={styles.root}>
        {children}
        {toast && session.isSignedIn && session.token ? <View accessibilityLiveRegion="polite" style={[styles.toast, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="notification-toast">
          <Text style={{ color: palette.textPrimary }}>{toast}</Text>
        </View> : null}
      </View>
    </Center.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  toast: { position: 'absolute', top: 60, left: 16, right: 16, padding: 14, borderWidth: 1, borderRadius: 12, elevation: 8, zIndex: 100 },
});
