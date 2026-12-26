import { useCallback, useEffect, useRef } from 'react';
import type { NavigationContainerRef } from '@react-navigation/native';

import {
  consumeAllowedPendingDeepLink,
  getInitialDeepLink,
  isAuthGatedRoute,
  resolveDeepLink,
  rememberPendingDeepLink,
  subscribeToDeepLinks,
  type DeepLinkResolution,
} from './deepLinks';
import type { RootStackParamList } from './types';
import { allowsAudience, roleHome, routeAudience } from '@/lms/access';
import { getSession } from '@/api/session';
import { subscribeToNotificationDeepLinks } from '@/features/notifications/pushRegistration';

/**
 * Bridges incoming deep links to the navigator.
 *
 * Applies sign-in gating (auth-gated routes bounce to the dashboard) and
 * defers the launch URL until the container reports ready via `handleReady`,
 * which should be wired to `NavigationContainer`'s `onReady`.
 */
export function useDeepLinks(
  navigationRef: NavigationContainerRef<RootStackParamList>,
  role?: string | null,
): { handleReady: () => void } {
  const pending = useRef<DeepLinkResolution | null>(null);
  const currentRole = useRef(role);
  currentRole.current = role;

  const apply = useCallback(
    (resolution: DeepLinkResolution) => {
      if (resolution.status === 'not-found') {
        return;
      }
      if (!navigationRef.isReady()) {
        pending.current = resolution;
        return;
      }
      if (isAuthGatedRoute(resolution.route.screen) && !getSession().isSignedIn) {
        rememberPendingDeepLink(resolution.route);
        navigationRef.navigate('Login');
        return;
      }
      const { screen, params } = resolution.route;
      const navigate = navigationRef.navigate as unknown as (
        name: string,
        args?: object
      ) => void;
      const audience = routeAudience[screen];
      if (audience && !allowsAudience(audience, currentRole.current)) {
        navigate(roleHome(currentRole.current));
        return;
      }
      navigate(screen, params);
    },
    [navigationRef]
  );

  useEffect(() => {
    let active = true;
    let received = false;
    const unsubscribe = subscribeToDeepLinks((resolution) => { if (resolution.status !== 'not-found') { received = true; apply(resolution); } });
    const unsubscribeNotifications = subscribeToNotificationDeepLinks((url) => {
      const resolution = resolveDeepLink(url);
      if (resolution.status !== 'not-found') { received = true; apply(resolution); }
    });
    void getInitialDeepLink().then((resolution) => {
      if (active && !received && resolution) apply(resolution);
    }).catch(() => undefined);
    return () => { active = false; unsubscribe(); unsubscribeNotifications(); };
  }, [apply]);

  const handleReady = useCallback(() => {
    const resolution = pending.current;
    pending.current = null;
    if (resolution) {
      apply(resolution);
      return;
    }
    if (getSession().isSignedIn && currentRole.current) {
      const route = consumeAllowedPendingDeepLink(currentRole.current);
      if (route) apply({ status: 'navigate', route });
    }
  }, [apply]);

  return { handleReady };
}

export default useDeepLinks;
