import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, ScrollViewInstance, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '@/api/http';
import { getSession, restoreSession, subscribeToSession } from '@/api/session';
import { AppButton } from '@/components/common/AppButton';
import { CopilotFeedback } from '@/screens/staff/CopilotFeedback';
import { request as apiRequest } from '../api';
import { useLmsStyles } from '../ui';
import { storageKey } from '../storage';

type Exchange = { question: string; answer: string; answeredAt?: string; id?: string; responseId?: string };
type Pending = { id: string; question: string; videoTimestamp?: number };
const savedArray = (raw: string | null): unknown[] => {
  try { const parsed: unknown = raw ? JSON.parse(raw) : []; return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
};
const isExchange = (item: unknown): item is Exchange => {
  if (!item || typeof item !== 'object') return false;
  const row = item as Partial<Exchange>;
  return typeof row.question === 'string' && typeof row.answer === 'string' &&
    (row.id === undefined || typeof row.id === 'string') &&
    (row.responseId === undefined || typeof row.responseId === 'string') &&
    (row.answeredAt === undefined || (typeof row.answeredAt === 'string' && Number.isFinite(Date.parse(row.answeredAt))));
};
const isPending = (item: unknown): item is Pending => {
  if (!item || typeof item !== 'object') return false;
  const row = item as Partial<Pending>;
  return typeof row.id === 'string' && row.id.length > 0 &&
    typeof row.question === 'string' && row.question.trim().length > 0 && row.question.length <= 2000 &&
    (row.videoTimestamp === undefined || (typeof row.videoTimestamp === 'number' && Number.isFinite(row.videoTimestamp) && row.videoTimestamp >= 0));
};

export function LessonCopilot({ lessonId, getPosition, online = true }: { lessonId: number; getPosition: () => number | undefined; online?: boolean }) {
  const styles = useLmsStyles();
  const [open, setOpen] = useState(false);
  const [identity, setIdentity] = useState(() => getSession());
  const [loadedKey, setLoadedKey] = useState('');
  const [history, setHistory] = useState<Exchange[]>([]);
  const [queue, setQueue] = useState<Pending[]>([]);
  const [question, setQuestion] = useState('');
  const [partial, setPartial] = useState<Exchange>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const conversation = useRef<ScrollViewInstance>(null);
  const socket = useRef<Socket | null>(null);
  const request = useRef(0);
  const key = storageKey(identity.userId, `copilot:history:${lessonId}`);

  useEffect(() => {
    void restoreSession().then(setIdentity);
    return subscribeToSession(setIdentity);
  }, []);

  useEffect(() => {
    let active = true;
    setHistory([]);
    setQueue([]);
    setQuestion('');
    setPartial(undefined);
    setBusy(false);
    setError('');
    setLoadedKey('');
    if (identity.token) {
      void Promise.all([AsyncStorage.getItem(key), AsyncStorage.getItem(key + ':queue')]).then(([value, pending]) => {
        if (!active) return;
        const saved = savedArray(value).filter(isExchange);
        setHistory(saved.slice(-10));
        setQueue(savedArray(pending).filter(isPending).filter(item => !saved.some(entry => entry.id === item.id)).slice(0, 25));
      }).catch(() => {}).finally(() => {
        if (active) setLoadedKey(key);
      });
    }
    return () => {
      active = false;
      request.current += 1;
      socket.current?.disconnect();
    };
  }, [key, identity.token]);

  async function send(queued?: Pending) {
    const prompt = queued?.question ?? question.trim();
    if (!prompt || busy || socket.current?.active) return;
    if (!identity.token) {
      setError('Sign in to ask Copilot.');
      return;
    }
    if (loadedKey !== key) return;
    const requestId = ++request.current;
    const sessionId = queued?.id ?? `lesson-${lessonId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const videoTimestamp = queued ? queued.videoTimestamp : getPosition();
    if (!online && !queued) {
      if (queue.length >= 25) {
        setError('The offline queue is full. Reconnect to send pending questions.');
        return;
      }
      const pending = [...queue, { id: sessionId, question: prompt, videoTimestamp }];
      setBusy(true);
      try {
        await AsyncStorage.setItem(key + ':queue', JSON.stringify(pending));
        if (request.current !== requestId) return;
        setQueue(pending);
        setQuestion('');
        setError('');
      } catch {
        if (request.current === requestId) setError('Could not save this question for later.');
      } finally {
        if (request.current === requestId) setBusy(false);
      }
      return;
    }
    if (!queued) setQuestion('');
    setError('');
    setBusy(true);
    setPartial({ question: prompt, answer: '' });
    let answer = '';
    const url = API_BASE_URL.replace(/\/api\/?$/, '');
    const client = io(`${url}/copilot`, {
      auth: { token: identity.token }, transports: ['websocket'], reconnection: false, autoConnect: false,
    });
    socket.current = client;

    function finish(message?: string, responseId?: string) {
      if (request.current !== requestId) return;
      request.current += 1;
      clearTimeout(timeout);
      client.disconnect();
      socket.current = null;
      if (!queued || message) setBusy(false);
      if (message) {
        setPartial(undefined);
        setError(message);
        if (!queued) setQuestion(prompt);
        return;
      }
      const next = [...history, { id: sessionId, question: prompt, answer, responseId, answeredAt: new Date().toISOString() }].slice(-10);
      setHistory(next);
      setPartial(undefined);
      void AsyncStorage.setItem(key, JSON.stringify(next))
        .then(async () => {
          if (!queued) return;
          const remaining = queue.filter((item) => item.id !== queued.id);
          await AsyncStorage.setItem(key + ':queue', JSON.stringify(remaining));
          if (request.current === requestId + 1) setQueue(remaining);
        })
        .catch(() => {
          if (request.current === requestId + 1) setError('Chat history could not be saved on this device.');
        }).finally(() => {
          if (queued && request.current === requestId + 1) setBusy(false);
        });
    }

    const timeout = setTimeout(() => finish('Copilot timed out. Try again.'), 60000);
    client.once('connect', () => {
      const ask = () => client.emit('copilot:ask', { lessonId, videoTimestamp, question: prompt, contextType: 'lesson', sessionId });
      if (!queued) return ask();
      client.emit('copilot:resume', { sessionId, lastSeq: 0 }, (reply: { ok: boolean; code?: string }) => {
        if (!reply.ok && reply.code === 'SESSION_NOT_FOUND') ask();
      });
    });
    client.once('connect_error', (failure: Error) => finish(failure.message));
    client.once('disconnect', () => {
      clearTimeout(timeout);
      finish('Connection lost. Try again.');
    });
    client.on('copilot:error', (event: { sessionId: string | null; message: string; code?: string }) => {
      if (queued && event.code === 'SESSION_NOT_FOUND') return;
      if (event.sessionId === sessionId || event.sessionId === null) finish(event.message);
    });
    client.on('copilot:stream', (event: { sessionId: string; isComplete: boolean; token: string; responseId?: string | null }) => {
      if (request.current !== requestId || event.sessionId !== sessionId) return;
      if (event.isComplete) {
        finish(undefined, event.responseId ?? undefined);
      } else {
        answer += event.token;
        setPartial({ question: prompt, answer });
      }
    });
    client.connect();
  }

  useEffect(() => {
    if (online) setError('');
  }, [online]);

  useEffect(() => {
    if (online && loadedKey === key && !busy && !error && queue[0]) void send(queue[0]);
  }, [online, loadedKey, key, queue, busy, error]);

  const exchanges = partial ? [...history, partial] : history;
  return (
    <>
      <AppButton title={online ? "Ask Copilot" : "Ask Copilot (offline)"} onPress={() => setOpen(true)} />
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0006' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, height: '55%', gap: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.heading, { color: "#1e293b" }]}>Ask Copilot</Text>
              <AppButton title="Close" variant="secondary" onPress={() => setOpen(false)} />
            </View>
            {exchanges.length === 0 && !busy ? <Text style={{ color: '#475569' }}>Ask a question about this video or request a summary.</Text> : null}
            <AppButton title="Summarize this video" variant="secondary" disabled={busy}
              onPress={() => setQuestion("Summarize this video's key points using its lesson transcript.")} />
            <ScrollView ref={conversation} accessibilityLabel="Copilot conversation" style={{ flex: 1 }}
              onContentSizeChange={() => conversation.current?.scrollToEnd({ animated: false })}>
              {exchanges.map((item, index) => (
                <View key={index} style={{ paddingVertical: 6 }}>
                  <Text style={{ color: '#1e293b', fontWeight: '600' }}>{item.question}</Text>
                  {item.answer ? <Text testID={partial === item ? undefined : "copilot-answer-" + index} style={{ color: '#1e293b' }}>{item.answer}</Text> : null}
                  {item.responseId && identity.token ? <CopilotFeedback key={item.responseId} responseId={item.responseId} onSubmit={async feedback => { await apiRequest('/copilot/feedback', { method: 'POST', token: identity.token!, requireCurrentSession: true, body: { responseId: feedback.responseId, rating: feedback.rating === 'up' ? 1 : -1 } }); }} /> : null}
                  {!online && item.answeredAt ? <Text style={{ color: '#475569' }}>Saved {new Date(item.answeredAt).toLocaleString()}</Text> : null}
                </View>
              ))}
            </ScrollView>
            {queue.length > 0 ? <Text style={{ color: '#475569' }}>{queue.length} queued for sync</Text> : null}
            {online && queue.length > 0 && error ? <AppButton title="Retry sync" onPress={() => setError('')} /> : null}
            {busy ? <ActivityIndicator accessibilityLabel="Copilot is answering" /> : null}
            {error ? <Text accessibilityRole="alert" style={{ color: '#991b1b' }}>{error}</Text> : null}
            <TextInput accessibilityLabel="Question for Copilot" placeholder="Ask about this lesson" placeholderTextColor="#475569"
              value={question} onChangeText={setQuestion} maxLength={2000} editable={!busy}
              style={{ color: '#1e293b', borderWidth: 1, borderColor: '#64748b', borderRadius: 8, padding: 9 }} />
            <AppButton title={online ? "Send" : "Queue question"} disabled={!question.trim() || busy} onPress={() => void send()} />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}
