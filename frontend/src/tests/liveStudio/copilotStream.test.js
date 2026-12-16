import { afterEach, expect, it, vi } from 'vitest';
import { streamCopilot } from '../../services/copilotStream';

vi.mock('../../services/apiClient', () => ({ API_BASE_URL: '/api', getAuthToken: () => 'test-token' }));
afterEach(() => vi.unstubAllGlobals());

function streamResponse(chunks) {
  const encoder = new TextEncoder();
  let index = 0;
  return { ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => ({
    read: async () => index < chunks.length ? { value: encoder.encode(chunks[index++]), done: false } : { done: true },
    releaseLock: vi.fn(),
  }) } };
}

it('parses events split across chunks and delivers tokens', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamResponse(['event: token\ndata: {"tok', 'en":"Hello "}\n\nevent: token\ndata: {"token":"world"}\r\n\r\nevent: done\ndata: {}\n\n'])));
  const tokens = [];
  await streamCopilot({ question: 'Why?', contextType: 'lesson', lessonId: 1 }, { onToken: (value) => tokens.push(value) });
  expect(tokens.join('')).toBe('Hello world');
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
});

it('reports a stream that ends before completion', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamResponse(['event: token\ndata: {"token":"partial"}\n\n'])));
  await expect(streamCopilot({}, { onToken: () => {} })).rejects.toThrow('Copilot response was incomplete. Please retry.');
});

it('returns the recorded response ID only after a complete stream', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamResponse(['event: token\ndata: {"token":"Answer"}\n\nevent: done\ndata: {"responseId":"recorded-1"}\n\n'])));
  expect(await streamCopilot({}, { onToken: () => {} })).toEqual({ responseId: 'recorded-1' });
});
