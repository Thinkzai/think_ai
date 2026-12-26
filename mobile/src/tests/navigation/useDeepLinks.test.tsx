import type { NavigationContainerRef } from '@react-navigation/native';
import { act, renderHook } from '@testing-library/react-native';
import { Linking } from 'react-native';

import { __resetSessionForTests, signIn } from '@/api/session';
import { useDeepLinks } from '@/navigation/useDeepLinks';
import { rememberPendingDeepLink, __resetPendingDeepLinkForTests } from '@/navigation/deepLinks';
import type { RootStackParamList } from '@/navigation/types';
import { flushAllPendingWork } from '../helpers';

let mockNotificationListener: ((url: string) => void) | undefined;
jest.mock('@/features/notifications/pushRegistration', () => ({
  subscribeToNotificationDeepLinks: (handler: (url: string) => void) => { mockNotificationListener = handler; return () => { mockNotificationListener = undefined; }; },
}));

type Listener = (event: { url: string }) => void;

function createRef(ready: boolean) {
  const navigate = jest.fn();
  let isReady = ready;
  const ref = {
    isReady: jest.fn(() => isReady),
    navigate,
  } as unknown as NavigationContainerRef<RootStackParamList>;
  return {
    ref,
    navigate,
    setReady: (value: boolean) => {
      isReady = value;
    },
  };
}

describe('useDeepLinks', () => {
  let listener: Listener | undefined;

  beforeEach(() => {
    listener = undefined;
    mockNotificationListener = undefined;
    jest
      .spyOn(Linking, 'addEventListener')
      .mockImplementation((_type, handler) => {
        listener = handler as Listener;
        return { remove: jest.fn() } as unknown as ReturnType<
          typeof Linking.addEventListener
        >;
      });
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
  });

  afterEach(() => {
    __resetSessionForTests();
    __resetPendingDeepLinkForTests();
    jest.restoreAllMocks();
  });

  it('navigates when an incoming URL maps to a route for the signed-in audience', async () => {
    await signIn('learner-1', 'test-token', {
      name: 'Learner',
      email: 'learner@example.com',
      role: 'Learner',
    });
    const { ref, navigate } = createRef(true);
    renderHook(() => useDeepLinks(ref, 'Learner'));

    act(() => {
      listener?.({ url: 'thinkzai://learner/courses/course-1?moduleId=mod-1' });
    });

    expect(navigate).toHaveBeenCalledWith('CourseDetail', {
      courseId: 'course-1',
      moduleId: 'mod-1',
    });
  });

  it('redirects auth-gated links to sign-in when signed out', () => {
    const { ref, navigate } = createRef(true);
    renderHook(() => useDeepLinks(ref));

    act(() => {
      listener?.({ url: 'thinkzai://forum/moderate' });
    });

    expect(navigate).toHaveBeenCalledWith('Login');
  });

  it('routes notification taps through the same sign-in guard', () => {
    const { ref, navigate } = createRef(true);
    renderHook(() => useDeepLinks(ref));
    act(() => mockNotificationListener?.('thinkz://live/session-7'));
    expect(navigate).toHaveBeenCalledWith('Login');
  });

  it('ignores external notification URLs', () => {
    const { ref, navigate } = createRef(true);
    renderHook(() => useDeepLinks(ref));
    act(() => mockNotificationListener?.('https://app.thinkzai.com.evil.test/forum'));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('ignores URLs that resolve to nothing', () => {
    const { ref, navigate } = createRef(true);
    renderHook(() => useDeepLinks(ref));

    act(() => {
      listener?.({ url: 'thinkzai://deep/unknown' });
    });

    expect(navigate).not.toHaveBeenCalled();
  });

  it('defers the launch URL until the container is ready', async () => {
    await signIn('learner-1', 'test-token', {
      name: 'Learner',
      email: 'learner@example.com',
      role: 'Learner',
    });
    const { ref, navigate, setReady } = createRef(false);
    jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('thinkzai://search');

    const { result } = renderHook(() => useDeepLinks(ref, 'Learner'));

    await flushAllPendingWork();
    expect(navigate).not.toHaveBeenCalled();

    setReady(true);
    act(() => {
      result.current.handleReady();
    });

    expect(navigate).toHaveBeenCalledWith('GlobalSearch', {});
  });

  it('remembers a signed-out link and opens it after sign-in', async () => {
    const { ref, navigate } = createRef(true);
    const { result, rerender } = renderHook(({ role }) => useDeepLinks(ref, role), { initialProps: { role: undefined as string | undefined } });
    act(() => listener?.({ url: 'thinkz://forum/thread/thread-7' }));
    expect(navigate).toHaveBeenCalledWith('Login');
    await act(async () => { await signIn('learner-1', 'test-token', { name: 'Learner', email: 'learner@example.com', role: 'Learner' }); });
    rerender({ role: 'Learner' });
    act(() => result.current.handleReady());
    expect(navigate).toHaveBeenCalledWith('ForumThread', { threadId: 'thread-7' });
  });

  it('resumes an authorized pending link when the authenticated navigator is ready', async () => {
    await signIn('learner-1', 'test-token', { name: 'Learner', email: 'learner@example.com', role: 'Learner' });
    rememberPendingDeepLink({ screen: 'ForumThread', params: { threadId: 'thread-7' } });
    const { ref, navigate } = createRef(true);
    const { result } = renderHook(() => useDeepLinks(ref, 'Learner'));
    act(() => result.current.handleReady());
    expect(navigate).toHaveBeenCalledWith('ForumThread', { threadId: 'thread-7' });
  });

  it('does not replay the launch URL when the role changes', async () => {
    const { ref } = createRef(true);
    const initial = jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    initial.mockClear();
    const { rerender } = renderHook(({ role }) => useDeepLinks(ref, role), { initialProps: { role: 'Learner' } });
    await flushAllPendingWork();
    rerender({ role: 'Admin' });
    await flushAllPendingWork();
    expect(initial).toHaveBeenCalledTimes(1);
  });

  it('navigates the launch URL once ready', async () => {
    await signIn('learner-1', 'test-token', {
      name: 'Learner',
      email: 'learner@example.com',
      role: 'Learner',
    });
    const { ref, navigate } = createRef(true);
    jest
      .spyOn(Linking, 'getInitialURL')
      .mockResolvedValue('thinkzai://learner/dashboard');

    renderHook(() => useDeepLinks(ref, 'Learner'));

    await flushAllPendingWork();

    expect(navigate).toHaveBeenCalledWith('LearnerDashboard', {});
  });
});
