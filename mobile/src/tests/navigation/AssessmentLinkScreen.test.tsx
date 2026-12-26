import { fireEvent, render } from '@testing-library/react-native';
import { AssessmentDestinations, resolveAssessmentCourses } from '@/lms/screens/AssessmentLinkScreen';

const mockEnrollments = jest.fn();
const mockPlayer = jest.fn();
let mockToken = 'token-1';
jest.mock('@/lms/api', () => ({ lmsApi: { enrollments: () => mockEnrollments(), player: (id: number) => mockPlayer(id) } }));
jest.mock('@/lms/LmsProvider', () => ({ useLms: () => ({ session: { token: 'token-1' } }) }));
jest.mock('@/api/session', () => ({ getSession: () => ({ token: mockToken }) }));
const navigation = { replace: jest.fn() };
const player = { enrollmentId: 4, course: { id: 5, title: 'React', modules: [{ assessments: [{ id: 7, status: 'ACTIVE' }] }] } };
beforeEach(() => { jest.clearAllMocks(); mockToken = 'token-1'; });

test('resolves the active assessment only from accessible courses', async () => {
  mockEnrollments.mockResolvedValue([{ courseAccess: true, batch: { course: { id: 5 } } }, { courseAccess: false, batch: { course: { id: 6 } } }]);
  mockPlayer.mockResolvedValue(player);
  const result = await resolveAssessmentCourses(7, 'token-1');
  expect(mockPlayer).toHaveBeenCalledTimes(1);
  expect(result.matches).toEqual([player]);
});

test('rejects stale results when the account changes', async () => {
  mockEnrollments.mockResolvedValue([{ courseAccess: true, batch: { course: { id: 5 } } }]);
  mockPlayer.mockImplementation(async () => { mockToken = 'token-2'; return player; });
  await expect(resolveAssessmentCourses(7, 'token-1')).rejects.toThrow('Your account changed');
});

test('opens the real assessment with its enrollment', () => {
  const screen = render(<AssessmentDestinations matches={[player] as any} assessmentId={7} navigation={navigation as any} />);
  fireEvent.press(screen.getByRole('button', { name: 'Open assessment' }));
  expect(navigation.replace).toHaveBeenCalledWith('AssessmentTaking', { assessmentId: 7, enrollmentId: 4 });
});
