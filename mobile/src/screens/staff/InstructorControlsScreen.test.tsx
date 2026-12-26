import { fireEvent, screen } from '@testing-library/react-native';
import { getLiveSession } from '@/api/liveStudioApi';
import { apiData } from '@/api/http';
import { getInstructorControls, saveInstructorControls } from '@/api/staffApi';
import { flushAllPendingWork, renderScreen } from '@/tests/helpers';
import { InstructorControlsScreen } from './InstructorControlsScreen';

jest.setTimeout(90000);
jest.mock('@/api/http', () => ({ ApiError: class extends Error {}, apiData: jest.fn() }));
jest.mock('@/api/liveStudioApi', () => ({ getLiveSession: jest.fn(), listLiveSessions: jest.fn() }));
jest.mock('@/api/staffApi', () => ({ getInstructorControls: jest.fn(), saveInstructorControls: jest.fn() }));

const controls = { muted: false, chatDisabled: false, spotlight: false, recording: false };
beforeEach(() => {
  jest.clearAllMocks();
  (getInstructorControls as jest.Mock).mockResolvedValue({ checklist: [], controls, updatedAt: null });
  (getLiveSession as jest.Mock).mockResolvedValue({ id: 's1', title: 'Class', status: 'ended', attendees: [{ userId: '1' }], polls: [], messages: [] });
});

test('restores the previous checklist if saving fails', async () => {
  (saveInstructorControls as jest.Mock).mockRejectedValue(new Error('offline'));
  renderScreen(InstructorControlsScreen, { name: 'InstructorControls', params: { sessionId: 's1' } });
  await flushAllPendingWork();
  fireEvent.press(screen.getByText(/Test microphone/));
  await flushAllPendingWork();
  expect(screen.getByText('0 of 5 checks complete')).toBeTruthy();
  expect(screen.getByText('Save failed. Please try again.')).toBeTruthy();
  expect(screen.getByText('Participants recorded: 1')).toBeTruthy();
});

test('validates a topic and requests an editable content draft', async () => {
  (apiData as jest.Mock).mockResolvedValue({ structured: true, draft: { title: 'HTTP' } });
  renderScreen(InstructorControlsScreen, { name: 'InstructorControls', params: { sessionId: 's1' } });
  await flushAllPendingWork();
  fireEvent.press(screen.getByText('Generate a content draft'));
  fireEvent.press(screen.getByText('Generate draft'));
  expect(apiData).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByLabelText('Topic'), 'HTTP');
  fireEvent.press(screen.getByText('Generate draft'));
  await flushAllPendingWork();
  expect(apiData).toHaveBeenCalledWith('/copilot/generate', { method: 'POST', body: { topic: 'HTTP', contentType: 'outline', additionalContext: '' } });
  expect(screen.getByLabelText('Generated draft').props.value).toContain('HTTP');
});
