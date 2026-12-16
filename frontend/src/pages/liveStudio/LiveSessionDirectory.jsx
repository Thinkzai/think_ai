import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { createStudioSession, listStudioSessions } from '../../services/studioApi';
import { getCurrentUserRole } from '../../services/forumHttpClient';

export default function LiveSessionDirectory() {
  const [sessions, setSessions] = useState(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const canCreate = ['ADMIN', 'INSTRUCTOR'].includes(String(getCurrentUserRole()).toUpperCase());

  useEffect(() => {
    let active = true;
    setError('');
    listStudioSessions().then((rows) => { if (active) setSessions(rows); })
      .catch((err) => { if (active) setError(err.message || 'Could not load live classes.'); });
    return () => { active = false; };
  }, [loadAttempt]);

  async function create(event) {
    event.preventDefault();
    const value = title.trim();
    if (!value || creating || sessions === null) return;
    setCreating(true);
    setError('');
    try {
      const session = await createStudioSession(value);
      setSessions((previous) => [session, ...(previous || [])]);
      setTitle('');
    } catch (err) {
      setError(err.message || 'Could not create the live class.');
    } finally {
      setCreating(false);
    }
  }

  return <main className="max-w-3xl mx-auto p-6 space-y-4">
    <h1 className="text-2xl font-bold">Live Studio</h1>
    {canCreate && <form onSubmit={create} className="space-y-3">
      <label htmlFor="live-session-title" className="block">Live class title</label>
      <input id="live-session-title" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} className="border rounded p-2 w-full" />
      <button type="submit" disabled={creating || sessions === null || !title.trim()} className="rounded bg-violet-700 px-4 py-2 text-white disabled:opacity-50">{creating ? 'Creating…' : 'Create live class'}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {error && sessions === null && <button type="button" onClick={() => setLoadAttempt((value) => value + 1)} className="rounded border px-4 py-2">Retry loading classes</button>}
    {sessions === null ? !error && <p>Loading live classes…</p> : sessions.length === 0 ? <p>No live classes yet.</p> :
      <ul className="space-y-3">{sessions.map((session) => <li key={session.id} className="rounded border p-4">
        <p className="font-semibold">{session.title}</p>
        <p>{session.status}</p>
        <Link className="text-violet-700 underline" to={`/live-studio/${encodeURIComponent(session.id)}`}>Open live class</Link>
      </li>)}</ul>}
  </main>;
}
