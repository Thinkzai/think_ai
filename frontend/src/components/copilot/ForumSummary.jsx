import { useRef, useState } from 'react';
import api from '../../api/axios';
import CopilotFeedback from './CopilotFeedback';

export default function ForumSummary({ threadId, replyCount }) {
  const [summary, setSummary] = useState('');
  const [responseId, setResponseId] = useState(null);
  const requestRef = useRef(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  if (!Number.isFinite(Number(replyCount)) || Number(replyCount) <= 10 || !threadId) return null;

  async function summarize() {
    if (requestRef.current) return;
    requestRef.current = true; setLoading(true);
    setError('');
    setSummary(''); setResponseId(null);
    try {
      const response = await api.post(`/copilot/forum/${encodeURIComponent(threadId)}/summary`);
      const result = response.data?.data?.summary;
      if (typeof result !== 'string' || !result.trim()) throw new Error('Copilot returned an empty summary.');
      setSummary(result);
      const id = response.data?.data?.responseId;
      setResponseId(typeof id === 'string' && id.trim() ? id : null);
    } catch (caught) {
      setError(caught.response?.data?.message || caught.message || 'Could not summarize this thread.');
    } finally {
      requestRef.current = false; setLoading(false);
    }
  }

  return <section aria-label="Forum summary" className="mt-4 rounded-xl border p-4">
    <button type="button" onClick={() => void summarize()} disabled={loading} className="rounded bg-violet-700 px-3 py-2 text-white disabled:opacity-50">{loading ? 'Summarizing…' : 'Summarize thread'}</button>
    {error && <p role="alert">{error}</p>}
    {summary && <div aria-live="polite"><p>AI-generated summary. Check the discussion for accuracy.</p><p className="whitespace-pre-wrap">{summary}</p></div>}
    {summary && responseId && <CopilotFeedback key={responseId} responseId={responseId} disabled={loading} />}
  </section>;
}
