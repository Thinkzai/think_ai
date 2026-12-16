import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { apiData, apiRequest } from '@/api/http';
import { CopilotFeedback } from './CopilotFeedback';
import { SafeAreaView } from 'react-native-safe-area-context';
import { radii, spacing, typography, type Palette } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { formatCopilotDraft } from './formatCopilotDraft';

type DraftType = 'mcq' | 'prompt' | 'outline';
type DraftResponse = { draft: unknown; raw?: string; aiDrafted: boolean; responseId?: string; metadata?: { model?: string } };
type SavedDraft = { id: number; topic: string; contentType: DraftType; content: string };

export function CopilotDraftModal() {
  const styles = useThemedStyles(createStyles);
  const [visible, setVisible] = useState(false);
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<DraftType>('mcq');
  const [draft, setDraft] = useState('');
  const [baselineDraft, setBaselineDraft] = useState('');
  const [confirmRegeneration, setConfirmRegeneration] = useState(false);
  const [isDemoDraft, setIsDemoDraft] = useState(false);
  const [sourceUnknown, setSourceUnknown] = useState(false);
  const [draftSource, setDraftSource] = useState<{ topic: string; contentType: DraftType } | null>(null);
  const [responseId, setResponseId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savedDrafts, setSavedDrafts] = useState<SavedDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<SavedDraft | null>(null);
  const operationRef = useRef(false);
  const loadDrafts = async () => {
    try { setSavedDrafts(await apiData<SavedDraft[]>('/copilot/drafts')); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to load drafts.'); }
  };
  const saveDraft = async () => {
    if (operationRef.current) return;
    if (!draft.trim()) { setError('There is no draft to save.'); return; }
    if (!draftSource || draftSource.topic !== topic.trim() || draftSource.contentType !== kind) {
      setError('Restore the draft’s original topic and content type, or generate a new draft.'); return;
    }
    operationRef.current = true;
    setSaving(true); setError(''); setNotice('');
    try {
      await apiData<SavedDraft>('/copilot/drafts', { method: 'POST', body: { topic: topic.trim(), contentType: kind, content: draft } });
      setBaselineDraft(draft); setNotice('Saved as a private AI draft. It has not been published.');
      await loadDrafts();
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to save draft.'); }
    finally { operationRef.current = false; setSaving(false); }
  };
  const openSavedDraft = (item: SavedDraft) => {
    setTopic(item.topic); setKind(item.contentType); setDraft(item.content); setBaselineDraft(item.content); setConfirmRegeneration(false); setIsDemoDraft(false); setSourceUnknown(true);
    setDraftSource({ topic: item.topic, contentType: item.contentType }); setResponseId(null); setError(''); setPendingDraft(null); setNotice('Loaded private AI draft.');
  };
  const generate = async () => {
    if (operationRef.current) return;
    const requestedTopic = topic.trim(); const requestedKind = kind;
    if (requestedTopic.length < 10) { setError('Enter a topic of at least 10 characters.'); return; }
    operationRef.current = true;
    setLoading(true); setError(''); setNotice('');
    try {
      const result = await apiData<DraftResponse>('/copilot/generate', { method: 'POST', body: { topic: requestedTopic, contentType: requestedKind } });
      if (!result.aiDrafted || (result.draft == null && !result.raw?.trim())) throw new Error('The server returned an empty draft.');
      const generated = result.draft == null ? result.raw! : formatCopilotDraft(result.draft, requestedKind);
      setDraft(generated); setBaselineDraft(generated); setPendingDraft(null);
      setIsDemoDraft(result.metadata?.model === 'thinkz-mock-llm-v1');
      setSourceUnknown(typeof result.metadata?.model !== 'string' || !result.metadata.model.trim());
      setDraftSource({ topic: requestedTopic, contentType: requestedKind });
      setNotice('');
      setResponseId(result.responseId ?? null);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unable to generate draft.';
      setError(draft ? `${message} The previous draft is still shown; no new draft was generated.` : message);
    }
    finally { operationRef.current = false; setLoading(false); }
  };
  return <>
    <Pressable onPress={() => { setVisible(true); void loadDrafts(); }} accessibilityRole="button" style={styles.button}><Text style={styles.text}>Generate content with Copilot</Text></Pressable>
    <Modal visible={visible} animationType="slide" onRequestClose={() => setVisible(false)}>
      <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title} accessibilityRole="header">AI content draft</Text>
        <Text style={styles.text}>Topic</Text>
        <TextInput value={topic} onChangeText={value => { setTopic(value); setNotice(''); }} editable={!loading && !saving} maxLength={300} accessibilityLabel="Topic" style={styles.input} />
        <Text style={styles.text}>Content type</Text>
        <View style={styles.row}>{(['mcq', 'prompt', 'outline'] as const).map((item) => <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: kind === item }} disabled={loading || saving} onPress={() => { setKind(item); setNotice(''); }} style={[styles.button, kind === item && styles.selected]}><Text style={[styles.text, kind === item && styles.selectedText]}>{item.toUpperCase()}</Text></Pressable>)}</View>
        <Pressable onPress={() => { if (draft !== baselineDraft) setConfirmRegeneration(true); else void generate(); }} disabled={loading || saving} style={styles.button} accessibilityRole="button"><Text style={styles.text}>{draft ? 'Regenerate draft' : 'Generate draft'}</Text></Pressable>
        {confirmRegeneration ? <View><Text accessibilityRole="alert" style={styles.error}>Regenerating will replace your edits. Continue?</Text><Pressable accessibilityRole="button" disabled={loading || saving} onPress={() => { setConfirmRegeneration(false); void generate(); }} style={styles.button}><Text style={styles.text}>Replace edits and regenerate</Text></Pressable><Pressable accessibilityRole="button" onPress={() => setConfirmRegeneration(false)} style={styles.button}><Text style={styles.text}>Keep edits</Text></Pressable></View> : null}
        {loading ? <ActivityIndicator accessibilityLabel="Generating draft" /> : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {draft && isDemoDraft ? <Text accessibilityRole="alert" style={styles.error}>Demo response: this draft uses a mock AI model and may contain placeholder content.</Text> : null}
        {draft && sourceUnknown ? <Text accessibilityRole="alert" style={styles.error}>The model source of this draft is not recorded. It may contain demo content; review it before use.</Text> : null}
        {draft ? <><Text style={styles.text}>AI-generated draft - review and edit before use</Text><TextInput accessibilityLabel="Edit AI-generated draft" multiline value={draft} editable={!loading && !saving} onChangeText={value => { setDraft(value); setNotice(''); }} style={[styles.input, styles.editor]} /><Pressable onPress={() => void saveDraft()} disabled={loading || saving} accessibilityRole="button" style={styles.button}><Text style={styles.text}>{saving ? 'Saving...' : 'Save private draft'}</Text></Pressable></> : null}
        {draft && responseId ? <CopilotFeedback responseId={responseId} onSubmit={async feedback => { await apiRequest('/copilot/feedback', { method: 'POST', body: feedback }); }} /> : null}
        {notice ? <Text accessibilityLiveRegion="polite" style={styles.text}>{notice}</Text> : null}
        {savedDrafts.length ? <Text style={styles.text}>Your saved private drafts</Text> : null}
        {savedDrafts.map((item) => <Pressable key={item.id} accessibilityRole="button" disabled={loading || saving} style={styles.button} onPress={() => { if (draft && (draft !== item.content || topic.trim() !== item.topic || kind !== item.contentType)) setPendingDraft(item); else openSavedDraft(item); }}><Text style={styles.text}>{item.topic} ({item.contentType})</Text></Pressable>)}
        {pendingDraft ? <View><Text accessibilityRole="alert" style={styles.error}>Open saved draft and replace the current text?</Text><Pressable accessibilityRole="button" disabled={loading || saving} onPress={() => openSavedDraft(pendingDraft)} style={styles.button}><Text style={styles.text}>Open saved draft</Text></Pressable><Pressable accessibilityRole="button" onPress={() => setPendingDraft(null)} style={styles.button}><Text style={styles.text}>Keep current text</Text></Pressable></View> : null}
        <Pressable onPress={() => setVisible(false)} accessibilityRole="button" style={styles.button}><Text style={styles.text}>Close</Text></Pressable>
      </ScrollView>
      </SafeAreaView>
    </Modal>
  </>;
}
const createStyles = (palette: Palette) => StyleSheet.create({ safe: { flex: 1, backgroundColor: palette.background }, container: { padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.md, backgroundColor: palette.background, flexGrow: 1 }, title: { ...typography.title, color: palette.textPrimary }, text: { ...typography.body, color: palette.textPrimary }, input: { ...typography.body, color: palette.textPrimary, backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: radii.md, minHeight: 48, padding: spacing.sm }, editor: { minHeight: 200, textAlignVertical: 'top' }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, button: { backgroundColor: palette.surfaceMuted, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radii.pill, minHeight: 48, justifyContent: 'center' }, selected: { backgroundColor: palette.brand }, selectedText: { color: palette.textOnBrand }, error: { ...typography.caption, color: palette.danger } });
