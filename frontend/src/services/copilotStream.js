import { API_BASE_URL, getAuthToken } from './apiClient';

export async function streamCopilot(body, { signal, onToken }) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE_URL}/copilot/chat`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ ...body, stream: true }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.message || 'Copilot is unavailable. Please try again.');
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body?.getReader) throw new Error('Copilot streaming is unavailable.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', done = false, answer = '', responseId = null;
  function processEvent(block) {
    let event = 'message';
    const lines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      if (line.startsWith('data:')) lines.push(line.slice(5).trimStart());
    }
    if (!lines.length) return;
    const data = JSON.parse(lines.join('\n'));
    if (event === 'error') throw new Error(data.message || 'Copilot request failed.');
    if (event === 'token' && typeof data.token === 'string') { answer += data.token; onToken(data.token); }
    if (event === 'done') { done = true; responseId = typeof data.responseId === 'string' && data.responseId.trim() ? data.responseId : null; }
  }
  try {
    while (true) {
      const part = await reader.read();
      buffer += decoder.decode(part.value, { stream: !part.done });
      let boundary;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];
        processEvent(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + separator.length);
      }
      if (part.done) break;
    }
    if (buffer.trim()) processEvent(buffer);
    if (!done || !answer.trim()) throw new Error('Copilot response was incomplete. Please retry.');
    return { responseId };
  } finally {
    reader.releaseLock();
  }
}
