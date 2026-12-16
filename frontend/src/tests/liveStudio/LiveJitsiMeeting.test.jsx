import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import LiveJitsiMeeting, { jitsiMeetingUrl } from '../../pages/liveStudio/LiveJitsiMeeting';
import { getStudioJitsiCredentials, joinStudioSession } from '../../services/studioApi';

vi.mock('../../services/studioApi', () => ({ getStudioJitsiCredentials: vi.fn(), joinStudioSession: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

it('loads a meeting using the backend credentials and session', async () => {
  getStudioJitsiCredentials.mockResolvedValue({ domain: 'live.thinkzai.com', room: 'thinkz-session-1', token: 'local-test-token' });
  joinStudioSession.mockResolvedValue({ title: 'Demo class' });
  render(<MemoryRouter><LiveJitsiMeeting sessionId="session-1" /></MemoryRouter>);
  const frame = await screen.findByTitle('Demo class meeting');
  expect(frame).toHaveAttribute('src', 'https://live.thinkzai.com/thinkz-session-1?jwt=local-test-token');
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(joinStudioSession).toHaveBeenCalledWith('session-1');
});

it('shows a backend error without opening a demo room', async () => {
  getStudioJitsiCredentials.mockRejectedValue(new Error('Jitsi is not configured'));
  render(<MemoryRouter><LiveJitsiMeeting sessionId="session-1" /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Jitsi is not configured');
  expect(screen.queryByTitle(/meeting$/)).not.toBeInTheDocument();
  expect(joinStudioSession).not.toHaveBeenCalled();
});

it('rejects non-HTTPS and malformed meeting URLs', () => {
  expect(() => jitsiMeetingUrl({ domain: 'http://example.com', room: 'room', token: 'token' })).toThrow('Invalid meeting configuration.');
  expect(() => jitsiMeetingUrl({ domain: 'https://example.com/path', room: 'room', token: 'token' })).toThrow('Invalid meeting configuration.');
  expect(() => jitsiMeetingUrl({ domain: 'example.com', room: '../escape', token: 'token' })).toThrow('Invalid meeting configuration.');
});
