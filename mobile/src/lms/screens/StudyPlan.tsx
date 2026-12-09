import { learningServiceError } from '../learningServiceError';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { request } from '../api';
import { Card, Message, useLmsStyles } from '../ui';

type Step = { lessonId: number; courseId: number; title: string; reason: string; position: number };
type Props = {
  userId: string;
  token: string;
  active?: boolean;
  onSelect: (courseId: number, lessonId: number) => void;
};

export function StudyPlan({ userId, token, active = true, onSelect }: Props) {
  const styles = useLmsStyles();
  const [steps, setSteps] = useState<Step[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setSteps(undefined);
    setError('');
    void request<Step[]>('/copilot/study-plan/' + encodeURIComponent(userId), { token })
      .then((items) => { if (alive) setSteps(items); })
      .catch((failure: unknown) => { if (alive) setError(learningServiceError(failure, 'Could not load your study plan.')); });
    return () => { alive = false; };
  }, [userId, token, retry, active]);

  return <Card>
    <Text style={styles.heading}>Study plan</Text>
    <AppButton title="Refresh study plan" variant="secondary" disabled={steps === undefined && !error} onPress={() => setRetry((count) => count + 1)} />
    {error ? <>
      <Message error text={error} />
      <AppButton title="Retry study plan" onPress={() => setRetry((count) => count + 1)} />
    </> : steps === undefined ? <Message text="Loading your study plan..." />
      : steps.length === 0 ? <Message text="Enroll in a course to get a study plan." /> : null}
    {steps?.map((step) => <View key={step.lessonId}>
      <AppButton testID={"copilot-study-plan-" + step.position} title={step.position + '. ' + step.title} onPress={() => onSelect(step.courseId, step.lessonId)} />
      <Text style={styles.muted}>{step.reason}</Text>
    </View>)}
  </Card>;
}
