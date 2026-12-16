import { act, fireEvent, screen } from '@testing-library/react-native';
import { getAttendanceReport } from '@/api/staffApi';
import { renderWithProviders } from '@/tests/helpers';
import { AttendanceReportScreen } from './AttendanceReportScreen';
jest.setTimeout(120000);
jest.mock('@/api/staffApi', () => ({ getAttendanceReport: jest.fn() }));
beforeEach(() => { jest.clearAllMocks(); (getAttendanceReport as jest.Mock).mockReset(); });
test('loads the selected status and ignores out-of-order responses', async () => {
  let present!: (value: unknown) => void; let absent!: (value: unknown) => void;
  (getAttendanceReport as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { present = resolve; })).mockImplementationOnce(() => new Promise(resolve => { absent = resolve; }));
  renderWithProviders(<AttendanceReportScreen />);
  fireEvent.press(screen.getByText('PRESENT')); fireEvent.press(screen.getByText('ABSENT'));
  expect(getAttendanceReport).toHaveBeenNthCalledWith(1, '', '', 'PRESENT');
  expect(getAttendanceReport).toHaveBeenNthCalledWith(2, '', '', 'ABSENT');
  const row = { studentName: 'Absent learner', studentEmail: 'a@example.test', courseTitle: 'Course', sessionDate: '2026-12-15', sessionTitle: 'Session', status: 'ABSENT' };
  await act(async () => { absent([row]); });
  await act(async () => { present([{ ...row, studentName: 'Present learner', status: 'PRESENT' }]); });
  expect(screen.getByText('Absent learner')).toBeTruthy(); expect(screen.queryByText('Present learner')).toBeNull();
});
test('changing dates clears stale results', async () => {
  (getAttendanceReport as jest.Mock).mockResolvedValue([{ studentName: 'Learner', studentEmail: 'a@example.test', courseTitle: 'Course', sessionDate: '2026-12-15', sessionTitle: 'Session', status: 'PRESENT' }]);
  renderWithProviders(<AttendanceReportScreen />);
  await act(async () => { fireEvent.press(screen.getByText('Load report')); });
  expect(screen.getByText('Learner')).toBeTruthy();
  fireEvent.changeText(screen.getByPlaceholderText('From YYYY-MM-DD'), '2026-12-01');
  expect(screen.queryByText('Learner')).toBeNull();
  expect(screen.getByText('Date filters changed. Load the report to see matching records.')).toBeTruthy();
});


