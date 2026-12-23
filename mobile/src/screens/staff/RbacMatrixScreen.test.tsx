import { act, fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { getRbacMatrix, saveRbacOverride, saveRbacPermission } from '@/api/staffApi';
import { flushAllPendingWork, renderScreen } from '@/tests/helpers';
import { RbacMatrixScreen } from './RbacMatrixScreen';

jest.setTimeout(90000);
jest.mock('@/api/staffApi', () => ({ getRbacMatrix: jest.fn(), saveRbacOverride: jest.fn(), saveRbacPermission: jest.fn() }));
const matrix = { roles: ['Admin', 'Learner'], permissions: ['view'], grants: { Admin: [], Learner: ['view'] }, inheritance: ['Admin', 'Learner'], overrides: {}, effective: { Admin: ['view'], Learner: ['view'] } };
beforeEach(() => { jest.clearAllMocks(); (getRbacMatrix as jest.Mock).mockResolvedValue(matrix); });

test('shows inherited access and stages an explicit override until confirmed', async () => {
  const alert = jest.spyOn(Alert, 'alert');
  try {
    renderScreen(RbacMatrixScreen, { name: 'RbacMatrix' });
    await flushAllPendingWork();
    expect(screen.getByText('Allowed · Inherited from Learner')).toBeTruthy();
    expect(screen.getByLabelText('Direct grant view for Admin').props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByLabelText('Deny override view for Admin'));
    expect(screen.getByText('1 unsaved change')).toBeTruthy();
    expect(screen.getByLabelText('Direct grant view for Admin').props.accessibilityState.disabled).toBe(true);
    expect(saveRbacOverride).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText('Save changes'));
    expect(saveRbacOverride).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]?.[2];
    await act(async () => { buttons?.find((button) => button.text === 'Confirm')?.onPress?.(); });
    await flushAllPendingWork();
    expect(saveRbacOverride).toHaveBeenCalledWith('Admin', 'view', 'deny');
    expect(saveRbacPermission).not.toHaveBeenCalled();
    expect(screen.getByText('No unsaved changes')).toBeTruthy();
  } finally { alert.mockRestore(); }
});

test('keeps edits unsaved when the server matrix changed', async () => {
  const alert = jest.spyOn(Alert, 'alert');
  try {
    (getRbacMatrix as jest.Mock).mockResolvedValueOnce(matrix).mockResolvedValueOnce({ ...matrix, grants: { ...matrix.grants, Learner: [] } });
    renderScreen(RbacMatrixScreen, { name: 'RbacMatrix' });
    await flushAllPendingWork();
    fireEvent.press(screen.getByLabelText('Deny override view for Admin'));
    fireEvent.press(screen.getByText('Save changes'));
    await act(async () => { alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Confirm')?.onPress?.(); });
    await flushAllPendingWork();
    expect(saveRbacOverride).not.toHaveBeenCalled();
    expect(screen.getByText(/Permissions changed on the server/)).toBeTruthy();
    expect(screen.getByText('1 unsaved change')).toBeTruthy();
  } finally { alert.mockRestore(); }
});

test('warns before leaving and lets the user discard staged changes', async () => {
  const alert = jest.spyOn(Alert, 'alert');
  try {
    const view = renderScreen(RbacMatrixScreen, { name: 'RbacMatrix' });
    await flushAllPendingWork();
    fireEvent.press(screen.getByLabelText('Deny override view for Admin'));
    const listener = view.navigation.addListener.mock.calls.filter((call) => call[0] === 'beforeRemove').at(-1)?.[1];
    const preventDefault = jest.fn();
    act(() => { listener({ preventDefault, data: { action: { type: 'GO_BACK' } } }); });
    expect(preventDefault).toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Discard unsaved changes?', expect.any(String), expect.any(Array));
    fireEvent.press(screen.getByText('Discard changes'));
    const buttons = alert.mock.calls.at(-1)?.[2];
    act(() => { buttons?.find((button) => button.text === 'Confirm')?.onPress?.(); });
    expect(screen.getByText('No unsaved changes')).toBeTruthy();
    expect(saveRbacOverride).not.toHaveBeenCalled();
  } finally { alert.mockRestore(); }
});

test('retains only the unsaved changes when a later request fails', async () => {
  const alert = jest.spyOn(Alert, 'alert');
  const two = { ...matrix, permissions: ['view', 'edit'] };
  try {
    (getRbacMatrix as jest.Mock).mockResolvedValue(two);
    (saveRbacOverride as jest.Mock).mockResolvedValue({ success: true });
    (saveRbacPermission as jest.Mock).mockRejectedValue(new Error('offline'));
    renderScreen(RbacMatrixScreen, { name: 'RbacMatrix' });
    await flushAllPendingWork();
    fireEvent.press(screen.getByLabelText('Deny override view for Admin'));
    fireEvent.press(screen.getByLabelText('Direct grant edit for Admin'));
    fireEvent.press(screen.getByText('Save changes'));
    await act(async () => { alert.mock.calls[0]?.[2]?.find((button) => button.text === 'Confirm')?.onPress?.(); });
    await flushAllPendingWork();
    expect(saveRbacOverride).toHaveBeenCalledWith('Admin', 'view', 'deny');
    expect(saveRbacPermission).toHaveBeenCalledWith('Admin', 'edit', true);
    expect(screen.getByText('1 unsaved change')).toBeTruthy();
    expect(screen.getByText(/Successfully saved changes remain applied/)).toBeTruthy();
  } finally { alert.mockRestore(); }
});
