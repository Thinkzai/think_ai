import { useEffect, useRef, useState } from 'react';
import { Platform, Text, ToastAndroid, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { Message, useLmsStyles } from '@/lms/ui';

type Feedback = { responseId: string; rating: 'up' | 'down'; comment?: string };
type Props = { responseId: string; onSubmit: (feedback: Feedback) => Promise<void> };

// Parent supplies a server-issued response ID and connects onSubmit to the
// authenticated feedback endpoint when that endpoint is available.
export function CopilotFeedback({ responseId, onSubmit }: Props) {
  const styles = useLmsStyles();
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const responseRef = useRef(responseId);
  const busyRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    responseRef.current = responseId; busyRef.current = false; generationRef.current += 1;
    setBusy(false); setSubmitted(false); setError('');
  }, [responseId]);

  useEffect(() => {
    if (submitted && Platform.OS === 'android') {
      ToastAndroid.show('Thank you for your feedback.', ToastAndroid.SHORT);
    }
  }, [submitted]);

  async function send(rating: Feedback['rating']) {
    if (busyRef.current || submitted || !responseId) return;
    const requestedId = responseId;
    const generation = generationRef.current;
    busyRef.current = true; setBusy(true); setError('');
    try {
      await onSubmit({ responseId: requestedId, rating });
      if (responseRef.current === requestedId && generationRef.current === generation) setSubmitted(true);
    } catch (cause) {
      if (responseRef.current === requestedId && generationRef.current === generation) {
        // A lost response or a reopened screen may retry a rating that the
        // server already saved. Its dedicated conflict code confirms that no
        // further submission is required.
        const conflict = cause && typeof cause === 'object' && 'status' in cause && cause.status === 409 &&
          (('code' in cause && cause.code === 'FEEDBACK_ALREADY_SUBMITTED') ||
           ('payload' in cause && cause.payload && typeof cause.payload === 'object' &&
            'code' in cause.payload && cause.payload.code === 'FEEDBACK_ALREADY_SUBMITTED'));
        if (conflict) setSubmitted(true);
        else setError('Could not send feedback. Please try again.');
      }
    } finally {
      if (responseRef.current === requestedId && generationRef.current === generation) { busyRef.current = false; setBusy(false); }
    }
  }
  return <View>
    <Text style={styles.muted}>Was this response helpful?</Text>
    {submitted ? <Message text="Thank you for your feedback." /> : <>
      <View style={styles.row}>
        <AppButton title="Thumbs up" onPress={() => { void send('up'); }} disabled={busy || !responseId} variant="secondary" />
        <AppButton title="Thumbs down" onPress={() => { void send('down'); }} disabled={busy || !responseId} variant="secondary" />
      </View>
      {error ? <Message text={error} error /> : null}
    </>}
  </View>;
}
