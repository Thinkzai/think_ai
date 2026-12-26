import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { apiData } from '@/api/http';
import { useTheme } from '@/theme/ThemeProvider';
import { UnsavedWarningModal } from '../components/UnsavedWarningModal';

type Preferences = {
  inAppEnabled: boolean; emailEnabled: boolean; pushEnabled: boolean; smsEnabled: boolean;
  categories: Record<'courseUpdates' | 'forumReplies' | 'paymentAlerts' | 'systemAnnouncements' | 'liveSessions', boolean>;
};

const channels: [keyof Omit<Preferences, 'categories'>, string][] = [
  ['inAppEnabled', 'In-app'], ['emailEnabled', 'Email'], ['pushEnabled', 'Push'], ['smsEnabled', 'SMS'],
];
const categories: [keyof Preferences['categories'], string][] = [
  ['courseUpdates', 'Course updates'], ['forumReplies', 'Forum replies'], ['paymentAlerts', 'Payment alerts'],
  ['systemAnnouncements', 'Announcements'], ['liveSessions', 'Live sessions'],
];

export function LmsNotificationPreferences({ userId }: { userId: string }) {
  const navigation = useNavigation<any>();
  const { palette } = useTheme();
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [original, setOriginal] = useState<Preferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [warning, setWarning] = useState(false);
  const pendingAction = useRef<any>(null);
  const allowExit = useRef(false);
  const revision = useRef(0);
  const changed = prefs !== null && JSON.stringify(prefs) !== JSON.stringify(original);

  const load = useCallback(async () => {
    const current = ++revision.current;
    setLoading(true); setError(null);
    try {
      const result = await apiData<Preferences>(`/v1/users/${encodeURIComponent(userId)}/notification-preferences`);
      if (current !== revision.current) return;
      const next: Preferences = { inAppEnabled: result.inAppEnabled, emailEnabled: result.emailEnabled,
        pushEnabled: result.pushEnabled, smsEnabled: result.smsEnabled, categories: result.categories };
      setPrefs(next); setOriginal(next);
    } catch (cause) {
      if (current === revision.current) setError(cause instanceof Error ? cause.message : 'Could not load preferences.');
    } finally { if (current === revision.current) setLoading(false); }
  }, [userId]);

  useEffect(() => { void load(); return () => { revision.current += 1; }; }, [load]);
  useFocusEffect(useCallback(() => navigation.addListener('beforeRemove', (event: any) => {
    if (!changed || allowExit.current) return;
    event.preventDefault(); pendingAction.current = event.data.action; setWarning(true);
  }), [changed, navigation]));

  const save = async () => {
    if (!prefs || saving) return;
    const current = revision.current;
    setSaving(true); setError(null); setSaved(false);
    try {
      const result = await apiData<Preferences>(`/v1/users/${encodeURIComponent(userId)}/notification-preferences`, { method: 'PATCH', body: prefs });
      if (current !== revision.current) return;
      const next: Preferences = { inAppEnabled: result.inAppEnabled, emailEnabled: result.emailEnabled,
        pushEnabled: result.pushEnabled, smsEnabled: result.smsEnabled, categories: result.categories };
      setPrefs(next); setOriginal(next); setSaved(true);
    } catch (cause) {
      if (current === revision.current) setError(cause instanceof Error ? cause.message : 'Could not save preferences.');
    } finally { if (current === revision.current) setSaving(false); }
  };

  return <ScrollView contentContainerStyle={styles.content} testID="lms-notification-preferences">
    <Text accessibilityRole="header" style={[styles.heading, { color: palette.textPrimary }]}>Notification preferences</Text>
    <Text style={{ color: palette.textSecondary }}>Choose delivery channels and the updates you want to receive.</Text>
    {loading ? <ActivityIndicator accessibilityLabel="Loading notification preferences" /> : null}
    {error ? <Text accessibilityRole="alert" style={{ color: palette.danger }} testID="notification-preferences-error">{error}</Text> : null}
    {!loading && !prefs ? <Pressable accessibilityRole="button" onPress={() => void load()} style={styles.button}><Text style={{ color: palette.brand }}>Try again</Text></Pressable> : null}
    {prefs ? <>
      <Text accessibilityRole="header" style={[styles.subheading, { color: palette.textPrimary }]}>Delivery channels</Text>
      {channels.map(([key, label]) => <View key={key} style={[styles.row, { borderColor: palette.border }]}>
        <Text style={{ color: palette.textPrimary }}>{label}</Text>
        <Switch accessibilityLabel={label} disabled={saving} value={prefs[key]} onValueChange={(value) => { setSaved(false); setPrefs({ ...prefs, [key]: value }); }} />
      </View>)}
      <Text accessibilityRole="header" style={[styles.subheading, { color: palette.textPrimary }]}>Updates</Text>
      {categories.map(([key, label]) => <View key={key} style={[styles.row, { borderColor: palette.border }]}>
        <Text style={{ color: palette.textPrimary }}>{label}</Text>
        <Switch accessibilityLabel={label} disabled={saving} value={prefs.categories[key]} onValueChange={(value) => { setSaved(false); setPrefs({ ...prefs, categories: { ...prefs.categories, [key]: value } }); }} />
      </View>)}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !changed || saving }} disabled={!changed || saving} onPress={() => void save()} style={[styles.button, { backgroundColor: palette.brand, opacity: !changed || saving ? 0.5 : 1 }]} testID="lms-preferences-save">
        <Text style={{ color: palette.textOnBrand }}>{saving ? 'Saving…' : 'Save preferences'}</Text>
      </Pressable>
      {saved ? <Text accessibilityLiveRegion="polite" style={{ color: palette.success }}>Preferences saved.</Text> : null}
    </> : null}
    <UnsavedWarningModal visible={warning} onCancel={() => { setWarning(false); pendingAction.current = null; }} onDiscard={() => {
      setWarning(false); allowExit.current = true; const action = pendingAction.current; pendingAction.current = null; if (action) navigation.dispatch(action);
    }} />
  </ScrollView>;
}

const styles = StyleSheet.create({ content: { padding: 20, gap: 12 }, heading: { fontSize: 24, fontWeight: '700' },
  subheading: { fontSize: 18, fontWeight: '600', marginTop: 12 }, row: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1 },
  button: { minHeight: 48, justifyContent: 'center', alignItems: 'center', padding: 10, borderRadius: 12 } });
