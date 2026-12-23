import { useEffect, useRef, useState } from 'react';
import { Platform, Text, ToastAndroid, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { Field, Message, useLmsStyles } from '@/lms/ui';

type Feedback = { responseId: string; rating: 'up' | 'down'; comment?: string };
type Props = { responseId: string; onSubmit: (feedback: Feedback) => Promise<void> };

// Parent supplies a server-issued response ID and connects onSubmit to the
// authenticated feedback endpoint when that endpoint is available.
export function CopilotFeedback({ responseId, onSubmit }: Props) {
  const styles = useLmsStyles();
  const [commentOpen, setCommentOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const responseRef = useRef(responseId);
  const busyRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    responseRef.current = responseId; busyRef.current = false; generationRef.current += 1;
    setCommentOpen(false); setComment(''); setBusy(false); setSubmitted(false); setError('');
  }, [responseId]);

  useEffect(() => {
    if (submitted && Platform.OS === 'android') {
      ToastAndroid.show('Thank you for your feedback.', ToastAndroid.SHORT);
    }
  }, [submitted]);

  async function send(rating: Feedback['rating']) {
    if (busyRef.current || submitted || !responseId) return;
    const text = comment.trim();
    if (text.length > 1000) { setError('Comment must be at most 1000 characters.'); return; }
    const requestedId = responseId;
    const generation = generationRef.current;
    busyRef.current = true; setBusy(true); setError('');
    try {
      await onSubmit({ responseId: requestedId, rating, ...(rating === 'down' && text ? { comment: text } : {}) });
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
        <AppButton title="Thumbs down" onPress={() => { setCommentOpen(true); setError(''); }} disabled={busy || !responseId} variant="secondary" />
      </View>
      {commentOpen ? <>
        <Field label="Optional feedback comment" value={comment} onChangeText={setComment} multiline maxLength={1000} editable={!busy} />
        <AppButton title="Send feedback" onPress={() => { void send('down'); }} loading={busy} />
      </> : null}
      {error ? <Message text={error} error /> : null}
    </>}
  </View>;
}
