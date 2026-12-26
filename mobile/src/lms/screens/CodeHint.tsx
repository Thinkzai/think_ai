import { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { CopilotFeedback } from '@/screens/staff/CopilotFeedback';
import { LmsApiError, request } from '../api';
import type { Language } from '../types';
import { Message, useLmsStyles } from '../ui';

type Props = {
  code: string;
  language: Language;
  errorOutput: string;
  question: string;
  online: boolean;
  token: string | null;
};

export function CodeHint({ code, language, errorOutput, question, online, token }: Props) {
  const styles = useLmsStyles();
  const [used, setUsed] = useState(0);
  const [hint, setHint] = useState('');
  const [responseId, setResponseId] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sessionId = useRef('hint-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  const running = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    revision.current += 1;
    setHint('');
    setResponseId(undefined);
    setError('');
  }, [code, language, errorOutput, question]);
  useEffect(() => () => { revision.current += 1; }, []);

  async function getHint() {
    if (running.current || used >= 5 || !online || !token || !code.trim()) return;
    const current = revision.current;
    running.current = true;
    setBusy(true);
    setError('');
    setHint('');
    setResponseId(undefined);
    // The server consumes a request before generating its answer, so failed
    // requests also count. A timeout must not permit extra attempts.
    setUsed((value) => value + 1);
    try {
      const response = await request<{ hint: string; hintsUsed?: number; responseId?: string }>('/copilot/hint', {
        method: 'POST',
        token,
        body: { codeSnippet: code, language, errorOutput: errorOutput.slice(0, 5000), questionContext: question.slice(0, 4000), sessionId: sessionId.current },
      });
      if (Number.isInteger(response.hintsUsed) && response.hintsUsed! >= 0 && response.hintsUsed! <= 5) setUsed(response.hintsUsed!);
      if (revision.current !== current) return;
      if (!response.hint?.trim()) throw new Error('Copilot returned an empty hint. Try again.');
      setHint(response.hint);
      setResponseId(response.responseId);
    } catch (failure) {
      if (failure instanceof LmsApiError) {
        // Input/auth rejection happens before the server consumes a hint.
        if ([400, 401, 403].includes(failure.status)) setUsed(value => Math.max(0, value - 1));
        else if (failure.status === 429) setUsed(5);
      }
      if (revision.current === current) {
        setError(failure instanceof Error ? failure.message : 'Could not get a hint. Try again.');
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <AppButton title="Get Hint" loading={busy} loadingLabel="Getting hint..."
        disabled={!online || !token || !code.trim() || code.length > 20000 || used >= 5}
        onPress={() => void getHint()} />
      <Text style={styles.muted}>{used}/5 hints used in this session</Text>
      {used >= 5 ? <Message text="Hint limit reached for this session." /> : null}
      {hint ? <><Text style={styles.badge}>AI-generated hint</Text><Text selectable style={styles.text}>{hint}</Text></> : null}
      {hint && responseId && token ? <CopilotFeedback key={responseId} responseId={responseId} onSubmit={async feedback => { await request('/copilot/feedback', { method: 'POST', token, requireCurrentSession: true, body: { responseId: feedback.responseId, rating: feedback.rating === 'up' ? 1 : -1 } }); }} /> : null}
      {error ? <Message error text={error} /> : null}
    </>
  );
}
