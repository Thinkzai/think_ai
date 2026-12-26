import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError } from '@/api/http';
import { getLiveSession, listLiveSessions, type StudioSession } from '@/api/liveStudioApi';
import { getInstructorControls, saveInstructorControls, type InstructorControls } from '@/api/staffApi';
import type { ScreenProps } from '@/navigation/types';
import { radii, spacing, typography } from '@/theme/tokens';
import type { Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';

import { checklistItems } from './staffStorage';
import { ContentGeneratorModal } from './ContentGeneratorModal';

const initialControls: InstructorControls = {
  muted: false,
  chatDisabled: false,
  spotlight: false,
  recording: false,
};

export function InstructorControlsScreen({ route, navigation }: ScreenProps<'InstructorControls'>) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [sessions, setSessions] = useState<StudioSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(route.params?.sessionId ?? null);
  const [done, setDone] = useState<string[]>([]);
  const [controls, setControls] = useState<InstructorControls>(initialControls);
  const [notice, setNotice] = useState('Loading server-saved session preparation…');
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadVersion, setLoadVersion] = useState(0);
  const [sessionDetail, setSessionDetail] = useState<StudioSession | null>(null);
  const [summaryError, setSummaryError] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionError(null);
    try {
      setSessions(await listLiveSessions());
    } catch (error) {
      setSessionError(error instanceof ApiError ? error.message : 'Could not load live classes.');
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!sessionId) void loadSessions();
  }, [sessionId, loadSessions]);

  useEffect(() => {
    const next = route.params?.sessionId;
    if (next) setSessionId(next);
  }, [route.params?.sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setReady(false);
    setLoadFailed(false);
    setSessionDetail(null);
    setSummaryError(false);
    void getLiveSession(sessionId).then((value) => { if (!cancelled) setSessionDetail(value); }).catch(() => { if (!cancelled) setSummaryError(true); });
    void (async () => {
      try {
        const value = await getInstructorControls(sessionId);
        if (cancelled) return;
        setDone(value.checklist);
        setControls(value.controls);
        setNotice(value.updatedAt ? 'Your checklist is up to date.' : 'Start your preparation checklist.');
      } catch (error) {
        if (cancelled) return;
        setNotice(error instanceof ApiError ? error.message : 'Could not load controls.');
        setLoadFailed(true);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, loadVersion]);

  const persist = async (nextDone: string[], nextControls: InstructorControls, label: string) => {
    if (!sessionId) return;
    const previousDone = done;
    setDone(nextDone);
    setControls(nextControls);
    setSaving(true);
    try {
      await saveInstructorControls(sessionId, nextDone, nextControls);
      setNotice(`${label} saved for your account.`);
    } catch (error) {
      setDone(previousDone);
      setNotice(error instanceof ApiError ? error.message : 'Save failed. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const toggleCheck = (item: string) => {
    const next = done.includes(item) ? done.filter((value) => value !== item) : [...done, item];
    void persist(next, controls, 'Checklist');
  };

  if (!sessionId) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>Instructor controls</Text>
          <Text style={styles.note}>
            Choose the live class you want to prepare and manage. Your checklist is saved to your account.
          </Text>
          {sessionError ? <Text style={styles.errorText}>{sessionError}</Text> : null}
          {sessionsLoading ? (
            <View style={styles.loading}>
              <ActivityIndicator color={palette.brand} />
              <Text style={styles.note}>Loading live classes…</Text>
            </View>
          ) : sessions.length === 0 ? (
            <Text style={styles.note}>
              No live classes exist yet. Create one from Live Studio, then return here to prepare it.
            </Text>
          ) : (
            sessions.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => setSessionId(item.id)}
                style={styles.item}
                accessibilityRole="button"
              >
                <Text style={styles.itemText}>{item.title}</Text>
                <Text style={styles.progress}>
                  {item.status.toUpperCase()} · {item.scheduledAt ? new Date(item.scheduledAt).toLocaleString() : 'No start time'}
                </Text>
              </Pressable>
            ))
          )}
          <Pressable onPress={() => void loadSessions()} style={styles.control}>
            <Text style={styles.controlText}>Refresh live classes</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (!ready) {
    return (
      <SafeAreaView style={styles.loading}>
        <ActivityIndicator color={palette.brand} />
        <Text style={styles.note}>Loading session preparation…</Text>
      </SafeAreaView>
    );
  }

  if (loadFailed) {
    return <SafeAreaView style={styles.loading}><Text style={styles.errorText}>{notice}</Text><Pressable accessibilityRole="button" onPress={() => setLoadVersion((value) => value + 1)} style={styles.control}><Text style={styles.controlText}>Retry</Text></Pressable><Pressable accessibilityRole="button" onPress={() => setSessionId(null)} style={styles.secondary}><Text style={styles.secondaryText}>Choose another class</Text></Pressable></SafeAreaView>;
  }

  const selected = sessions.find((item) => item.id === sessionId);

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Instructor controls</Text>
        <Text style={styles.note}>{saving ? 'Saving…' : notice}</Text>
        <View style={styles.sessionRow}>
          <Text style={styles.progress}>{selected ? selected.title : sessionId}</Text>
          <Pressable disabled={saving} onPress={() => setSessionId(null)} style={styles.secondary} accessibilityRole="button" accessibilityState={{ disabled: saving }}>
            <Text style={styles.secondaryText}>Change class</Text>
          </Pressable>
        </View>
        <Text style={styles.section}>Session preparation</Text>
        {checklistItems.map((item) => (
          <Pressable
            disabled={saving}
            key={item}
            onPress={() => toggleCheck(item)}
            style={styles.item}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: done.includes(item), disabled: saving }}
          >
            <Text style={done.includes(item) ? styles.done : styles.itemText}>
              {done.includes(item) ? '✓ ' : '○ '}
              {item}
            </Text>
          </Pressable>
        ))}
        <Text style={styles.progress}>
          {done.length} of {checklistItems.length} checks complete
        </Text>
        <Text style={styles.section}>Live controls</Text>
        <Text style={styles.note}>Use the meeting room for live moderator actions. Availability depends on your Jitsi permissions and server configuration.</Text>
        <Control label="Open live class" onPress={() => navigation.navigate('LiveStudio', { sessionId })} />
        <Text style={styles.section}>Content generator</Text>
        <Control label="Generate a content draft" onPress={() => setGeneratorOpen(true)} />
        <Text style={styles.section}>Post-session summary</Text>
        <View style={styles.summary}>
          {summaryError ? <Text style={styles.errorText}>Could not load session details.</Text> : !sessionDetail ? <Text style={styles.summaryText}>Loading session details…</Text> : <>
            <Text style={styles.summaryText}>Status: {sessionDetail.status}</Text>
            <Text style={styles.summaryText}>Participants recorded: {sessionDetail.attendees.length}</Text>
            <Text style={styles.summaryText}>Polls: {sessionDetail.polls.length} · Messages: {sessionDetail.messages.filter((item) => !item.deleted).length}</Text>
          </>}
        </View>
      </ScrollView>
      <ContentGeneratorModal visible={generatorOpen} onClose={() => setGeneratorOpen(false)} />
    </SafeAreaView>
  );
}

function Control({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.control}>
      <Text style={styles.controlText}>{label}</Text>
    </Pressable>
  );
}

const createStyles = (palette: Palette) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: palette.background },
    content: { padding: spacing.md, gap: spacing.sm },
    title: { ...typography.title, color: palette.textPrimary },
    note: { ...typography.body, color: palette.textSecondary },
    errorText: { ...typography.body, color: palette.danger },
    loading: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.md,
      backgroundColor: palette.background,
    },
    sessionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    section: { ...typography.subtitle, color: palette.textPrimary, marginTop: spacing.md },
    item: {
      backgroundColor: palette.surface,
      borderColor: palette.border,
      borderWidth: 1,
      borderRadius: radii.sm,
      padding: spacing.md,
    },
    itemText: { ...typography.body, color: palette.textPrimary },
    done: { ...typography.body, color: palette.success, textDecorationLine: 'line-through' },
    progress: { ...typography.caption, color: palette.brand },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    control: {
      width: '48%',
      minHeight: 64,
      justifyContent: 'center',
      padding: spacing.sm,
      borderRadius: radii.md,
      backgroundColor: palette.surfaceMuted,
    },
    controlText: { ...typography.label, color: palette.brand },
    secondary: {
      borderWidth: 1,
      borderColor: palette.brand,
      borderRadius: radii.md,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    secondaryText: { ...typography.label, color: palette.brand },
    summary: {
      backgroundColor: palette.surface,
      borderColor: palette.border,
      borderWidth: 1,
      borderRadius: radii.md,
      padding: spacing.md,
      gap: spacing.xs,
    },
    summaryText: { ...typography.body, color: palette.textSecondary },
  });
