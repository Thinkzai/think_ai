import { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { apiData, ApiError } from '@/api/http';
import { radii, spacing, typography, type Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';

type DraftType = 'outline' | 'mcq' | 'prompt';
type DraftResponse = { structured: boolean; draft: unknown; raw?: string };

export function ContentGeneratorModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [topic, setTopic] = useState('');
  const [context, setContext] = useState('');
  const [contentType, setContentType] = useState<DraftType>('outline');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const generate = async () => {
    if (busy) return;
    if (topic.trim().length < 3) { setError('Enter a topic with at least 3 characters.'); return; }
    setBusy(true); setError('');
    try {
      const result = await apiData<DraftResponse>('/copilot/generate', {
        method: 'POST', body: { topic: topic.trim(), contentType, additionalContext: context.trim() },
      });
      setDraft(result.structured ? JSON.stringify(result.draft, null, 2) : result.raw || '');
      if (!result.structured) setError('The response could not be structured. Review the text carefully.');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not generate the draft. Please try again.');
    } finally { setBusy(false); }
  };

  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
    <View style={styles.page}><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={styles.title}>Generate content</Text>
      <Text style={styles.note}>Create an AI draft for review. Generated content is not saved or published automatically.</Text>
      <Text style={styles.label}>Topic</Text>
      <TextInput accessibilityLabel="Topic" value={topic} onChangeText={setTopic} maxLength={300} placeholder="What is the lesson about?" placeholderTextColor={palette.textSecondary} style={styles.input} />
      <Text style={styles.label}>Content type</Text>
      <View style={styles.row}>{(['outline', 'mcq', 'prompt'] as const).map((type) => <Pressable key={type} accessibilityRole="radio" accessibilityState={{ checked: type === contentType }} onPress={() => setContentType(type)} style={[styles.choice, type === contentType && styles.selected]}><Text style={styles.choiceText}>{type === 'mcq' ? 'MCQ' : type === 'outline' ? 'Outline' : 'Prompt'}</Text></Pressable>)}</View>
      <Text style={styles.label}>Additional context (optional)</Text>
      <TextInput accessibilityLabel="Additional context" value={context} onChangeText={setContext} maxLength={4000} multiline style={[styles.input, styles.multiline]} />
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => void generate()} style={styles.button}>{busy ? <ActivityIndicator color={palette.textPrimary} /> : <Text style={styles.buttonText}>{draft ? 'Regenerate draft' : 'Generate draft'}</Text>}</Pressable>
      {draft ? <><Text style={styles.label}>Review and edit draft</Text><TextInput accessibilityLabel="Generated draft" value={draft} onChangeText={setDraft} multiline style={[styles.input, styles.draft]} /></> : null}
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.choice}><Text style={styles.choiceText}>Close</Text></Pressable>
    </ScrollView></View>
  </Modal>;
}

const createStyles = (palette: Palette) => StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.background },
  content: { padding: spacing.md, gap: spacing.sm },
  title: { ...typography.title, color: palette.textPrimary },
  note: { ...typography.body, color: palette.textSecondary },
  label: { ...typography.label, color: palette.textPrimary, marginTop: spacing.sm },
  input: { ...typography.body, color: palette.textPrimary, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: radii.sm, padding: spacing.sm },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  draft: { minHeight: 180, textAlignVertical: 'top' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  choice: { padding: spacing.sm, borderWidth: 1, borderColor: palette.border, borderRadius: radii.sm, backgroundColor: palette.surfaceMuted },
  selected: { borderColor: palette.brand, borderWidth: 2 },
  choiceText: { ...typography.label, color: palette.textPrimary },
  button: { backgroundColor: palette.brand, borderRadius: radii.sm, padding: spacing.md, alignItems: 'center' },
  buttonText: { ...typography.label, color: '#ffffff' },
  error: { ...typography.body, color: palette.danger },
});
