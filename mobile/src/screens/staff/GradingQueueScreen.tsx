import { useEffect, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, apiData, apiRequest } from '@/api/http';
import { bulkGradeSubmissions, getGradingQueue, gradeSubmission, type GradingSubmission } from '@/api/staffApi';
import { radii, spacing, typography } from '@/theme/tokens';
import type { Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { CopilotFeedback } from './CopilotFeedback';
import { StaffScreenIntro } from './StaffScreenIntro';
import { GradingDeadlineEditor } from './GradingDeadlineEditor';

function compareDeadlines(a: GradingSubmission, b: GradingSubmission) {
  const due = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : Infinity;
  const first = due(a.gradingDeadline);
  const second = due(b.gradingDeadline);
  if (first !== second) return first - second;
  const submittedA = Date.parse(a.submittedAt) || 0;
  const submittedB = Date.parse(b.submittedAt) || 0;
  return submittedA - submittedB || a.id - b.id;
}

export function GradingQueueScreen() {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [grades, setGrades] = useState<GradingSubmission[]>([]);
  const [drafts, setDrafts] = useState<Record<number, { score: string; feedback: string }>>({});
  const [notice, setNotice] = useState('Loading submitted assessments…');
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const savingRef = useRef(new Set<number>());
  const bulkSavingRef = useRef(false);
  const loadingRef = useRef(false);
  const suggestingRef = useRef(new Set<number>());
  const [selected, setSelected] = useState<number[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [assisted, setAssisted] = useState<Record<number, boolean>>({});
  const [suggestions, setSuggestions] = useState<Record<number, string | undefined>>({});
  const [confidence, setConfidence] = useState<Record<number, number | undefined>>({});
  const [responseIds, setResponseIds] = useState<Record<number, string | undefined>>({});
  const [suggesting, setSuggesting] = useState<Record<number, boolean>>({});
  const [suggestionErrors, setSuggestionErrors] = useState<Record<number, string | undefined>>({});
  const requestSuggestion = async (row: GradingSubmission) => {
    const answer = row.codingAnswers?.[0];
    if (!answer || loadingRef.current || savingRef.current.has(row.id) || bulkSavingRef.current || suggestingRef.current.has(row.id)) return;
    suggestingRef.current.add(row.id);
    setSuggestionErrors(current => ({ ...current, [row.id]: undefined }));
    setSuggesting(current => ({ ...current, [row.id]: true }));
    try {
      const result = await apiData<{ hint: string; responseId?: string; confidence?: number }>('/copilot/hint', { method: 'POST', body: { codeSnippet: answer.code, language: answer.language, questionContext: answer.question, sessionId: `grading-${row.id}`, includeConfidence: true } });
      if (typeof result.hint !== 'string' || !result.hint.trim()) throw new Error('The AI suggestion was empty. Please try again.');
      setSuggestions(current => ({ ...current, [row.id]: result.hint }));
      setConfidence(current => ({ ...current, [row.id]: typeof result.confidence === 'number' && Number.isFinite(result.confidence) && result.confidence >= 0 && result.confidence <= 1 ? result.confidence : undefined }));
      setResponseIds(current => ({ ...current, [row.id]: result.responseId }));
      setNotice('Review the AI suggestion and select Apply before saving.');
    } catch (error) { setSuggestionErrors(current => ({ ...current, [row.id]: error instanceof Error ? error.message : 'Could not get AI feedback. Please try again.' })); }
    finally { suggestingRef.current.delete(row.id); setSuggesting(current => ({ ...current, [row.id]: false })); }
  };
  const disableSuggestion = (id: number) => {
    if (!assisted[id]) {
      setSuggestions(current => ({ ...current, [id]: undefined }));
      setConfidence(current => ({ ...current, [id]: undefined }));
      setResponseIds(current => ({ ...current, [id]: undefined }));
      return;
    }
    const clearFeedback = () => {
      patch(id, { feedback: '' });
      setAssisted((current) => ({ ...current, [id]: false }));
      setSuggestions(current => ({ ...current, [id]: undefined }));
      setConfidence(current => ({ ...current, [id]: undefined }));
      setResponseIds(current => ({ ...current, [id]: undefined }));
    };
    const message = 'Turning this off clears the current feedback for this submission.';
    if (Platform.OS === 'web') {
      if (globalThis.confirm(message)) clearFeedback();
      return;
    }
    Alert.alert('Remove AI feedback?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Clear feedback', style: 'destructive', onPress: clearFeedback },
    ]);
  };
  const load = async () => { if (loadingRef.current || savingRef.current.size || bulkSavingRef.current || suggestingRef.current.size) return; loadingRef.current = true; setRefreshing(true); try { const rows = await getGradingQueue(); setGrades(rows); setSelected([]); setSuggestions({}); setSuggestionErrors({}); setResponseIds({}); setAssisted(Object.fromEntries(rows.map((row) => [row.id, row.aiAssisted === true]))); setDrafts(Object.fromEntries(rows.map((row) => [row.id, { score: row.score == null ? '' : String(row.score), feedback: row.feedback ?? '' }]))); setNotice(rows.length ? 'Review a score and save feedback for each learner.' : 'There are no submitted assessments to grade.'); } catch (error) { setNotice(error instanceof ApiError ? error.message : 'Could not load submissions.'); } finally { loadingRef.current = false; setRefreshing(false); } };
  useEffect(() => { void load(); }, []);
  const refreshQueue = () => {
    if (loadingRef.current || savingRef.current.size || bulkSavingRef.current) return;
    const hasUnsaved = grades.some((row) => {
      const draft = drafts[row.id];
      return (draft && (draft.score !== (row.score == null ? '' : String(row.score)) || draft.feedback !== (row.feedback ?? ''))) ||
        (assisted[row.id] === true) !== (row.aiAssisted === true) || suggestions[row.id] !== undefined;
    });
    if (!hasUnsaved) { void load(); return; }
    const message = 'Refreshing will discard unsaved grades, feedback, and AI suggestions.';
    if (Platform.OS === 'web') {
      if (globalThis.confirm(message)) void load();
      return;
    }
    Alert.alert('Discard unsaved changes?', message, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard and refresh', style: 'destructive', onPress: () => void load() },
    ]);
  };
  const patch = (id: number, value: Partial<{ score: string; feedback: string }>) => setDrafts((current) => ({ ...current, [id]: { score: '', feedback: '', ...(current[id] ?? {}), ...value } }));
  const save = async (row: GradingSubmission) => { if (loadingRef.current || savingRef.current.has(row.id) || bulkSavingRef.current) return; const draft = drafts[row.id]; const score = draft?.score.trim() ? Number(draft.score) : NaN; if (!Number.isFinite(score) || score < 0 || score > row.totalMarks) { setNotice(`Enter a score between 0 and ${row.totalMarks}.`); return; } savingRef.current.add(row.id); setSaving(current => ({ ...current, [row.id]: true })); try { const updated = await gradeSubmission(row.id, score, draft?.feedback ?? '', assisted[row.id] === true); setGrades((rows) => rows.map((item) => item.id === row.id ? updated : item)); setNotice(`Grade saved for ${row.learnerName}.`); } catch (error) { setNotice(error instanceof ApiError ? error.message : 'Could not save grade.'); } finally { savingRef.current.delete(row.id); setSaving(current => ({ ...current, [row.id]: false })); } };
  const toggle = (id: number) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const updateDeadline = (id: number, gradingDeadline: string | null) => setGrades((current) => current.map((row) => row.id === id ? { ...row, gradingDeadline } : row).sort(compareDeadlines));
  const saveSelected = () => {
    if (loadingRef.current || savingRef.current.size || bulkSavingRef.current) return;
    if (!selected.length) { setNotice('Select submissions first.'); return; }
    const rows = grades.filter((row) => selected.includes(row.id));
    if (rows.some(row => suggesting[row.id])) { setNotice('Wait for AI feedback before saving selected grades.'); return; }
    for (const row of rows) { const raw = drafts[row.id]?.score; const score = raw?.trim() ? Number(raw) : NaN; if (!Number.isFinite(score) || score < 0 || score > row.totalMarks) { setNotice(`Check ${row.learnerName}'s score before batch saving.`); return; } }
    const saveSelected = () => void (async () => { if (loadingRef.current || savingRef.current.size || bulkSavingRef.current) return; bulkSavingRef.current = true; setBulkSaving(true); try { const updated = await bulkGradeSubmissions(rows.map((row) => ({ id: row.id, score: Number(drafts[row.id]?.score ?? ''), feedback: drafts[row.id]?.feedback ?? '', aiAssisted: assisted[row.id] === true }))); setGrades((current) => current.map((row) => updated.find((item) => item.id === row.id) ?? row)); setSelected([]); setNotice(`${updated.length} grades saved.`); } catch (error) { setNotice(error instanceof ApiError ? error.message : 'Could not save selected grades.'); } finally { bulkSavingRef.current = false; setBulkSaving(false); } })();
    const message = `This will grade ${rows.length} submission${rows.length === 1 ? '' : 's'} and cannot be undone.`;
    if (Platform.OS === 'web') {
      if (globalThis.confirm(message)) saveSelected();
      return;
    }
    Alert.alert('Save selected grades?', message, [{ text: 'Cancel', style: 'cancel' }, { text: 'Save grades', onPress: saveSelected }]);
  };
  return <SafeAreaView edges={['top','left','right']} style={styles.safe}><ScrollView contentContainerStyle={[styles.content, { width: '100%', maxWidth: 760, alignSelf: 'center', paddingBottom: spacing.xl }]} keyboardShouldPersistTaps="handled"><StaffScreenIntro title="Grading queue" description="Review submissions, scores and feedback for your learners." icon="checkmark-done-outline" /><Text accessibilityLiveRegion="polite" style={styles.note}>{notice}</Text><View style={styles.actions}><Pressable onPress={refreshQueue} disabled={refreshing || Object.values(saving).some(Boolean) || bulkSaving || Object.values(suggesting).some(Boolean)} style={[styles.refresh, (refreshing || Object.values(saving).some(Boolean) || bulkSaving || Object.values(suggesting).some(Boolean)) && styles.disabled]}><Text style={styles.refreshText}>Refresh queue</Text></Pressable><Pressable onPress={saveSelected} disabled={refreshing || bulkSaving || Object.values(saving).some(Boolean)} style={[styles.bulk, (!selected.length || refreshing || bulkSaving || Object.values(saving).some(Boolean)) && styles.disabled]}><Text style={styles.buttonText}>{bulkSaving ? 'Saving…' : `Save selected (${selected.length})`}</Text></Pressable></View>
    {grades.map((grade) => <View key={grade.id} style={[styles.card, selected.includes(grade.id) && styles.selected]}><Pressable onPress={() => toggle(grade.id)} disabled={refreshing} style={styles.selectRow}><Text style={styles.checkbox}>{selected.includes(grade.id) ? '✓' : ''}</Text><Text style={styles.name}>{grade.learnerName}</Text></Pressable><Text style={styles.assignment}>{grade.assessmentTitle} · / {grade.totalMarks}</Text><GradingDeadlineEditor id={grade.id} learnerName={grade.learnerName} deadline={grade.gradingDeadline} onSaved={updateDeadline} />{typeof grade.suggestedMcqScore === 'number' && Number.isFinite(grade.suggestedMcqScore) && grade.suggestedMcqScore >= 0 && grade.suggestedMcqScore <= grade.totalMarks ? <View><Text style={styles.note}>Evaluated MCQ score: {grade.suggestedMcqScore} / {grade.totalMarks}</Text><Pressable accessibilityRole="button" accessibilityLabel={`Use suggested MCQ score for ${grade.learnerName}`} disabled={refreshing || bulkSaving || saving[grade.id] === true || Boolean(drafts[grade.id]?.score.trim())} onPress={() => patch(grade.id, { score: String(grade.suggestedMcqScore) })} style={styles.refresh}><Text style={styles.buttonText}>Use suggested MCQ score</Text></Pressable><Text style={styles.note}>Clear the score field before using a suggestion.</Text></View> : null}{grade.codingAnswers?.length ? <View style={styles.selectRow}><Text style={styles.note}>AI feedback</Text><Switch accessibilityLabel="AI feedback" value={assisted[grade.id] === true || suggestions[grade.id] !== undefined} disabled={refreshing || bulkSaving || saving[grade.id] === true || suggesting[grade.id] === true} onValueChange={(enabled) => { if (enabled) void requestSuggestion(grade); else disableSuggestion(grade.id); }} /></View> : null}{suggesting[grade.id] ? <Text accessibilityLiveRegion="polite" style={styles.note}>Getting AI feedback…</Text> : null}{suggestionErrors[grade.id] ? <Text accessibilityRole="alert" style={[styles.note, { color: palette.danger }]}>{suggestionErrors[grade.id]}</Text> : null}{suggestions[grade.id] !== undefined ? <><Text style={styles.note}>Review and edit the AI suggestion before applying it.</Text><Text style={styles.note}>{confidence[grade.id] === undefined ? "Confidence unavailable" : `Model estimate (not calibrated): ${Math.round(confidence[grade.id]! * 100)}%`}</Text><TextInput accessibilityLabel={`AI suggestion for ${grade.learnerName}`} value={suggestions[grade.id] ?? ''} onChangeText={value => { setSuggestions(current => ({ ...current, [grade.id]: value })); setConfidence(current => ({ ...current, [grade.id]: undefined })); }} editable={!refreshing && !bulkSaving && saving[grade.id] !== true} multiline style={styles.feedback} /><Pressable accessibilityRole="button" disabled={refreshing || bulkSaving || saving[grade.id] === true || !suggestions[grade.id]?.trim()} onPress={() => { patch(grade.id, { feedback: suggestions[grade.id] ?? '' }); setAssisted(current => ({ ...current, [grade.id]: true })); setNotice('AI feedback applied. Review it before saving the grade.'); }} style={styles.button}><Text style={styles.buttonText}>Apply AI feedback</Text></Pressable></> : null}{responseIds[grade.id] ? <CopilotFeedback responseId={responseIds[grade.id]!} onSubmit={async feedback => { await apiRequest('/copilot/feedback', { method: 'POST', body: { responseId: feedback.responseId, rating: feedback.rating === 'up' ? 1 : -1 } }); }} /> : null}<TextInput accessibilityLabel={`Score for ${grade.learnerName}`} value={drafts[grade.id]?.score ?? ''} onChangeText={(score) => patch(grade.id, { score })} keyboardType="decimal-pad" maxLength={6} editable={!refreshing && !bulkSaving && saving[grade.id] !== true} style={styles.score} /><TextInput value={drafts[grade.id]?.feedback ?? ''} onChangeText={(feedback) => patch(grade.id, { feedback })} editable={!refreshing && !bulkSaving && saving[grade.id] !== true && !suggesting[grade.id]} placeholder="Feedback for learner" placeholderTextColor={palette.textMuted} multiline style={styles.feedback}/><Text style={styles.note}>Feedback templates (added to your draft)</Text><View style={styles.actions}>{[{ label: 'Strengths', text: 'You demonstrated a good understanding of the topic.' }, { label: 'Improve', text: 'Please review your answer and explain your reasoning in more detail.' }].map((template) => <Pressable key={template.label} accessibilityRole="button" accessibilityLabel={`Add ${template.label} feedback for ${grade.learnerName}`} disabled={refreshing || bulkSaving || saving[grade.id] === true || suggesting[grade.id] === true} onPress={() => { const current = drafts[grade.id]?.feedback ?? ''; patch(grade.id, { feedback: current.trim() ? `${current.trimEnd()}\n${template.text}` : template.text }); }} style={styles.refresh}><Text style={styles.buttonText}>{template.label}</Text></Pressable>)}</View><Pressable onPress={() => save(grade)} disabled={refreshing || bulkSaving || saving[grade.id] === true || suggesting[grade.id] === true} style={[styles.button, (refreshing || bulkSaving || saving[grade.id] === true || suggesting[grade.id]) && styles.disabled]}><Text style={styles.buttonText}>{saving[grade.id] === true ? 'Saving…' : 'Save grade'}</Text></Pressable></View>)}
  </ScrollView></SafeAreaView>;
}
const createStyles = (palette: Palette) => StyleSheet.create({safe:{flex:1,backgroundColor:palette.background},content:{padding:spacing.md,gap:spacing.md},title:{...typography.title,color:palette.textPrimary},note:{...typography.body,color:palette.textSecondary},actions:{flexDirection:'row',gap:spacing.xs},refresh:{flex:1,minHeight:48,backgroundColor:palette.brand,borderRadius:radii.pill,padding:spacing.sm,alignItems:'center',justifyContent:'center'},refreshText:{...typography.label,color:palette.textOnBrand},bulk:{flex:1,minHeight:48,backgroundColor:palette.brand,borderRadius:radii.pill,padding:spacing.sm,alignItems:'center',justifyContent:'center'},card:{backgroundColor:palette.surface,borderColor:palette.border,borderWidth:1,borderRadius:radii.lg,padding:spacing.md,gap:spacing.sm},selected:{borderColor:palette.brand},selectRow:{flexDirection:'row',gap:spacing.sm,alignItems:'center'},checkbox:{width:24,height:24,borderColor:palette.brand,borderWidth:1,borderRadius:radii.sm,textAlign:'center',color:palette.textPrimary,overflow:'hidden'},name:{...typography.subtitle,color:palette.textPrimary},assignment:{...typography.body,color:palette.textSecondary},score:{width:90,borderWidth:1,borderColor:palette.border,borderRadius:radii.sm,color:palette.textPrimary,padding:spacing.sm,marginTop:spacing.xs},feedback:{minHeight:80,borderWidth:1,borderColor:palette.border,borderRadius:radii.sm,color:palette.textPrimary,padding:spacing.sm,textAlignVertical:'top'},button:{backgroundColor:palette.brand,borderRadius:radii.pill,minHeight:48,padding:spacing.sm,alignItems:'center',justifyContent:'center'},buttonText:{...typography.label,color:palette.textOnBrand},disabled:{opacity:.45}});
