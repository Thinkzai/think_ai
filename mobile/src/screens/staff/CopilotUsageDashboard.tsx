import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { apiData } from '@/api/http';
import { AppButton } from '@/components/common/AppButton';
import { Card, Field, useLmsStyles } from '@/lms/ui';
import { exportCopilotUsage, type UsagePeriod } from './copilotUsageExport';
import { CopilotLatencyChart } from './CopilotLatencyChart';
import { CopilotFeedbackTrendChart } from './CopilotFeedbackTrendChart';
import { validateCopilotDateRange } from './validateCopilotDateRange';

type Usage = { periodDays: number; rangeFrom?: string; rangeTo?: string; activeUsers: { day: number; week: number; month: number }; latencyTrend: Array<{ day: string; feature: string; measuredCount: number; averageLatencyMs: number }>; feedbackTrend: Array<{ day: string; up: number; down: number; positivePercent: number }>; completedResponses: Array<{ feature: string; count: number; measuredLatencyCount: number; averageLatencyMs: number | null; promptTokens: number | null; promptTokenSamples: number; completionTokens: number | null; completionTokenSamples: number }> };
export function CopilotUsageDashboard() {
  const styles = useLmsStyles();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [period, setPeriod] = useState<UsagePeriod>({ days: 30 });
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false); const [rangeError, setRangeError] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const exportingRef = useRef(false);
  const [exportError, setExportError] = useState('');
  useEffect(() => {
    let mounted = true;
    setLoading(true); setRangeError(''); setLoadError(false);
    apiData<Usage>('/admin/copilot-analytics/usage-summary', { query: period }).then(value => { if (mounted) setUsage(value); }).catch(() => { if (mounted) setLoadError(true); }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [period, attempt]);
  if (!usage) return <Card>
    <Text style={styles.heading}>Copilot usage</Text>
    {loadError ? <>
      <Text style={styles.error} accessibilityRole="alert">Could not load Copilot usage. Please try again.</Text>
      <AppButton title="Retry" disabled={loading} onPress={() => setAttempt(value => value + 1)} />
    </> : <Text style={styles.muted}>Loading Copilot usage…</Text>}
  </Card>;
  return <Card>
    <Text style={styles.heading}>Copilot usage</Text>
    {loading ? <Text style={styles.muted}>Updating results; previous results are shown until loading finishes.</Text> : null}
    {loadError ? <>
      <Text style={styles.error} accessibilityRole="alert">Could not load the selected period. Showing the previous results.</Text>
      <AppButton title="Retry selected period" disabled={loading} onPress={() => setAttempt(value => value + 1)} />
    </> : null}
    <Text style={styles.muted}>Completed responses tracked since feedback was enabled.</Text>
    <Text style={styles.text}>Active users: {usage.activeUsers.day} in 24 hours · {usage.activeUsers.week} in 7 days · {usage.activeUsers.month} in 30 days</Text>
    <Text style={styles.muted}>Response statistics period</Text>
    <View style={styles.row}>{[7, 30, 90].map(value => <AppButton key={value} title={`${value} days`} variant="secondary" disabled={loading || exporting || ('days' in period && period.days === value)} onPress={() => { if (!exportingRef.current) { setLoading(true); setPeriod({ days: value }); } }} />)}</View>
    <Field label="From date (YYYY-MM-DD UTC)" value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" />
    <Field label="To date (YYYY-MM-DD UTC)" value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" />
    <AppButton title="Apply date range" disabled={loading || exporting} onPress={() => {
      if (exportingRef.current) return;
      const start = from.trim(); const end = to.trim();
      const error = validateCopilotDateRange(start, end);
      if (error) { setRangeError(error); return; }
      setLoading(true);
      setPeriod({ from: start, to: end });
    }} variant="secondary" />
    {rangeError ? <Text style={styles.error} accessibilityRole="alert">{rangeError}</Text> : null}
    {usage.completedResponses.map(row => <View key={row.feature}><Text style={styles.text}>{row.feature}: {row.count} responses {usage.rangeFrom && usage.rangeTo ? `from ${usage.rangeFrom} to ${usage.rangeTo} UTC` : `in ${usage.periodDays} days`}{typeof row.averageLatencyMs === 'number' ? ` · ${row.averageLatencyMs} ms average (${row.measuredLatencyCount} measured)` : ' · latency unavailable'}</Text><Text style={styles.muted}>Reported or estimated tokens: {row.promptTokens == null ? 'input unavailable' : `${row.promptTokens} input (${row.promptTokenSamples} recorded)`} · {row.completionTokens == null ? 'output unavailable' : `${row.completionTokens} output (${row.completionTokenSamples} recorded)`}</Text></View>)}
    <Text style={styles.heading}>Daily latency (UTC)</Text>
    <CopilotLatencyChart points={usage.latencyTrend ?? []} />
    <Text style={styles.heading}>Daily feedback (UTC)</Text>
    <CopilotFeedbackTrendChart points={usage.feedbackTrend ?? []} />
    <AppButton title="Export usage CSV" loading={exporting} disabled={loading || loadError || Boolean(rangeError)} onPress={() => { if (exportingRef.current) return; exportingRef.current = true; setExporting(true); setExportError(''); void exportCopilotUsage(period).catch(error => setExportError(error instanceof Error ? error.message : 'Export failed.')).finally(() => { exportingRef.current = false; setExporting(false); }); }} />
    {exportError ? <Text style={styles.error} accessibilityRole="alert">{exportError}</Text> : null}
  </Card>;
}
