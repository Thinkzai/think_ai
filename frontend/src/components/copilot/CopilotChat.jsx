import { useEffect, useId, useRef, useState } from 'react';
import api from '../../api/axios';
import { streamCopilot } from '../../services/copilotStream';
import CopilotFeedback from './CopilotFeedback';

export default function CopilotChat({ lessonId = null, inline = false, getVideoPosition }) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [responseId, setResponseId] = useState(null);
  const requestRef = useRef(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || requestRef.current) return;
    requestRef.current = true; setLoading(true);
    setError('');
    setAnswer(''); setResponseId(null);
    try {
      const body = { question: text, contextType: lessonId == null ? 'general' : 'lesson' };
      if (lessonId != null) body.lessonId = lessonId;
      const position = getVideoPosition?.();
      if (lessonId != null && Number.isFinite(position) && position >= 0 && position <= 86400) body.videoTimestampSeconds = Math.floor(position);
      if (inline) {
        const current = new AbortController();
        controller.current = current;
        const result = await streamCopilot(body, { signal: current.signal, onToken: (token) => setAnswer((previous) => previous + token) });
        setResponseId(result?.responseId ?? null);
      } else {
        const response = await api.post('/copilot/chat', { ...body, stream: false }, { headers: { Accept: 'application/json' } });
        const result = response.data?.data?.answer;
        if (typeof result !== 'string' || !result.trim()) throw new Error('Copilot returned an empty response.');
        setAnswer(result);
        const id = response.data?.data?.responseId;
        setResponseId(typeof id === 'string' && id.trim() ? id : null);
      }
    } catch (caught) {
      if (caught.name !== 'AbortError') setError(caught.response?.data?.message || caught.message || 'Copilot is unavailable. Please try again.');
    } finally {
      requestRef.current = false; setLoading(false);
    }
  }

  return <div className={inline ? 'my-4' : 'fixed bottom-4 right-4 z-50'}>
    {open && <section aria-label="Copilot chat" className="mb-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border bg-white p-4 text-slate-900 shadow-xl">
      <h2 className="font-semibold">Ask Copilot</h2>
      <p className="text-sm">Responses may be inaccurate. Review before use.</p>
      <form onSubmit={submit} className="mt-3 space-y-2">
        <label htmlFor={inputId} className="block text-sm">Your question</label>
        <textarea id={inputId} value={question} maxLength={2000} onChange={(event) => setQuestion(event.target.value)} className="w-full rounded border p-2" />
        <button type="submit" disabled={loading || !question.trim()} className="rounded bg-violet-700 px-3 py-2 text-white disabled:opacity-50">{loading ? 'Sending…' : 'Send'}</button>
      </form>
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      {answer && <div className="mt-3 whitespace-pre-wrap" aria-live="polite"><strong>Copilot: </strong>{answer}</div>}
      {answer && responseId && !loading && <CopilotFeedback key={responseId} responseId={responseId} />}
    </section>}
    <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="rounded-full bg-violet-700 px-4 py-3 text-white shadow-lg">{open ? 'Close Copilot' : inline ? 'Ask about this lesson' : 'Open Copilot'}</button>
  </div>;
}
