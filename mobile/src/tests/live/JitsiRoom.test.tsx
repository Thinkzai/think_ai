import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

import { ApiError } from '@/api/http';
import { getJitsiCredentials } from '@/api/liveStudioApi';
import { flushAllPendingWork } from '@/tests/helpers';
import { buildJitsiUrl, JitsiRoom } from '@/components/live/JitsiRoom';
import { buildJitsiEmbed } from '@/components/live/jitsiEmbed';

jest.mock('@/api/liveStudioApi', () => ({ getJitsiCredentials: jest.fn() }));
jest.mock('react-native-webview', () => ({
  WebView: (props: object) => require('react').createElement('MockWebView', props),
}));

const credentialsMock = getJitsiCredentials as jest.MockedFunction<typeof getJitsiCredentials>;

const credentials = {
  room: 'thinkz-session-1',
  token: 'server-issued-token',
  domain: 'meet.example.test',
  appId: 'thinkz',
  expiresInSeconds: 600,
};

beforeEach(() => credentialsMock.mockReset());

test('the Jitsi URL carries the short-lived token and no app bearer token', () => {
  const url = buildJitsiUrl(credentials);

  expect(url).toBe(
    'https://meet.example.test/thinkz-session-1?jwt=server-issued-token#config.prejoinPageEnabled=false&config.startWithAudioMuted=true&config.startWithVideoMuted=false',
  );
  expect(url).not.toContain('Authorization');
  expect(url).not.toContain('Bearer');
});

test('the room mounts a WebView after the backend issues credentials', async () => {
  credentialsMock.mockResolvedValue(credentials);
  const view = render(<JitsiRoom sessionId="session-1" title="System design" />);

  expect(view.getByText('Preparing the secure video room…')).toBeTruthy();
  await flushAllPendingWork();
  expect(view.getByTestId('jitsi-room-webview')).toBeTruthy();
  expect(view.getByTestId('jitsi-room-webview').props.mediaCapturePermissionGrantType).toBe('grant');
  expect(credentialsMock).toHaveBeenCalledWith('session-1');
});

test('an unconfigured Jitsi deployment shows the backend error instead of a blank room', async () => {
  credentialsMock.mockRejectedValue(
    new ApiError('Jitsi is not configured for this environment', 503),
  );
  const view = render(<JitsiRoom sessionId="session-1" title="System design" />);

  await flushAllPendingWork();
  expect(view.getByText('Jitsi is not configured for this environment')).toBeTruthy();
  expect(view.queryByTestId('jitsi-room-webview')).toBeNull();
  expect(view.getByText('Try again')).toBeTruthy();
});

test('an older room response cannot replace the newly selected session', async () => {
  let resolveOld!: (value: typeof credentials) => void;
  const oldResponse = new Promise<typeof credentials>((resolve) => { resolveOld = resolve; });
  credentialsMock.mockReturnValueOnce(oldResponse).mockResolvedValueOnce({ ...credentials, room: 'new-session' });
  const view = render(<JitsiRoom sessionId="old" title="Class" />);
  await waitFor(() => expect(credentialsMock).toHaveBeenCalledWith('old'));
  view.rerender(<JitsiRoom sessionId="new" title="Class" />);
  await waitFor(() => expect(view.getByTestId('jitsi-room-webview').props.source.html).toContain('new-session'));
  await act(async () => { resolveOld(credentials); });
  expect(view.getByTestId('jitsi-room-webview').props.source.html).toContain('new-session');
});


test('a video loading failure shows a reconnecting state', async () => {
  credentialsMock.mockResolvedValue(credentials);
  const view = render(<JitsiRoom sessionId="session-1" title="System design" />);
  await flushAllPendingWork();
  fireEvent(view.getByTestId('jitsi-room-webview'), 'error');
  expect(view.getByText('Video connection interrupted. Reconnecting automatically…')).toBeTruthy();
  view.unmount();
});


test('Jitsi IFrame API receives the issued token and escapes untrusted script text', () => {
  const result = buildJitsiEmbed({ ...credentials, token: '</script><script>unsafe()</script>' });
  expect(result.origin).toBe('https://meet.example.test');
  expect(result.html).toContain('new JitsiMeetExternalAPI');
  expect(result.html).toContain('external_api.js');
  expect(result.html).not.toContain('</script><script>unsafe()');
});

test('Jitsi embed rejects insecure or malformed service origins', () => {
  expect(() => buildJitsiEmbed({ ...credentials, domain: 'http://meet.example.test' })).toThrow();
  expect(() => buildJitsiEmbed({ ...credentials, domain: 'https://user:pass@meet.example.test' })).toThrow();
});

 test('the embedded page initializes Jitsi External API with the meeting JWT', () => {
  const { html } = buildJitsiEmbed(credentials);
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeTruthy();
  const api = { addListener: jest.fn(), dispose: jest.fn(), executeCommand: jest.fn() };
  const constructor = jest.fn(() => api);
  const container = {};
  const fakeWindow = { ReactNativeWebView: { postMessage: jest.fn() }, addEventListener: jest.fn() };
  const callbacks: Record<string, () => void> = {};
  const fakeDocument = { getElementById: jest.fn((id: string) => id === 'meeting' ? container : { addEventListener: (_event: string, callback: () => void) => { callbacks[id] = callback; } }) };
  new Function('window', 'document', 'JitsiMeetExternalAPI', script!)(fakeWindow, fakeDocument, constructor);
  expect(constructor).toHaveBeenCalledWith('meet.example.test', expect.objectContaining({ roomName: 'thinkz-session-1', jwt: 'server-issued-token', parentNode: container }));
  expect(api.addListener).toHaveBeenCalledWith('peerConnectionFailure', expect.any(Function));
  callbacks['layout-4']!();
  expect(api.executeCommand).toHaveBeenCalledWith('overwriteConfig', { tileView: { numberOfVisibleTiles: 4 } });
  expect(api.executeCommand).toHaveBeenCalledWith('setTileView', true);
  callbacks['layout-1']!();
  expect(api.executeCommand).toHaveBeenCalledWith('setTileView', false);
});

test('video breakout controls use Jitsi-confirmed rooms and moderator role', () => {
  const { html } = buildJitsiEmbed(credentials);
  expect(html).toContain('id="raise-hand"');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  const handlers: Record<string, (event: unknown) => void> = {};
  const callbacks: Record<string, () => void> = {};
  type FakeNode = { value: string; hidden: boolean; textContent: string; type: string; children: FakeNode[]; addEventListener: (event: string, callback: () => void) => void; replaceChildren: () => void; appendChild: (child: FakeNode) => void };
  const nodes = new Map<string, FakeNode>();
  const makeNode = (id: string): FakeNode => ({ value: '', hidden: true, textContent: '', type: '', children: [], addEventListener: (_event, callback) => { callbacks[id] = callback; }, replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); } });
  const doc = { getElementById: (id: string) => { if (!nodes.has(id)) nodes.set(id, makeNode(id)); return nodes.get(id)!; }, createElement: () => makeNode('join-created') };
  const api = { addListener: jest.fn((name: string, callback: (event: unknown) => void) => { handlers[name] = callback; }), executeCommand: jest.fn(), dispose: jest.fn() };
  const ctor = jest.fn(() => api);
  new Function('window', 'document', 'JitsiMeetExternalAPI', script!)({ ReactNativeWebView: { postMessage: jest.fn() }, addEventListener: jest.fn(), confirm: () => true }, doc, ctor);
  callbacks['raise-hand']!();
  expect(api.executeCommand).toHaveBeenCalledWith('toggleRaiseHand');
  callbacks['mute-everyone']!();
  expect(api.executeCommand).not.toHaveBeenCalledWith('muteEveryone', 'audio');
  callbacks['start-recording']!();
  expect(api.executeCommand).not.toHaveBeenCalledWith('startRecording', { mode: 'file' });
  doc.getElementById('room-name').value = 'Not allowed';
  callbacks['create-room']!();
  expect(api.executeCommand).not.toHaveBeenCalledWith('addBreakoutRoom', 'Not allowed');
  handlers['participantRoleChanged']!({ role: 'moderator' });
  expect(doc.getElementById('moderator-controls').hidden).toBe(false);
  expect(doc.getElementById('moderator-toolbar').hidden).toBe(false);
  callbacks['mute-everyone']!();
  expect(api.executeCommand).toHaveBeenCalledWith('muteEveryone', 'audio');
  callbacks['start-recording']!();
  expect(api.executeCommand).toHaveBeenCalledWith('startRecording', { mode: 'file' });
  expect(doc.getElementById('recording-status').textContent).toContain('waiting');
  handlers['recordingStatusChanged']!({ mode: 'file', on: true });
  expect(doc.getElementById('recording-status').textContent).toBe('Recording is active.');
  callbacks['stop-recording']!();
  expect(api.executeCommand).toHaveBeenCalledWith('stopRecording', 'file');
  doc.getElementById('room-name').value = ' Study group ';
  callbacks['create-room']!();
  expect(api.executeCommand).toHaveBeenCalledWith('addBreakoutRoom', 'Study group');
  handlers['breakoutRoomsUpdated']!({ main: { id: 'main', isMainRoom: true }, one: { id: 'room-1', name: '<b>Group</b>' } });
  expect(doc.getElementById('rooms').children[0]?.textContent).toBe('Join <b>Group</b>');
  callbacks['join-created']!();
  expect(api.executeCommand).toHaveBeenCalledWith('joinBreakoutRoom', 'room-1');
  handlers['participantRoleChanged']!({ role: 'participant' });
  expect(doc.getElementById('moderator-controls').hidden).toBe(true);
  expect(doc.getElementById('moderator-toolbar').hidden).toBe(true);
  api.executeCommand.mockClear();
  callbacks['mute-everyone']!();
  expect(api.executeCommand).not.toHaveBeenCalled();
});

test('a camera error is shown while keeping the video room available', async () => {
  credentialsMock.mockResolvedValue(credentials);
  const view = render(<JitsiRoom sessionId="session-1" title="System design" />);
  await flushAllPendingWork();
  fireEvent(view.getByTestId('jitsi-room-webview'), 'message', { nativeEvent: { data: JSON.stringify({ type: 'camera-error' }) } });
  expect(view.getByText('The camera could not start. Check camera permission, close other apps using it, and try again.')).toBeTruthy();
  expect(view.getByTestId('jitsi-room-webview')).toBeTruthy();
});

test('video participants and raised hands update, and only a moderator can request mute or removal', () => {
  const { html } = buildJitsiEmbed(credentials);
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  type Node = { textContent: string; type: string; hidden: boolean; value: string; children: Node[]; click?: () => void; addEventListener: (name: string, fn: () => void) => void; setAttribute: (name: string, value: string) => void; replaceChildren: () => void; appendChild: (child: Node) => void };
  const makeNode = (): Node => ({ textContent: '', type: '', hidden: true, value: '', children: [], addEventListener(_name, fn) { this.click = fn; }, setAttribute() {}, replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); } });
  const nodes = new Map<string, Node>();
  const doc = { getElementById: (id: string) => { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id)!; }, createElement: makeNode };
  const handlers: Record<string, (event: any) => void> = {};
  const api = { addListener: jest.fn((name: string, fn: (event: any) => void) => { handlers[name] = fn; }), executeCommand: jest.fn(), dispose: jest.fn() };
  const confirm = jest.fn(() => true);
  new Function('window', 'document', 'JitsiMeetExternalAPI', script!)({ ReactNativeWebView: { postMessage: jest.fn() }, addEventListener: jest.fn(), confirm }, doc, jest.fn(() => api));
  handlers.videoConferenceJoined!({ id: 'host', displayName: 'Host' });
  handlers.participantJoined!({ id: 'learner', displayName: '<Learner>' });
  handlers.raiseHandUpdated!({ id: 'learner', handRaised: 42 });
  const roster = () => doc.getElementById('video-participants').children;
  expect(roster()[1]!.children[0]!.textContent).toBe('<Learner> · Hand raised');
  expect(roster()[1]!.children).toHaveLength(1);
  handlers.participantRoleChanged!({ role: 'moderator' });
  const mute = roster()[1]!.children[1]!;
  const remove = roster()[1]!.children[2]!;
  const spotlight = roster()[1]!.children[3]!;
  mute.click!();
  remove.click!();
  expect(api.executeCommand).toHaveBeenCalledWith('muteRemoteParticipant', 'learner', 'audio');
  expect(api.executeCommand).toHaveBeenCalledWith('kickParticipant', 'learner');
  spotlight.click!();
  expect(api.executeCommand).toHaveBeenCalledWith('pinParticipant', 'learner');
  expect(api.executeCommand).toHaveBeenCalledWith('setFollowMe', true);
  handlers.participantRoleChanged!({ role: 'participant' });
  api.executeCommand.mockClear();
  mute.click!(); remove.click!(); spotlight.click!();
  expect(api.executeCommand).not.toHaveBeenCalled();
  handlers.participantLeft!({ id: 'learner' });
  expect(roster()).toHaveLength(1);
});

test('merges the initial roster with joins and departures received while it loads', async () => {
  const { html } = buildJitsiEmbed(credentials);
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  type Node = { textContent: string; hidden: boolean; children: Node[]; addEventListener: () => void; setAttribute: () => void; replaceChildren: () => void; appendChild: (child: Node) => void };
  const makeNode = (): Node => ({ textContent: '', hidden: false, children: [], addEventListener() {}, setAttribute() {}, replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); } });
  const nodes = new Map<string, Node>();
  const doc = { getElementById: (id: string) => { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id)!; }, createElement: makeNode };
  const handlers: Record<string, (event: any) => void> = {};
  let resolveRooms!: (value: unknown) => void;
  const api = { addListener: jest.fn((name: string, callback: (event: any) => void) => { handlers[name] = callback; }), executeCommand: jest.fn(), dispose: jest.fn(), getRoomsInfo: () => new Promise(resolve => { resolveRooms = resolve; }) };
  new Function('window', 'document', 'JitsiMeetExternalAPI', script!)({ ReactNativeWebView: { postMessage: jest.fn() }, addEventListener: jest.fn() }, doc, jest.fn(() => api));
  handlers.videoConferenceJoined!({ id: 'host', displayName: 'Host' });
  handlers.participantLeft!({ id: 'gone' });
  handlers.participantJoined!({ id: 'new', displayName: 'New' });
  await act(async () => { resolveRooms({ rooms: [{ isMainRoom: true, participants: [{ id: 'host', displayName: 'Host' }, { id: 'gone', displayName: 'Gone' }, { id: 'existing', displayName: 'Existing' }] }] }); });
  const names = doc.getElementById('video-participants').children.map(row => row.children[0]?.textContent);
  expect(names).toEqual(['Host (you)', 'New', 'Existing']);
});

test('Jitsi camera and microphone failures are forwarded to the app', () => {
  const { html } = buildJitsiEmbed(credentials);
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  const handlers: Record<string, () => void> = {};
  const api = { addListener: jest.fn((name: string, callback: () => void) => { handlers[name] = callback; }), executeCommand: jest.fn(), dispose: jest.fn() };
  const postMessage = jest.fn();
  const doc = { getElementById: () => ({ addEventListener: jest.fn() }) };
  new Function('window', 'document', 'JitsiMeetExternalAPI', script!)({ ReactNativeWebView: { postMessage }, addEventListener: jest.fn() }, doc, jest.fn(() => api));
  handlers['cameraError']!();
  handlers['micError']!();
  expect(postMessage).toHaveBeenCalledWith(JSON.stringify({ type: 'camera-error' }));
  expect(postMessage).toHaveBeenCalledWith(JSON.stringify({ type: 'microphone-error' }));
});
