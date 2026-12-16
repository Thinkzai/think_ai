import { Text } from 'react-native';
import { Card, useLmsStyles } from '@/lms/ui';

export type FeedbackSummary = { up: number; down: number; total: number; positivePercent: number | null };

// The parent loads the admin-only summary; this component displays aggregates.
export function CopilotFeedbackSummary({ summary }: { summary: FeedbackSummary }) {
  const styles = useLmsStyles();
  return <Card>
    <Text style={styles.heading}>Copilot feedback</Text>
    {summary.total === 0 ? <Text style={styles.muted}>No feedback received yet.</Text> : <>
      <Text style={styles.text}>{summary.positivePercent}% positive</Text>
      <Text style={styles.muted}>{summary.up} helpful · {summary.down} not helpful · {summary.total} total</Text>
    </>}
  </Card>;
}
