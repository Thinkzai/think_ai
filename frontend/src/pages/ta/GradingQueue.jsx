import { useEffect, useState } from 'react';
import api from '../../api/axios';

function Submission({ row, onSaved }) {
  const [score, setScore] = useState(row.score == null ? '' : String(row.score));
  const [feedback, setFeedback] = useState(row.feedback || '');
  const [assisted, setAssisted] = useState(row.aiAssisted === true);
  const [suggestion, setSuggestion] = useState(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const answer = row.codingAnswers?.[0];

  async function requestSuggestion() {
    if (!answer || suggesting || saving) return;
    setSuggesting(true); setMessage('');
    try {
      const response = await api.post('/copilot/hint', { codeSnippet: answer.code, language: answer.language, questionContext: answer.question || '', sessionId: `grading-${row.id}` });
      const hint = response.data?.data?.hint;
      if (typeof hint !== 'string' || !hint.trim()) throw new Error('The AI suggestion was empty.');
      setSuggestion(hint);
    } catch (error) { const reason = error.response?.data?.message || error.message || 'Could not get AI feedback.'; setMessage(suggestion ? `${reason} The previous suggestion is still shown.` : reason); }
    finally { setSuggesting(false); }
  }

  async function save() {
    const value = score.trim() === '' ? NaN : Number(score);
    if (!Number.isFinite(value) || value < 0 || value > row.totalMarks) { setMessage(`Enter a score between 0 and ${row.totalMarks}.`); return; }
    if (saving || suggesting) return;
    setSaving(true); setMessage('');
    try {
      const response = await api.patch(`/ta/submissions/${row.id}/grade`, { score: value, feedback, aiAssisted: assisted });
      onSaved(response.data.data);
      setMessage('Grade saved.');
    } catch (error) { setMessage(error.response?.data?.message || error.message || 'Could not save grade.'); }
    finally { setSaving(false); }
  }

  return <article className="rounded-xl border bg-white p-4 text-slate-900 space-y-3">
    <h2 className="font-semibold">{row.learnerName}</h2><p>{row.assessmentTitle} · / {row.totalMarks}</p>
    {answer && <div className="space-y-2"><details><summary>View submitted code</summary><p>{answer.question}</p><pre className="overflow-auto whitespace-pre-wrap rounded bg-slate-100 p-3">{answer.code}</pre></details><label className="flex items-center gap-2"><input type="checkbox" checked={aiEnabled} disabled={suggesting || saving} onChange={(event) => { const enabled = event.target.checked; if (!enabled && assisted && !window.confirm('Turning off AI feedback clears the applied feedback. Continue?')) return; setAiEnabled(enabled); if (enabled) void requestSuggestion(); else { setSuggestion(null); if (assisted) { setFeedback(''); setAssisted(false); } } }} />AI feedback</label>
      {aiEnabled && <button type="button" disabled={suggesting || saving} onClick={() => void requestSuggestion()} className="rounded border px-3 py-2">{suggesting ? 'Getting AI feedback…' : 'Get AI feedback'}</button>}
      {suggestion !== null && <><label className="block" htmlFor={`suggestion-${row.id}`}>Review AI suggestion</label><textarea id={`suggestion-${row.id}`} value={suggestion} disabled={saving || suggesting} onChange={(event) => setSuggestion(event.target.value)} className="w-full rounded border p-2" /><button type="button" disabled={saving || suggesting || !suggestion.trim()} onClick={() => { setFeedback(suggestion); setAssisted(true); setMessage('AI feedback applied. Review it before saving.'); }} className="rounded border px-3 py-2">Apply AI feedback</button></>}</div>}
    <label className="block" htmlFor={`score-${row.id}`}>Score</label><input id={`score-${row.id}`} type="number" min="0" max={row.totalMarks} value={score} disabled={saving || suggesting} onChange={(event) => setScore(event.target.value)} className="rounded border p-2" />
    <label className="block" htmlFor={`feedback-${row.id}`}>Feedback for learner</label><textarea id={`feedback-${row.id}`} value={feedback} disabled={saving || suggesting} onChange={(event) => setFeedback(event.target.value)} className="w-full rounded border p-2" />
    {assisted && <p>AI-assisted feedback</p>}
    <button type="button" disabled={saving || suggesting} onClick={() => void save()} className="rounded bg-violet-700 px-4 py-2 text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save grade'}</button>
    {message && <p role="status">{message}</p>}
  </article>;
}

export default function GradingQueue() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    api.get('/ta/grading-queue').then((response) => { if (active) setRows(response.data.data); }).catch((caught) => { if (active) setError(caught.response?.data?.message || 'Could not load the grading queue.'); });
    return () => { active = false; };
  }, [attempt]);
  return <main className="mx-auto max-w-3xl space-y-4 p-6"><h1 className="text-2xl font-bold">Grading queue</h1>
    {error ? <div role="alert">{error} <button type="button" onClick={() => setAttempt((value) => value + 1)}>Retry</button></div> : rows === null ? <p>Loading submissions…</p> : rows.length === 0 ? <p>No submissions to grade.</p> : rows.map((row) => <Submission key={row.id} row={row} onSaved={(updated) => setRows((current) => current.map((item) => item.id === updated.id ? updated : item))} />)}
  </main>;
}
