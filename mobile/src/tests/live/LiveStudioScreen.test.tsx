import { fireEvent } from '@testing-library/react-native';

import {
  createLiveSession,
  getBreakoutRooms,
  getLiveMessages,
  joinLiveSession,
  joinBreakoutRoom,
  leaveBreakoutRoom,
  listLiveSessions,
  setLiveChatDisabled,
} from '@/api/liveStudioApi';
import { LiveStudioScreen } from '@/screens/staff/LiveStudioScreen';
import { flushAllPendingWork, renderScreen } from '@/tests/helpers';

let mockRole = 'Instructor';
jest.mock('@/lms/LmsProvider', () => ({
  useLms: () => ({ account: { id: 7, role: mockRole } }),
}));

jest.mock('@/api/liveStudioApi', () => ({
  listLiveSessions: jest.fn(),
  createLiveSession: jest.fn(),
  joinLiveSession: jest.fn(),
  getLiveMessages: jest.fn(),
  getBreakoutRooms: jest.fn(),
  sendLiveMessage: jest.fn(),
  updateLiveSessionStatus: jest.fn(),
  createLivePoll: jest.fn(),
  createBreakoutRoom: jest.fn(),
  joinBreakoutRoom: jest.fn(),
  leaveBreakoutRoom: jest.fn(),
  voteLivePoll: jest.fn(),
  setLiveChatDisabled: jest.fn(),
  getJitsiCredentials: jest.fn(),
}));

jest.mock('@/offline/liveChatQueue', () => ({
  flushLiveChat: jest.fn(async () => 0),
  queueLiveChat: jest.fn(async () => undefined),
}));

const listMock = listLiveSessions as jest.MockedFunction<typeof listLiveSessions>;
const createMock = createLiveSession as jest.MockedFunction<typeof createLiveSession>;
const joinMock = joinLiveSession as jest.MockedFunction<typeof joinLiveSession>;
const messagesMock = getLiveMessages as jest.MockedFunction<typeof getLiveMessages>;
const roomsMock = getBreakoutRooms as jest.MockedFunction<typeof getBreakoutRooms>;

const session = {
  id: 'session-a',
  title: 'System design',
  hostId: '7',
  status: 'scheduled',
  scheduledAt: null,
  startedAt: null,
  attendees: [],
  polls: [],
  messages: [],
};

beforeEach(() => {
  mockRole = 'Instructor';
  jest.clearAllMocks();
  listMock.mockResolvedValue([session]);
  joinMock.mockResolvedValue(session);
  messagesMock.mockResolvedValue([]);
  roomsMock.mockResolvedValue([]);
});

test('host can disable Live Studio chat and the composer stops accepting messages', async () => {
  (setLiveChatDisabled as jest.Mock).mockResolvedValue({ ...session, chatDisabled: true });
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio', params: { sessionId: 'session-a' } });
  await flushAllPendingWork();
  fireEvent.press(view.getByText('Disable Live Studio chat'));
  await flushAllPendingWork();
  expect(setLiveChatDisabled).toHaveBeenCalledWith('session-a', true);
  expect(view.getByText('Enable Live Studio chat')).toBeTruthy();
  expect(view.getByPlaceholderText('Send message').props.editable).toBe(false);
}, 90000);

test('shows server sessions and joins the selected class instead of a fixed demo id', async () => {
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio' });
  await flushAllPendingWork();

  expect(view.getByText('System design')).toBeTruthy();
  fireEvent.press(view.getByText('System design'));
  await flushAllPendingWork();

  expect(joinMock).toHaveBeenCalledWith('session-a');
  expect(joinMock).not.toHaveBeenCalledWith('demo-live-session');
  expect(view.getByText('Video room')).toBeTruthy();
  expect(view.getByText('Join video')).toBeTruthy();
});

test('creates a live class explicitly and opens the created session', async () => {
  const created = { ...session, id: 'session-new', title: 'New class' };
  createMock.mockResolvedValue(created);
  joinMock.mockResolvedValue(created);

  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio' });
  await flushAllPendingWork();

  fireEvent.changeText(view.getByPlaceholderText('Class title'), 'New class');
  fireEvent.press(view.getByText('Create live class'));
  await flushAllPendingWork();

  expect(createMock).toHaveBeenCalledWith({ title: 'New class', scheduledAt: undefined });
  expect(joinMock).toHaveBeenCalledWith('session-new');
});

test('a deep-linked session is joined directly without selecting a demo session', async () => {
  const view = renderScreen(LiveStudioScreen, {
    name: 'LiveStudio',
    params: { sessionId: 'session-a' },
  });
  await flushAllPendingWork();

  expect(joinMock).toHaveBeenCalledWith('session-a');
  expect(joinMock).not.toHaveBeenCalledWith('demo-live-session');
  expect(view.getByText('Video room')).toBeTruthy();
});

test('polling skips a new refresh while the previous request is still in flight', async () => {
  let resolveJoin!: (value: typeof session) => void;
  joinMock.mockImplementation(() => new Promise((resolve) => { resolveJoin = resolve; }));

  renderScreen(LiveStudioScreen, {
    name: 'LiveStudio',
    params: { sessionId: 'session-a' },
  });
  await flushAllPendingWork();

  expect(joinMock).toHaveBeenCalledTimes(1);
  await flushAllPendingWork(5, 8000);
  expect(joinMock).toHaveBeenCalledTimes(1);

  resolveJoin(session);
  await flushAllPendingWork();
  expect(joinMock).toHaveBeenCalledTimes(1);
});


test('joining a breakout room checks the current participant, not whether anyone is in the room', async () => {
  roomsMock.mockResolvedValue([{ id: 9, name: 'Group A', status: 'open', members: [{ userId: '8', userName: 'Another learner' }] }]);
  (joinBreakoutRoom as jest.Mock).mockResolvedValue({});
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio', params: { sessionId: 'session-a' } });
  await flushAllPendingWork();
  fireEvent.press(view.getByText('Join'));
  await flushAllPendingWork();
  expect(joinBreakoutRoom).toHaveBeenCalledWith(9);
  expect(leaveBreakoutRoom).not.toHaveBeenCalled();
});


test('rejects an invalid meeting date before creating a session', async () => {
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio' });
  await flushAllPendingWork();
  fireEvent.changeText(view.getByPlaceholderText('Class title'), 'Test class');
  fireEvent.changeText(view.getByPlaceholderText('YYYY-MM-DD'), '2026-02-30');
  fireEvent.changeText(view.getByPlaceholderText('HH:mm'), '10:00');
  fireEvent.press(view.getByText('Create live class'));
  expect(createMock).not.toHaveBeenCalled();
  expect(view.getByText('Choose a valid calendar date and time. Tap to retry.')).toBeTruthy();
});

test('sends a valid local meeting time as an absolute timestamp', async () => {
  createMock.mockResolvedValue(session);
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio' });
  await flushAllPendingWork();
  fireEvent.changeText(view.getByPlaceholderText('Class title'), 'Test class');
  fireEvent.changeText(view.getByPlaceholderText('YYYY-MM-DD'), '2026-12-22');
  fireEvent.changeText(view.getByPlaceholderText('HH:mm'), '10:00');
  fireEvent.press(view.getByText('Create live class'));
  await flushAllPendingWork();
  expect(createMock).toHaveBeenCalledWith({ title: 'Test class', scheduledAt: new Date('2026-12-22T10:00').toISOString() });
});


test('a learner can create a meeting with duration and planned participants', async () => {
  mockRole = 'Learner';
  createMock.mockResolvedValue(session);
  const view = renderScreen(LiveStudioScreen, { name: 'LiveStudio' });
  await flushAllPendingWork();
  fireEvent.changeText(view.getByPlaceholderText('Class title'), 'Study group');
  fireEvent.changeText(view.getByPlaceholderText('For example, 60'), '45');
  fireEvent.changeText(view.getByPlaceholderText('Email addresses, separated by commas'), 'a@example.test, b@example.test');
  fireEvent.press(view.getByText('Create live class'));
  await flushAllPendingWork();
  expect(createMock).toHaveBeenCalledWith({ title: 'Study group', scheduledAt: undefined, durationMinutes: 45, participants: ['a@example.test', 'b@example.test'] });
});
