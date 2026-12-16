import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import AdminLayout from '../../layouts/AdminLayout';

vi.mock('react-redux', () => ({
  useDispatch: () => () => {},
  useSelector: (selector) => selector({ auth: { user: { name: 'Admin' } } }),
}));
vi.mock('../../components/ThemeContext', () => ({ useTheme: () => ({ isDarkMode: false, toggleTheme: () => {} }) }));
vi.mock('../../components/preferenceNotification/PreferenceNotificationsDropDown', () => ({ default: () => null }));
vi.mock('../../features/preferenceNotification/preferenceNotificationSlice', () => ({ selectUnreadCount: () => 0 }));

it('navigates to the admin dashboard using the accessible logo link', () => {
  render(<MemoryRouter initialEntries={['/admin/users']}><Routes>
    <Route path="/admin" element={<AdminLayout />}>
      <Route path="users" element={<p>Users page</p>} />
      <Route path="dashboard" element={<p>Dashboard home</p>} />
    </Route>
  </Routes></MemoryRouter>);
  const links = screen.getAllByRole('link', { name: 'Thinkz.ai admin dashboard home' });
  expect(links).toHaveLength(2);
  expect(screen.getAllByRole('link', { name: 'Live Studio' })[0]).toHaveAttribute('href', '/live-studio');
  fireEvent.click(links[0]);
  expect(screen.getByText('Dashboard home')).toBeInTheDocument();
});
