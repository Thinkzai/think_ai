import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '@/api/http';
import { getRbacMatrix, saveRbacOverride, saveRbacPermission, type RbacMatrix } from '@/api/staffApi';
import type { ScreenProps } from '@/navigation/types';
import { radii, spacing, typography, type Palette } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { applyChange, copyDraft, listChanges, resolveDraft, type RbacChange, type RbacDraft } from './rbacDraft';

function confirmAction(title: string, message: string, action: () => void) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    if (window.confirm(`${title}\n\n${message}`)) action();
    return;
  }
  Alert.alert(title, message, [{ text: 'Cancel', style: 'cancel' }, { text: 'Confirm', onPress: action }]);
}

export function RbacMatrixScreen({ navigation }: ScreenProps<'RbacMatrix'>) {
  const styles = useThemedStyles(createStyles);
  const [matrix, setMatrix] = useState<RbacMatrix | null>(null);
  const [baseline, setBaseline] = useState<RbacDraft | null>(null);
  const [draft, setDraft] = useState<RbacDraft | null>(null);
  const [role, setRole] = useState('');
  const [notice, setNotice] = useState('Loading role permissions…');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const allowLeave = useRef(false);
  const changes = useMemo(() => matrix && baseline && draft ? listChanges(matrix, baseline, draft) : [], [matrix, baseline, draft]);
  const dirty = changes.length > 0;

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const next = await getRbacMatrix();
      setMatrix(next); setBaseline(copyDraft(next)); setDraft(copyDraft(next));
      setRole((current) => next.roles.includes(current) ? current : next.roles[0] || '');
      setNotice('Loaded current permissions. Changes may reset when the server restarts.');
    } catch (error) { setNotice(error instanceof ApiError ? error.message : 'Could not load role permissions.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => navigation.addListener('beforeRemove', (event) => {
    if ((!dirty && !saving) || allowLeave.current) return;
    event.preventDefault();
    if (saving) { setNotice('Wait for the current save to finish.'); return; }
    confirmAction('Discard unsaved changes?', 'Your permission changes have not been saved.', () => {
      allowLeave.current = true; navigation.dispatch(event.data.action);
    });
  }), [navigation, dirty, saving]);
  useEffect(() => {
    if (Platform.OS !== 'web' || (!dirty && !saving) || typeof window === 'undefined') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, saving]);

  const stage = (change: RbacChange) => setDraft((current) => current ? applyChange(current, change) : current);
  const discard = () => { if (baseline) { setDraft(copyDraft(baseline)); setNotice('Unsaved changes discarded.'); } };
  const save = async () => {
    if (!matrix || !baseline || !draft || !changes.length || busy) return;
    setBusy(true); setSaving(true);
    let saved = copyDraft(baseline);
    try {
      const latest = await getRbacMatrix();
      const sameShape = JSON.stringify(latest.roles) === JSON.stringify(matrix.roles) && JSON.stringify(latest.permissions) === JSON.stringify(matrix.permissions) && JSON.stringify(latest.inheritance) === JSON.stringify(matrix.inheritance);
      if (!sameShape || listChanges(matrix, baseline, latest).length) {
        setNotice('Permissions changed on the server. Discard your edits and reload before saving.');
        return;
      }
      for (const change of changes) {
        if (change.kind === 'grant') await saveRbacPermission(change.role, change.permission, change.granted);
        else await saveRbacOverride(change.role, change.permission, change.effect);
        saved = applyChange(saved, change);
        setBaseline(copyDraft(saved));
      }
      setNotice('Changes saved on this server. They may reset on restart.');
    } catch (error) {
      setBaseline(copyDraft(saved));
      setNotice(`${error instanceof ApiError ? error.message : 'Could not save all changes.'} Successfully saved changes remain applied; review and retry the remaining changes.`);
    } finally { setBusy(false); setSaving(false); }
  };

  return <SafeAreaView edges={['top', 'left', 'right']} style={styles.safe}>
    <ScrollView contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={styles.title}>Role permissions</Text>
      <Text style={styles.note}>{notice}</Text>
      <Text style={styles.warning}>Permission changes affect access. The current server stores them in memory and may reset them on restart.</Text>
      {matrix && draft ? <>
        <Text style={styles.section}>Choose role</Text>
        <View style={styles.tabs}>{matrix.roles.map((item) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: role === item, disabled: busy }} disabled={busy} key={item} onPress={() => setRole(item)} style={[styles.tab, role === item && styles.activeTab]}><Text style={[styles.tabText, role === item && styles.activeText]}>{item}</Text></Pressable>)}</View>
        <Text style={styles.note}>{dirty ? `${changes.length} unsaved change${changes.length === 1 ? '' : 's'}` : 'No unsaved changes'}</Text>
        {matrix.permissions.map((permission) => {
          const resolution = resolveDraft(matrix, draft, role, permission);
          const direct = (draft.grants[role] ?? []).includes(permission);
          const withoutOverride = applyChange(draft, { kind: 'override', role, permission, effect: null });
          const inherited = resolveDraft(matrix, withoutOverride, role, permission).source === 'inherited';
          const effect = draft.overrides[role]?.[permission] ?? null;
          return <View key={permission} style={styles.permission}>
            <Text style={styles.permissionName}>{permission}</Text>
            <Text style={resolution.allowed ? styles.granted : styles.denied}>{resolution.allowed ? 'Allowed' : 'Denied'} · {resolution.source === 'inherited' ? `Inherited from ${resolution.from}` : resolution.source}</Text>
            <Pressable accessibilityRole="switch" accessibilityLabel={`Direct grant ${permission} for ${role}`} accessibilityState={{ checked: direct, disabled: busy || inherited }} disabled={busy || inherited} onPress={() => stage({ kind: 'grant', role, permission, granted: !direct })} style={[styles.choice, inherited && styles.locked]}><Text style={styles.choiceText}>{inherited ? 'Inherited — use override' : direct ? 'Direct grant: on' : 'Direct grant: off'}</Text></Pressable>
            <Text style={styles.note}>Override</Text>
            <View style={styles.tabs}>{([{ label: 'Default', value: null }, { label: 'Allow', value: 'allow' }, { label: 'Deny', value: 'deny' }] as const).map((option) => <Pressable key={option.label} accessibilityRole="radio" accessibilityLabel={`${option.label} override ${permission} for ${role}`} accessibilityState={{ checked: effect === option.value, disabled: busy }} disabled={busy} onPress={() => stage({ kind: 'override', role, permission, effect: option.value })} style={[styles.choice, effect === option.value && styles.chosen]}><Text style={styles.choiceText}>{option.label}</Text></Pressable>)}</View>
          </View>;
        })}
        <Pressable accessibilityRole="button" disabled={!dirty || busy} onPress={() => confirmAction('Save permission changes?', `Apply ${changes.length} change(s)? Changes are sent individually and may affect access immediately.`, () => void save())} style={[styles.primary, (!dirty || busy) && styles.locked]}><Text style={styles.primaryText}>{busy ? 'Working…' : 'Save changes'}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={!dirty || busy} onPress={() => confirmAction('Discard changes?', 'Your unsaved changes will be removed.', discard)} style={[styles.choice, (!dirty || busy) && styles.locked]}><Text style={styles.choiceText}>Discard changes</Text></Pressable>
      </> : null}
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => dirty ? confirmAction('Discard changes and reload?', 'Unsaved changes will be lost.', () => void load()) : void load()} style={styles.reload}><Text style={styles.reloadText}>Reload permissions</Text></Pressable>
    </ScrollView>
  </SafeAreaView>;
}
const createStyles = (palette: Palette) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.background }, content: { padding: spacing.md, gap: spacing.md },
  title: { ...typography.title, color: palette.textPrimary }, section: { ...typography.subtitle, color: palette.textPrimary }, note: { ...typography.body, color: palette.textSecondary }, warning: { ...typography.body, color: palette.danger },
  tabs: { flexDirection: 'row', gap: spacing.xs, flexWrap: 'wrap' }, tab: { padding: spacing.sm, borderRadius: radii.pill, backgroundColor: palette.surfaceMuted }, activeTab: { backgroundColor: palette.brand }, tabText: { ...typography.label, color: palette.textSecondary }, activeText: { color: '#ffffff' },
  permission: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: radii.md, padding: spacing.md, gap: spacing.sm }, permissionName: { ...typography.label, color: palette.textPrimary }, granted: { ...typography.label, color: palette.success }, denied: { ...typography.label, color: palette.danger },
  choice: { backgroundColor: palette.surfaceMuted, borderColor: palette.border, borderWidth: 1, borderRadius: radii.sm, padding: spacing.sm }, chosen: { borderColor: palette.brand, borderWidth: 2 }, choiceText: { ...typography.label, color: palette.textPrimary }, locked: { opacity: 0.45 }, primary: { backgroundColor: palette.brand, borderRadius: radii.md, padding: spacing.md, alignItems: 'center' }, primaryText: { ...typography.label, color: '#ffffff' }, reload: { borderColor: palette.brand, borderWidth: 1, borderRadius: radii.md, padding: spacing.md, alignItems: 'center' }, reloadText: { ...typography.label, color: palette.brand },
});
