import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { ApiError, API_BASE_URL } from '@/api/http';
import { io } from 'socket.io-client';
import {
  type BreakoutRoom,
  type StudioMessage,
  type StudioSession,
  createBreakoutRoom,
  createLivePoll,
  createLiveSession,
  getBreakoutRooms,
  getLiveMessages,
  joinBreakoutRoom,
  joinLiveSession,
  leaveBreakoutRoom,
  listLiveSessions,
  sendLiveMessage,
  setLiveChatDisabled,
  updateLiveSessionStatus,
  voteLivePoll,
} from '@/api/liveStudioApi';
import { JitsiRoom } from '@/components/live/JitsiRoom';
import { allowsAudience } from '@/lms/access';
import { useLms } from '@/lms/LmsProvider';
import type { ScreenProps } from '@/navigation/types';
import { flushLiveChat, queueLiveChat } from '@/offline/liveChatQueue';
import { radii, spacing, typography } from '@/theme/tokens';
import type { Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { StaffScreenIntro } from './StaffScreenIntro';
import { useThemedStyles } from '@/theme/useThemedStyles';

const POLL_INTERVAL_MS = 8000;

const messageTime = (value: string) =>
  new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const formatSchedule = (value: string | null) => {
  if (!value) return 'No start time set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const statusLabel = (status: string) => (status || 'scheduled').trim().toUpperCase();
const describeError = (caught: unknown, fallback: string) =>
  caught instanceof ApiError ? caught.message : fallback;

export function LiveStudioScreen({ route }: ScreenProps<'LiveStudio'>) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { account, session: authSession } = useLms();
  const canManage = allowsAudience('instructor', account?.role);
  const canCreate = canManage || allowsAudience('learner', account?.role);

  const [sessions, setSessions] = useState<StudioSession[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(route.params?.sessionId ?? null);
  const [session, setSession] = useState<StudioSession | null>(null);
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [rooms, setRooms] = useState<BreakoutRoom[]>([]);
  const [message, setMessage] = useState('');
  const [roomName, setRoomName] = useState('');
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState('Yes,No');
  const [title, setTitle] = useState('');
  const [meetingDate, setMeetingDate] = useState('');
  const [meetingTime, setMeetingTime] = useState('');
  const [duration, setDuration] = useState('');
  const [participants, setParticipants] = useState('');
  const [creating, setCreating] = useState(false);
  const [sending, setSending] = useState(false);
  const [changingChat, setChangingChat] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  const activeSession = useRef<string | null>(selectedId);
  activeSession.current = selectedId;
  const inFlight = useRef<Set<string>>(new Set());

  const loadSessions = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      setSessions(await listLiveSessions());
    } catch (caught) {
      setListError(describeError(caught, 'Could not load live classes.'));
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    const next = route.params?.sessionId;
    if (next) setSelectedId((current) => current ?? next);
  }, [route.params?.sessionId]);

  const selectSession = useCallback((id: string) => {
    setVideoOpen(false);
    setSelectedId(id);
    setSession(null);
    setMessages([]);
    setRooms([]);
    setError(null);
    setNotice(null);
  }, []);

  const backToList = useCallback(() => {
    setVideoOpen(false);
    setSelectedId(null);
    setSession(null);
    setMessages([]);
    setRooms([]);
    setError(null);
    setNotice(null);
    void loadSessions();
  }, [loadSessions]);

  const refreshSession = useCallback(async () => {
    const target = selectedId;
    if (!target || inFlight.current.has(target)) return;
    inFlight.current.add(target);
    try {
      const [joined, nextMessages, nextRooms] = await Promise.all([
        joinLiveSession(target),
        getLiveMessages(target),
        getBreakoutRooms(target),
      ]);
      const flushed = joined.chatDisabled ? 0 : await flushLiveChat(target);
      if (activeSession.current !== target) return;
      setSession(joined);
      setMessages(nextMessages);
      setRooms(nextRooms);
      setError(null);
      setNotice(flushed ? `${flushed} queued chat message${flushed === 1 ? '' : 's'} sent.` : null);
    } catch (caught) {
      if (activeSession.current !== target) return;
      if (caught instanceof ApiError && caught.status === 404) {
        setListError('That live class is no longer available.');
        setSelectedId(null);
        void loadSessions();
      } else {
        setError(describeError(caught, 'Could not reconnect to Live Studio.'));
      }
    } finally {
      inFlight.current.delete(target);
    }
  }, [selectedId, loadSessions]);

  useEffect(() => {
    if (!selectedId) return;
    void refreshSession();
    const timer = setInterval(() => void refreshSession(), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [selectedId, refreshSession]);

  useEffect(() => {
    if (!selectedId || !authSession?.token) { setReconnecting(false); return; }
    const target = selectedId;
    const origin = API_BASE_URL.replace(/\/api\/?$/, '');
    const socket = io(`${origin}/studio`, {
      auth: { token: authSession.token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 10000,
      transports: ['websocket', 'polling'],
    });
    socket.on('connect', () => {
      setReconnecting(false);
      socket.emit('session:join', { sessionId: target });
      void refreshSession();
    });
    socket.on('disconnect', () => setReconnecting(true));
    socket.on('connect_error', () => setReconnecting(true));
    socket.on('chat:new', (incoming: StudioMessage) => {
      if (activeSession.current !== target || !incoming || incoming.id == null) return;
      setMessages((current) => [...current.filter((item) => item.id !== incoming.id), incoming]);
    });
    socket.on('message:deleted', ({ messageId }: { messageId: number }) => {
      if (activeSession.current === target) setMessages((current) => current.filter((item) => String(item.id) !== String(messageId)));
    });
    socket.on('session:state', (next: StudioSession) => {
      if (activeSession.current === target && next?.id === target) setSession(next);
    });
    socket.on('poll:update', () => { void refreshSession(); });
    return () => { socket.removeAllListeners(); socket.disconnect(); };
  }, [selectedId, authSession?.token, refreshSession]);

  const send = async () => {
    const text = message.trim();
    if (!text || !selectedId || session?.chatDisabled) return;
    setSending(true);
    try {
      const created = await sendLiveMessage(selectedId, text);
      if (activeSession.current !== selectedId) return;
      setMessages((current) => [...current.filter((item) => item.id !== created.id), created]);
      setMessage('');
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 0) {
        await queueLiveChat(selectedId, text);
        setMessage('');
        setNotice('You are offline. Message queued and will send on reconnect.');
      } else {
        setError(describeError(caught, 'Message was not sent.'));
      }
    } finally {
      setSending(false);
    }
  };

  const toggleChatAccess = async () => {
    if (!session || !selectedId || changingChat) return;
    const target = selectedId;
    setChangingChat(true);
    try {
      const updated = await setLiveChatDisabled(target, !session.chatDisabled);
      if (activeSession.current === target) { setSession(updated); setError(null); }
    } catch (caught) {
      if (activeSession.current === target) setError(describeError(caught, 'Could not change chat access.'));
    } finally { setChangingChat(false); }
  };

  const makeRoom = async () => {
    if (!roomName.trim() || !selectedId) return;
    try {
      await createBreakoutRoom(selectedId, roomName.trim());
      setRoomName('');
      await refreshSession();
    } catch (caught) {
      setError(describeError(caught, 'Could not create room.'));
    }
  };

  const makePoll = async () => {
    const options = pollOptions.split(',').map((item) => item.trim()).filter(Boolean);
    if (!pollQuestion.trim() || options.length < 2 || !selectedId) {
      setError('Enter a question and two comma-separated options.');
      return;
    }
    try {
      await createLivePoll(selectedId, pollQuestion, options);
      setPollQuestion('');
      await refreshSession();
    } catch (caught) {
      setError(describeError(caught, 'Could not create poll.'));
    }
  };

  const vote = async (pollId: number, optionId: number) => {
    try {
      await voteLivePoll(pollId, optionId);
      await refreshSession();
    } catch (caught) {
      setError(describeError(caught, 'Vote was not saved.'));
    }
  };

  const roomAction = async (room: BreakoutRoom) => {
    try {
      if (room.members.some((member) => String(member.userId) === String(account?.id))) await leaveBreakoutRoom(room.id);
      else await joinBreakoutRoom(room.id);
      await refreshSession();
    } catch (caught) {
      setError(describeError(caught, 'Could not update breakout room.'));
    }
  };

  const createSession = async () => {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setListError('Enter a title for the live class.');
      return;
    }
    const minutes = duration.trim() ? Number(duration.trim()) : undefined;
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
      setListError('Enter a duration between 1 and 1440 minutes.'); return;
    }
    const emails = participants.split(/[,\n]/).map((value) => value.trim()).filter(Boolean);
    if (emails.length > 100 || emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      setListError('Enter valid participant email addresses separated by commas.'); return;
    }
    const date = meetingDate.trim();
    const time = meetingTime.trim();
    if ((date || time) && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
      setListError('Enter a date as YYYY-MM-DD and a time as HH:mm, or leave both empty.');
      return;
    }
    let scheduledAt = date && time ? `${date}T${time}` : undefined;
    if (scheduledAt) {
      const parsed = new Date(scheduledAt);
      const [year, month, day] = date.split('-').map(Number);
      if (Number.isNaN(parsed.getTime()) || parsed.getFullYear() !== year || parsed.getMonth() + 1 !== month || parsed.getDate() !== day) {
        setListError('Choose a valid calendar date and time.');
        return;
      }
      scheduledAt = parsed.toISOString();
    }
    setCreating(true);
    setListError(null);
    try {
      const created = await createLiveSession({
        title: cleanTitle,
        scheduledAt,
        ...(minutes !== undefined ? { durationMinutes: minutes } : {}),
        ...(emails.length ? { participants: emails } : {}),
      });
      setSessions((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      setTitle('');
      setMeetingDate('');
      setMeetingTime('');
      setDuration('');
      setParticipants('');
      selectSession(created.id);
    } catch (caught) {
      setListError(describeError(caught, 'Could not create the live class.'));
    } finally {
      setCreating(false);
    }
  };

  const changeStatus = async (status: 'live' | 'ended') => {
    if (!selectedId) return;
    setUpdatingStatus(true);
    try {
      const updated = await updateLiveSessionStatus(selectedId, status);
      if (activeSession.current === selectedId) {
        setSession(updated);
        setNotice(status === 'live' ? 'The class is now live.' : 'The class has ended.');
      }
      void loadSessions();
    } catch (caught) {
      setError(describeError(caught, 'Could not update the class status.'));
    } finally {
      setUpdatingStatus(false);
    }
  };

  if (selectedId && !session) {
    return (
      <SafeAreaView style={styles.center}>
        {error ? (
          <>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => void refreshSession()} style={styles.secondary}>
              <Text style={styles.secondaryText}>Try again</Text>
            </Pressable>
          </>
        ) : (
          <>
            <ActivityIndicator color={palette.brand} />
            <Text style={styles.muted}>Joining the live class…</Text>
          </>
        )}
        <Pressable onPress={backToList} style={styles.secondary}>
          <Text style={styles.secondaryText}>Back to all classes</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  if (!selectedId || !session) {
    return (
      <SafeAreaView edges={['left', 'right']} style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.listHero}>
            <View style={styles.listHeroKicker}><Ionicons name="radio-outline" size={15} color={palette.brand} /><Text style={styles.listHeroLabel}>TEACHING WORKSPACE</Text></View>
            <StaffScreenIntro title="Live Studio" description="Run live classes, engage learners and manage sessions." icon="videocam-outline" />
          </View>

          {listError ? (
            <Pressable style={styles.error} onPress={() => void loadSessions()}>
              <Text style={styles.errorText}>{listError} Tap to retry.</Text>
            </Pressable>
          ) : null}

          {canCreate ? (
            <Section title="Schedule a live class">
              <Text style={styles.sectionDescription}>Set up a session for your learners to join.</Text>
              <Text style={styles.fieldLabel}>Class title</Text>
              <TextInput
                accessibilityLabel="Class title"
                value={title}
                onChangeText={setTitle}
                placeholder="Class title"
                placeholderTextColor={palette.textMuted}
                style={styles.input}
              />
              <Text style={styles.fieldLabel}>Date</Text>
              <TextInput accessibilityLabel="Meeting date" value={meetingDate} onChangeText={setMeetingDate} placeholder="YYYY-MM-DD" placeholderTextColor={palette.textMuted} autoCapitalize="none" style={styles.input} />
              <Text style={styles.fieldLabel}>Time</Text>
              <TextInput accessibilityLabel="Meeting time" value={meetingTime} onChangeText={setMeetingTime} placeholder="HH:mm" placeholderTextColor={palette.textMuted} autoCapitalize="none" style={styles.input} />
              <Text style={styles.helperText}>Enter the date and time in your local time, or leave both blank.</Text>
              <Text style={styles.fieldLabel}>Duration in minutes</Text>
              <TextInput accessibilityLabel="Meeting duration in minutes" value={duration} onChangeText={setDuration} placeholder="For example, 60" keyboardType="number-pad" placeholderTextColor={palette.textMuted} style={styles.input} />
              <Text style={styles.fieldLabel}>Participants</Text>
              <TextInput accessibilityLabel="Participant email addresses" value={participants} onChangeText={setParticipants} placeholder="Email addresses, separated by commas" keyboardType="email-address" autoCapitalize="none" placeholderTextColor={palette.textMuted} style={styles.input} />
              <Text style={styles.helperText}>Participant emails are saved with the meeting. Invitations are not sent automatically.</Text>
              <Pressable
                onPress={() => void createSession()}
                disabled={creating}
                style={[styles.button, creating ? styles.disabled : null]}
              >
                <View style={styles.buttonContent}><Ionicons name="add-circle-outline" size={19} color={palette.textOnBrand} /><Text style={styles.buttonText}>{creating ? 'Creating…' : 'Create live class'}</Text></View>
              </Pressable>
            </Section>
          ) : null}

          <Section title="Upcoming and active sessions">
            <Text style={styles.sectionDescription}>Select a session to manage the class and connect with learners.</Text>
            {listLoading ? (
              <View style={styles.inlineLoading}>
                <ActivityIndicator color={palette.brand} />
                <Text style={styles.muted}>Loading live classes…</Text>
              </View>
            ) : sessions.length === 0 ? (
              <Text style={styles.muted}>No live classes have been scheduled yet.</Text>
            ) : (
              sessions.map((item) => (
                <Pressable
                  key={item.id}
                  onPress={() => selectSession(item.id)}
                  style={styles.sessionCard}
                  accessibilityRole="button"
                >
                  <View style={styles.sessionHeader}>
                    <View style={styles.sessionIdentity}><View style={styles.sessionIcon}><Ionicons name="videocam-outline" size={21} color={palette.brand} /></View><Text style={styles.cardTitle}>{item.title}</Text></View>
                    <Text style={[styles.badge, item.status === 'live' ? styles.badgeLive : null]}>
                      {statusLabel(item.status)}
                    </Text>
                  </View>
                  <View style={styles.sessionMeta}>
                    <Ionicons name="calendar-outline" size={16} color={palette.textSecondary} />
                    <Text style={styles.sessionMetaText}>{formatSchedule(item.scheduledAt)}</Text>
                    <Ionicons name="people-outline" size={16} color={palette.textSecondary} />
                    <Text style={styles.sessionMetaText}>{item.attendees.filter((person) => person.online).length} online</Text>
                    {item.durationMinutes ? <Text style={styles.sessionMetaText}>{item.durationMinutes} min</Text> : null}
                    {item.participantCount ? <Text style={styles.sessionMetaText}>{item.participantCount} planned</Text> : null}
                  </View>
                  <View style={styles.openClass}><Text style={styles.linkText}>Open class</Text><Ionicons name="arrow-forward" size={15} color={palette.brand} /></View>
                </Pressable>
              ))
            )}
          </Section>

          <Pressable onPress={() => void loadSessions()} style={styles.refreshButton} accessibilityRole="button">
            <Ionicons name="refresh-outline" size={18} color={palette.brand} /><Text style={styles.secondaryText}>Refresh sessions</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const onlineCount = session.attendees.filter((person) => person.online).length;

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <Pressable onPress={backToList} accessibilityRole="button">
            <Text style={styles.linkText}>‹ All live classes</Text>
          </Pressable>
          <Text style={styles.kicker}>
            {statusLabel(session.status)} • {onlineCount} ONLINE
          </Text>
          <Text style={styles.title}>{session.title}</Text>
          <Text style={styles.muted}>
            {formatSchedule(session.scheduledAt)} · {session.attendees.length} participants · refreshes
            automatically
          </Text>
        </View>

        {reconnecting ? <View style={styles.notice} accessibilityLiveRegion="polite"><Text style={styles.noticeText}>Live connection interrupted. Reconnecting automatically…</Text></View> : null}
        {error ? (
          <Pressable style={styles.error} onPress={() => void refreshSession()}>
            <Text style={styles.errorText}>{error} Tap to retry.</Text>
          </Pressable>
        ) : null}
        {notice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        <View style={styles.video}>
          <View style={styles.rowBetween}>
            <Text style={styles.videoTitle}>Video room</Text>
            <Pressable
              onPress={() => setVideoOpen((current) => !current)}
              style={styles.secondary}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryText}>{videoOpen ? 'Close video' : 'Join video'}</Text>
            </Pressable>
          </View>
          {videoOpen ? (
            <JitsiRoom key={session.id} sessionId={session.id} title={session.title} />
          ) : (
            <Text style={styles.muted}>
              Open the secure Jitsi room with your camera and microphone. Access is granted with a
              short-lived server token.
            </Text>
          )}
        </View>

        {(canManage || (account?.id != null && String(session.hostId) === String(account.id))) ? (
          <Section title="Class controls">
            <View style={styles.row}>
              <Pressable
                disabled={updatingStatus || session.status === 'live'}
                onPress={() => void changeStatus('live')}
                style={[styles.button, updatingStatus || session.status === 'live' ? styles.disabled : null]}
              >
                <Text style={styles.buttonText}>Start class</Text>
              </Pressable>
              <Pressable
                disabled={updatingStatus || session.status === 'ended'}
                onPress={() => void changeStatus('ended')}
                style={[styles.secondary, updatingStatus || session.status === 'ended' ? styles.disabled : null]}
              >
                <Text style={styles.secondaryText}>End class</Text>
              </Pressable>
            </View>
          </Section>
        ) : null}

        <Section title="Attendees">
          <View style={styles.chips}>
            {session.attendees.length ? (
              session.attendees.map((person) => (
                <Text key={person.userId} style={styles.chip}>
                  {person.online ? '●' : '○'} {person.name}
                </Text>
              ))
            ) : (
              <Text style={styles.muted}>No one has joined yet.</Text>
            )}
          </View>
        </Section>

        <Section title="Chat">
          <Text style={styles.muted}>{session.chatDisabled ? 'Live Studio chat is disabled.' : 'Live Studio chat is enabled.'} This does not change the video room chat.</Text>
          {(String(session.hostId) === String(account?.id) || ['ADMIN', 'SUPERADMIN'].includes(String(account?.role || '').toUpperCase())) ? (
            <Pressable accessibilityRole="button" disabled={changingChat} onPress={() => void toggleChatAccess()} style={styles.secondary}>
              <Text style={styles.secondaryText}>{changingChat ? 'Updating…' : session.chatDisabled ? 'Enable Live Studio chat' : 'Disable Live Studio chat'}</Text>
            </Pressable>
          ) : null}
          <View style={styles.chat}>
            {messages.slice(-8).map((item) => (
              <View key={item.id} style={styles.message}>
                <Text style={styles.messageName}>
                  {item.userName} <Text style={styles.time}>{messageTime(item.timestamp)}</Text>
                </Text>
                <Text style={styles.messageText}>{item.deleted ? 'Message removed' : item.text}</Text>
              </View>
            ))}
            {messages.length === 0 ? <Text style={styles.muted}>No messages yet.</Text> : null}
          </View>
          <View style={styles.row}>
            <TextInput
              value={message}
              onChangeText={setMessage}
              placeholder="Send message"
              placeholderTextColor={palette.textMuted}
              style={styles.input}
              editable={!session.chatDisabled}
            />
            <Pressable onPress={() => void send()} disabled={sending || session.chatDisabled} style={styles.button}>
              <Text style={styles.buttonText}>{sending ? '…' : 'Send'}</Text>
            </Pressable>
          </View>
        </Section>

        <Section title="Polls">
          {session.polls.length ? (
            session.polls.map((poll) => (
              <View key={poll.id} style={styles.subcard}>
                <Text style={styles.cardTitle}>{poll.question}</Text>
                {poll.options.map((option) => (
                  <Pressable
                    key={option.id}
                    onPress={() => void vote(poll.id, option.id)}
                    style={styles.option}
                  >
                    <Text style={styles.optionText}>{option.text}</Text>
                    <Text style={styles.muted}>{option.percent}%</Text>
                  </Pressable>
                ))}
              </View>
            ))
          ) : (
            <Text style={styles.muted}>No active polls.</Text>
          )}
          {canManage ? (
            <>
              <TextInput
                value={pollQuestion}
                onChangeText={setPollQuestion}
                placeholder="New poll question"
                placeholderTextColor={palette.textMuted}
                style={styles.input}
              />
              <TextInput
                value={pollOptions}
                onChangeText={setPollOptions}
                placeholder="Option 1, Option 2"
                placeholderTextColor={palette.textMuted}
                style={styles.input}
              />
              <Pressable onPress={() => void makePoll()} style={styles.secondary}>
                <Text style={styles.secondaryText}>Create poll</Text>
              </Pressable>
            </>
          ) : null}
        </Section>

        <Section title="Breakout rooms">
          <Text style={styles.muted}>For actual video breakout rooms, open the video room and use its Video rooms controls. The groups below only track discussion membership.</Text>
          {rooms.map((room) => (
            <View key={room.id} style={styles.option}>
              <View>
                <Text style={styles.cardTitle}>{room.name}</Text>
                <Text style={styles.muted}>{room.members.length} members</Text>
              </View>
              <Pressable onPress={() => void roomAction(room)} style={styles.secondary}>
                <Text style={styles.secondaryText}>{room.members.some((member) => String(member.userId) === String(account?.id)) ? 'Leave' : 'Join'}</Text>
              </Pressable>
            </View>
          ))}
          {rooms.length === 0 ? <Text style={styles.muted}>No breakout rooms yet.</Text> : null}
          {canManage ? (
            <View style={styles.row}>
              <TextInput
                value={roomName}
                onChangeText={setRoomName}
                placeholder="New room name"
                placeholderTextColor={palette.textMuted}
                style={styles.input}
              />
              <Pressable onPress={() => void makeRoom()} style={styles.button}>
                <Text style={styles.buttonText}>Add</Text>
              </Pressable>
            </View>
          ) : null}
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

const createStyles = (palette: Palette) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: palette.background },
    center: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.md,
      backgroundColor: palette.background,
    },
    content: { padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.md, width: '100%', maxWidth: 760, alignSelf: 'center' },
    hero: { gap: spacing.xs },
    kicker: { ...typography.caption, color: palette.success, letterSpacing: 1 },
    title: { ...typography.title, color: palette.textPrimary },
    muted: { ...typography.body, color: palette.textSecondary },
    video: {
      backgroundColor: palette.surface,
      borderRadius: radii.lg,
      padding: spacing.md,
      minHeight: 108,
      justifyContent: 'center',
      gap: spacing.sm,
      borderColor: palette.border,
      borderWidth: 1,
    },
    videoTitle: { ...typography.subtitle, color: palette.textPrimary },
    section: {
      backgroundColor: palette.surface,
      padding: spacing.md,
      borderRadius: radii.lg,
      gap: spacing.sm,
      borderColor: palette.border,
      borderWidth: 1,
    },
    listHero: { backgroundColor: palette.surfaceMuted, borderColor: palette.border, borderWidth: 1, borderRadius: radii.xl, padding: spacing.md, gap: spacing.xs },
    listHeroKicker: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    listHeroLabel: { ...typography.caption, color: palette.brand, fontWeight: '700', letterSpacing: 1 },
    sectionDescription: { ...typography.caption, color: palette.textSecondary, lineHeight: 19 },
    fieldLabel: { ...typography.label, color: palette.textPrimary, marginBottom: -spacing.xxs },
    helperText: { ...typography.caption, color: palette.textSecondary, lineHeight: 19 },
    buttonContent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
    sessionMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
    sessionMetaText: { ...typography.caption, color: palette.textSecondary, marginRight: spacing.sm },
    openClass: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
    refreshButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, borderWidth: 1, borderColor: palette.borderStrong, backgroundColor: palette.surface, borderRadius: radii.md, minHeight: 44 },
    sectionTitle: { ...typography.subtitle, color: palette.textPrimary },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
    chip: {
      ...typography.caption,
      backgroundColor: palette.surfaceMuted,
      color: palette.textPrimary,
      borderRadius: radii.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    chat: { gap: spacing.sm },
    message: { borderLeftColor: palette.brand, borderLeftWidth: 2, paddingLeft: spacing.sm },
    messageName: { ...typography.label, color: palette.textPrimary },
    time: { color: palette.textMuted, fontWeight: '400' },
    messageText: { ...typography.body, color: palette.textSecondary },
    row: { flexDirection: 'row', gap: spacing.xs, alignItems: 'center' },
    rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    input: {
      flex: 1,
      minHeight: 44,
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: radii.md,
      color: palette.textPrimary,
      paddingHorizontal: spacing.sm,
      ...typography.body,
    },
    button: {
      minHeight: 44,
      borderRadius: radii.md,
      paddingHorizontal: spacing.md,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: palette.brand,
    },
    buttonText: { ...typography.label, color: palette.textPrimary },
    subcard: { gap: spacing.xs, borderTopWidth: 1, borderColor: palette.border, paddingTop: spacing.sm },
    cardTitle: { ...typography.label, color: palette.textPrimary },
    option: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    optionText: { ...typography.body, color: palette.textPrimary, flex: 1 },
    secondary: {
      borderWidth: 1,
      borderColor: palette.brand,
      borderRadius: radii.md,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      justifyContent: 'center',
      minHeight: 36,
    },
    secondaryText: { ...typography.label, color: palette.brand },
    error: { backgroundColor: palette.overlay, borderRadius: radii.md, padding: spacing.sm },
    errorText: { ...typography.body, color: palette.danger },
    notice: {
      backgroundColor: palette.surfaceMuted,
      borderRadius: radii.md,
      padding: spacing.sm,
    },
    noticeText: { ...typography.caption, color: palette.textSecondary },
    sessionCard: {
      gap: spacing.sm,
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: radii.md,
      padding: spacing.md,
      backgroundColor: palette.surface,
    },
    sessionIdentity: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1 },
    sessionIcon: { width: 42, height: 42, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.surfaceMuted },
    sessionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    badge: {
      ...typography.caption,
      color: palette.textSecondary,
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: radii.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
    },
    badgeLive: { color: palette.success, borderColor: palette.success },
    linkText: { ...typography.label, color: palette.brand },
    disabled: { opacity: 0.5 },
    inlineLoading: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  });
