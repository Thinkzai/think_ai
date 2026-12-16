import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import AdminDashboardHome from '../../pages/admin/AdminDashboardHome';
import api from '../../api/axios';

vi.mock('../../api/axios', () => ({ default: { get: vi.fn() } }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }));
vi.mock('react-redux', () => ({ useDispatch: () => () => {}, useSelector: (selector) => selector({}) }));
vi.mock('../../features/courses/courseSlice', () => ({
  fetchCourses: () => ({}), selectCourses: () => [], selectCoursesLoading: () => false, selectCoursesPagination: () => ({}),
}));

beforeEach(() => vi.clearAllMocks());

it('shows the completion rate returned by the analytics API', async () => {
  api.get.mockResolvedValue({ data: { data: { kpis: { completionRate: 64.25 } } } });
  render(<AdminDashboardHome />);
  expect(await screen.findByText('64.3%')).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledWith('/lms/analytics');
});

it('shows unavailable instead of inventing a value when analytics fails', async () => {
  api.get.mockRejectedValue(new Error('API unavailable'));
  render(<AdminDashboardHome />);
  expect((await screen.findAllByText('Unavailable')).length).toBeGreaterThan(0);
});

it('shows real user and live session counts', async () => {
  api.get.mockImplementation((path) => Promise.resolve(path.endsWith('dashboard-counts')
    ? { data: { data: { totalUsers: 12, activeSessions: 3 } } }
    : { data: { data: { kpis: { completionRate: 64 } } } }));
  render(<AdminDashboardHome />);
  expect(await screen.findByText('12')).toBeInTheDocument();
  expect(await screen.findByText('3')).toBeInTheDocument();
  expect(screen.getByText('Revenue (MTD)')).toBeInTheDocument();
  expect(screen.getByText('Unavailable')).toBeInTheDocument();
});
