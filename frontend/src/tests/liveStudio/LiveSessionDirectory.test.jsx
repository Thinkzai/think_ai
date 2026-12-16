import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import LiveSessionDirectory from '../../pages/liveStudio/LiveSessionDirectory';
import { createStudioSession, listStudioSessions } from '../../services/studioApi';
import { getCurrentUserRole } from '../../services/forumHttpClient';

vi.mock('../../services/studioApi', () => ({ createStudioSession: vi.fn(), listStudioSessions: vi.fn() }));
vi.mock('../../services/forumHttpClient', () => ({ getCurrentUserRole: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  listStudioSessions.mockResolvedValue([]);
});

it('lets an instructor create a live class and shows its link', async () => {
  getCurrentUserRole.mockReturnValue('Instructor');
  createStudioSession.mockResolvedValue({ id: 'session-1', title: 'Demo class', status: 'scheduled' });
  render(<MemoryRouter><LiveSessionDirectory /></MemoryRouter>);
  await screen.findByText('No live classes yet.');
  fireEvent.change(screen.getByLabelText('Live class title'), { target: { value: ' Demo class ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create live class' }));
  await waitFor(() => expect(createStudioSession).toHaveBeenCalledWith('Demo class'));
  expect(await screen.findByRole('link', { name: 'Open live class' })).toHaveAttribute('href', '/live-studio/session-1');
});

it('lists sessions for learners without offering creation', async () => {
  getCurrentUserRole.mockReturnValue('Learner');
  listStudioSessions.mockResolvedValue([{ id: 's1', title: 'Existing class', status: 'live' }]);
  render(<MemoryRouter><LiveSessionDirectory /></MemoryRouter>);
  expect(await screen.findByText('Existing class')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Create live class' })).not.toBeInTheDocument();
});

it('shows an API error instead of claiming that creation succeeded', async () => {
  getCurrentUserRole.mockReturnValue('Admin');
  createStudioSession.mockRejectedValue(new Error('Not authorized'));
  render(<MemoryRouter><LiveSessionDirectory /></MemoryRouter>);
  await screen.findByText('No live classes yet.');
  fireEvent.change(screen.getByLabelText('Live class title'), { target: { value: 'Demo class' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create live class' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Not authorized');
  expect(screen.queryByRole('link', { name: 'Open live class' })).not.toBeInTheDocument();
});

it('lets users retry after the session list cannot be loaded', async () => {
  getCurrentUserRole.mockReturnValue('Learner');
  listStudioSessions.mockReset().mockRejectedValueOnce(new Error('Network unavailable')).mockResolvedValueOnce([{ id: 's1', title: 'Recovered class', status: 'live' }]);
  render(<MemoryRouter><LiveSessionDirectory /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Network unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading classes' }));
  expect(await screen.findByText('Recovered class')).toBeInTheDocument();
});
