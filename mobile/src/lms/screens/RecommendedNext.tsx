import { learningServiceError } from '../learningServiceError';
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { request } from '../api';
import { Card, Message, useLmsStyles } from '../ui';

type Recommendation = { lessonId: number; courseId: number; title: string; courseTitle: string; reason: string };
export function RecommendedNext({ token, onSelect }: {
  token: string | null; onSelect: (courseId: number, lessonId: number) => void;
}) {
  const styles = useLmsStyles();
  const [items, setItems] = useState<Recommendation[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [explanation, setExplanation] = useState<number>();
  const generation = useRef(0);
  async function refresh() {
    const id = ++generation.current;
    setBusy(true);
    setError('');
    setExplanation(undefined);
    try {
      const rows = await request<Recommendation[]>('/copilot/recommendations', { token: token ?? undefined });
      if (id === generation.current) setItems(rows.length === 3 ? rows : []);
    } catch (failure) {
      if (id === generation.current) {
        setItems([]);
        setError(learningServiceError(failure, 'Could not load recommendations.'));
      }
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    setItems([]);
    if (token) void refresh();
    else setBusy(false);
    return () => { generation.current += 1; };
  }, [token]);
  return <Card>
    <Text style={styles.heading}>Recommended next</Text>
    <AppButton title="Refresh recommendations" variant="secondary" loading={busy}
      disabled={!token} onPress={() => void refresh()} />
    {error ? <Message error text={error} /> : null}
    {!busy && !error && items.length === 0 ? <Message text="More learning activity is needed to suggest three lessons." /> : null}
    {items.map((item) => <View key={item.lessonId}>
      <Text style={styles.muted}>{item.courseTitle}</Text>
      <AppButton title={item.title} onPress={() => onSelect(item.courseId, item.lessonId)} />
      <AppButton title={'Why this? ' + item.title} variant="secondary"
        onPress={() => setExplanation(explanation === item.lessonId ? undefined : item.lessonId)} />
      {explanation === item.lessonId ? <Text accessibilityRole="text" style={styles.text}>{item.reason}</Text> : null}
    </View>)}
  </Card>;
}
