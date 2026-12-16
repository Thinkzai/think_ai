import { useEffect, useRef, useState } from 'react';
import api from '../../api/axios';
import { formatInstructorDraft } from './formatInstructorDraft';
import CopilotFeedback from './CopilotFeedback';

export default function InstructorDraft() {
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState('mcq');
  const [draft, setDraft] = useState('');
  const [responseId, setResponseId] = useState(null);
  const [baselineDraft, setBaselineDraft] = useState('');
  const [confirmRegeneration, setConfirmRegeneration] = useState(false);
  const [source, setSource] = useState(null);
  const [saved, setSaved] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [demo, setDemo] = useState(false);
  const [sourceUnknown, setSourceUnknown] = useState(false);
  const [pendingDraft, setPendingDraft] = useState(null);
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    dialogRef.current?.querySelector('input:not([disabled])')?.focus();
    return () => triggerRef.current?.focus();
  }, [open]);

  function handleDialogKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!busy) setOpen(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href]')];
    if (!controls.length) { event.preventDefault(); return; }
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  async function loadDrafts() {
    try { const response = await api.get('/copilot/drafts'); setSaved(response.data?.data || []); }
    catch (caught) { setError(caught.response?.data?.message || 'Could not load private drafts.'); }
  }
  function openSavedDraft(item) {
    setTopic(item.topic); setKind(item.contentType); setDraft(item.content); setBaselineDraft(item.content); setConfirmRegeneration(false); setSource({ topic: item.topic, contentType: item.contentType });
    setDemo(false); setSourceUnknown(true); setResponseId(null); setError(''); setPendingDraft(null); setNotice('Loaded private draft.');
  }
  async function generate() {
    const cleanTopic = topic.trim();
    if (cleanTopic.length < 10) { setError('Enter a topic of at least 10 characters.'); return; }
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await api.post('/copilot/generate', { topic: cleanTopic, contentType: kind });
      const data = response.data?.data;
      if (!data?.aiDrafted || (data.draft == null && !data.raw?.trim())) throw new Error('The server returned an empty draft.');
      const generated = data.draft == null ? data.raw : formatInstructorDraft(data.draft, kind);
      setDraft(generated); setBaselineDraft(generated); setPendingDraft(null); setResponseId(typeof data.responseId === 'string' && data.responseId.trim() ? data.responseId : null);
      setSource({ topic: cleanTopic, contentType: kind });
      setDemo(data.metadata?.model === 'thinkz-mock-llm-v1');
      setSourceUnknown(typeof data.metadata?.model !== 'string' || !data.metadata.model.trim());
    } catch (caught) {
      const message = caught.response?.data?.message || caught.message || 'Could not generate a draft.';
      setError(draft ? `${message} The previous draft is still shown.` : message);
    } finally { setBusy(false); }
  }
  async function save() {
    if (busy || !draft.trim()) return;
    if (!source || source.topic !== topic.trim() || source.contentType !== kind) { setError('Restore the original topic and type, or generate a new draft.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      await api.post('/copilot/drafts', { topic: source.topic, contentType: source.contentType, content: draft });
      setBaselineDraft(draft); setNotice('Saved as a private draft. It has not been published.');
      await loadDrafts();
    } catch (caught) { setError(caught.response?.data?.message || 'Could not save the draft.'); }
    finally { setBusy(false); }
  }

  return <section className="mt-7 rounded-xl border p-5">
    <h2 className="text-lg font-semibold">Copilot content draft</h2>
    <button ref={triggerRef} type="button" onClick={() => { setOpen(true); setError(''); void loadDrafts(); }} className="mt-3 rounded bg-violet-700 px-4 py-2 text-white">Generate content with Copilot</button>
    {open && <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="instructor-draft-title" onKeyDown={handleDialogKey} className="fixed inset-0 z-50 overflow-y-auto bg-black/60 p-4">
      <div className="mx-auto max-w-2xl space-y-3 rounded-xl bg-white p-5 text-slate-900 shadow-xl">
        <h2 id="instructor-draft-title" className="text-xl font-semibold">AI content draft</h2>
        <label htmlFor="draft-topic" className="block">Topic</label>
        <input id="draft-topic" value={topic} maxLength={300} disabled={busy} onChange={(event) => { setTopic(event.target.value); setNotice(''); }} className="w-full rounded border p-2" />
        <label htmlFor="draft-kind" className="block">Content type</label>
        <select id="draft-kind" value={kind} disabled={busy} onChange={(event) => { setKind(event.target.value); setNotice(''); }} className="rounded border p-2"><option value="mcq">MCQ</option><option value="prompt">Prompt</option><option value="outline">Outline</option></select>
        <button type="button" disabled={busy} onClick={() => { if (draft !== baselineDraft) setConfirmRegeneration(true); else void generate(); }} className="block rounded bg-violet-700 px-3 py-2 text-white disabled:opacity-50">{busy ? 'Please wait…' : draft ? 'Regenerate draft' : 'Generate draft'}</button>
        {confirmRegeneration && <div role="alert"><p>Regenerating will replace your edits. Continue?</p><button type="button" disabled={busy} onClick={() => { setConfirmRegeneration(false); void generate(); }}>Replace edits and regenerate</button><button type="button" disabled={busy} onClick={() => setConfirmRegeneration(false)}>Keep edits</button></div>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        {demo && draft && <p>Demo response: this draft uses a mock model and may contain placeholder content.</p>}
        {sourceUnknown && draft && <p aria-live="polite">The model source of this draft is not recorded. It may contain demo content; review it before use.</p>}
        {draft && <><label htmlFor="draft-content" className="block">AI-generated draft — review and edit</label><textarea id="draft-content" value={draft} disabled={busy} onChange={(event) => { setDraft(event.target.value); setNotice(''); }} rows={12} className="w-full rounded border p-2 font-mono text-sm" /><button type="button" disabled={busy || !draft.trim()} onClick={() => void save()} className="rounded bg-violet-700 px-3 py-2 text-white disabled:opacity-50">Save private draft</button></>}
        {draft && responseId && <CopilotFeedback key={responseId} responseId={responseId} disabled={busy} />}
        {notice && <p role="status">{notice}</p>}
        {saved.length > 0 && <div><h3 className="font-semibold">Your saved private drafts</h3>{saved.map((item) => <button type="button" key={item.id} disabled={busy} onClick={() => { if (draft && (draft !== item.content || topic.trim() !== item.topic || kind !== item.contentType)) setPendingDraft(item); else openSavedDraft(item); }} className="mr-2 mt-2 rounded border px-2 py-1">{item.topic} ({item.contentType})</button>)}</div>}
        {pendingDraft && <div role="alert"><p>Open saved draft and replace the current text?</p><button type="button" disabled={busy} onClick={() => openSavedDraft(pendingDraft)}>Open saved draft</button><button type="button" disabled={busy} onClick={() => setPendingDraft(null)}>Keep current text</button></div>}
        <button type="button" disabled={busy} onClick={() => setOpen(false)} className="block rounded border px-3 py-2">Close</button>
      </div>
    </div>}
  </section>;
}
