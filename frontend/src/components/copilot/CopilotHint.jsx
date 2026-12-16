import { useRef, useState } from 'react';
import api from '../../api/axios';
import CopilotFeedback from './CopilotFeedback';

export default function CopilotHint({ code, language, errorOutput = '', questionContext = '', sessionId }) {
  const [hint, setHint] = useState('');
  const [responseId, setResponseId] = useState(null);
  const requestRef = useRef(false);
  const [error, setError] = useState('');
  const [remaining, setRemaining] = useState(null);
  const [loading, setLoading] = useState(false);

  async function requestHint() {
    if (requestRef.current || !code.trim()) return;
    if (code.length > 20000) { setError('Code must be 20,000 characters or less to request a hint.'); return; }
    requestRef.current = true; setLoading(true);
    setError('');
    setHint(''); setResponseId(null);
    try {
      const body = { codeSnippet: code, language, errorOutput: String(errorOutput).slice(0, 5000), questionContext: String(questionContext).slice(0, 4000) };
      if (sessionId) body.sessionId = sessionId;
      const response = await api.post('/copilot/hint', body);
      const data = response.data?.data;
      if (typeof data?.hint !== 'string' || !data.hint.trim()) throw new Error('Copilot returned an empty hint.');
      setHint(data.hint);
      setResponseId(typeof data.responseId === 'string' && data.responseId.trim() ? data.responseId : null);
      setRemaining(Number.isInteger(data.hintsRemaining) ? data.hintsRemaining : null);
    } catch (caught) {
      setError(caught.response?.data?.message || caught.message || 'Could not load a hint. Please try again.');
    } finally {
      requestRef.current = false; setLoading(false);
    }
  }

  return <section aria-label="Copilot code hint" className="rounded-xl border border-violet-300 p-3 space-y-2">
    <button type="button" onClick={() => void requestHint()} disabled={loading || !code.trim()} className="rounded bg-violet-700 px-3 py-2 text-white disabled:opacity-50">{loading ? 'Getting hint…' : 'Get AI hint'}</button>
    {remaining !== null && <p className="text-sm">Hints remaining: {remaining}</p>}
    {error && <p role="alert">{error}</p>}
    {hint && <p aria-live="polite" className="whitespace-pre-wrap"><strong>AI-generated hint: </strong>{hint}</p>}
    {hint && responseId && <CopilotFeedback key={responseId} responseId={responseId} disabled={loading} />}
  </section>;
}
