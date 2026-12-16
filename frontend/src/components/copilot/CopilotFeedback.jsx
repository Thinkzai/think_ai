import { useRef, useState } from 'react';
import api from '../../api/axios';

// Render only for server-recorded responses. The keyed instance is reset for each response.
export default function CopilotFeedback({ responseId, disabled = false }) {
  const [commentOpen, setCommentOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);

  async function send(rating) {
    if (busyRef.current || submitted || disabled || !responseId) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const text = comment.trim();
      await api.post('/copilot/feedback', { responseId, rating, ...(rating === 'down' && text ? { comment: text } : {}) });
      setSubmitted(true);
    } catch (caught) {
      if (caught.response?.status === 409 && caught.response?.data?.code === 'FEEDBACK_ALREADY_SUBMITTED') setSubmitted(true);
      else setError('Could not send feedback. Please try again.');
    } finally { busyRef.current = false; setBusy(false); }
  }

  return <section aria-label="Copilot feedback" className="space-y-2 rounded border p-3">
    <p>Was this response helpful?</p>
    {submitted ? <p role="status">Thank you for your feedback.</p> : <>
      <div className="flex gap-2">
        <button type="button" disabled={busy || disabled} onClick={() => void send('up')} className="rounded border px-3 py-2">Thumbs up</button>
        <button type="button" disabled={busy || disabled} onClick={() => { setCommentOpen(true); setError(''); }} className="rounded border px-3 py-2">Thumbs down</button>
      </div>
      {commentOpen && <div><label htmlFor={`feedback-comment-${responseId}`}>Optional feedback comment</label><textarea id={`feedback-comment-${responseId}`} value={comment} maxLength={1000} disabled={busy || disabled} onChange={event => setComment(event.target.value)} className="block w-full rounded border p-2" /><button type="button" disabled={busy || disabled} onClick={() => void send('down')} className="rounded border px-3 py-2">{busy ? 'Sending…' : 'Send feedback'}</button></div>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
