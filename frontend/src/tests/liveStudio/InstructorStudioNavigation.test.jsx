import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import InstructorDashboard from '../../pages/instructor_portal/InstructorDashboard';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
vi.mock('../../services/apiClient', () => ({ default: { get: () => Promise.resolve({ data: { data: {} } }) } }));
vi.mock('../../components/instructor/SessionPrepChecklist', () => ({ default: () => null }));

it('opens the authenticated live session directory', async () => {
  render(<InstructorDashboard />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Open Live Studio' }));
  expect(navigate).toHaveBeenCalledWith('/live-studio');
});
