import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStudioJitsiCredentials, joinStudioSession } from '../../services/studioApi';

export function jitsiMeetingUrl(credentials) {
  if (!credentials || typeof credentials.domain !== 'string' || typeof credentials.room !== 'string' || typeof credentials.token !== 'string' || !credentials.token || !/^[a-zA-Z0-9_-]+$/.test(credentials.room)) throw new Error('Invalid meeting configuration.');
  const domain = credentials.domain.trim();
  const url = new URL(domain.includes('://') ? domain : `https://${domain}`);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid meeting configuration.');
  url.pathname = `/${credentials.room}`;
  url.searchParams.set('jwt', credentials.token);
  return url.toString();
}

export default function LiveJitsiMeeting({ sessionId }) {
  const [room, setRoom] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setRoom(null);
    (async () => {
      try {
        const credentials = await getStudioJitsiCredentials(sessionId);
        const url = jitsiMeetingUrl(credentials);
        const session = await joinStudioSession(sessionId);
        if (active) setRoom({ url, title: session?.title || 'Live class' });
      } catch (caught) {
        if (active) setError(caught.message || 'Could not open the live class.');
      }
    })();
    return () => { active = false; };
  }, [sessionId, attempt]);

  return <main className="min-h-screen bg-slate-950 p-4 text-white">
    <Link to="/live-studio" className="underline">Back to live classes</Link>
    {error ? <div role="alert" className="mt-4"><p>{error}</p><button type="button" onClick={() => setAttempt((value) => value + 1)} className="mt-3 rounded border px-3 py-2">Try again</button></div>
      : room ? <iframe title={`${room.title} meeting`} src={room.url} allow="camera; microphone; display-capture; fullscreen; autoplay" allowFullScreen referrerPolicy="no-referrer" className="mt-4 h-[80vh] w-full rounded-xl border-0" />
        : <p className="mt-4">Preparing the live class…</p>}
  </main>;
}
