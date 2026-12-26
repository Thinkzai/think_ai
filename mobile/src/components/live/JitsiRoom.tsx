import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

import { ApiError } from '@/api/http';
import { getJitsiCredentials, type JitsiCredentials } from '@/api/liveStudioApi';
import { radii, spacing, typography } from '@/theme/tokens';
import type { Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { buildJitsiEmbed } from './jitsiEmbed';

/**
 * Builds the self-hosted Jitsi Meet URL. Authentication uses the short-lived
 * token issued by the backend; the app's own bearer token is never exposed to
 * the embedded page.
 */
export function buildJitsiUrl(credentials: JitsiCredentials): string {
  const configured = (credentials.domain || '').trim().replace(/\/+$/, '');
  const base = /^https?:\/\//i.test(configured) ? configured : `https://${configured}`;
  const room = encodeURIComponent(credentials.room || 'live');
  const config = [
    'config.prejoinPageEnabled=false',
    'config.startWithAudioMuted=true',
    'config.startWithVideoMuted=false',
  ].join('&');
  return `${base}/${room}?jwt=${encodeURIComponent(credentials.token)}#${config}`;
}

async function requestMediaPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  const permissions = [
    PermissionsAndroid.PERMISSIONS.CAMERA,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  ];
  const result = await PermissionsAndroid.requestMultiple(permissions);
  return permissions.every((permission) => result[permission] === PermissionsAndroid.RESULTS.GRANTED);
}

export function JitsiRoom({ sessionId, title }: { sessionId: string; title: string }) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [credentials, setCredentials] = useState<JitsiCredentials | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const mounted = useRef(true);
  const requestVersion = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const load = useCallback(async function loadRoom() {
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
    const version = ++requestVersion.current;
    const isCurrent = () => mounted.current && requestVersion.current === version;
    setLoading(true);
    setError(null);
    setCredentials(null);
    setMediaNotice(null);
    try {
      const granted = await requestMediaPermissions();
      if (!isCurrent()) return;
      if (!granted) {
        setMediaNotice(
          'Camera or microphone permission was not granted. You can still watch and listen, then allow access in Android settings to speak or share video.',
        );
      }
      const next = await getJitsiCredentials(sessionId);
      buildJitsiEmbed(next); // Validate the configured origin before loading remote content.
      if (isCurrent()) setCredentials(next);
    } catch (caught) {
      if (isCurrent()) {
        if (caught instanceof ApiError && caught.status === 0) {
          setError('Video connection interrupted. Reconnecting automatically…');
          retryTimer.current = setTimeout(() => {
            retryTimer.current = null;
            if (mounted.current) void loadRoom();
          }, 5000);
        } else {
          setError(caught instanceof ApiError ? caught.message : 'Could not open the video room. Check your connection and try again.');
        }
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      requestVersion.current += 1;
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [load]);

  const reconnect = useCallback(() => {
    if (retryTimer.current) return;
    setError('Video connection interrupted. Reconnecting automatically…');
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      if (mounted.current) void load();
    }, 5000);
  }, [load]);

  const handleVideoEvent = useCallback((type: unknown) => {
    if (type === 'camera-error') {
      setMediaNotice('The camera could not start. Check camera permission, close other apps using it, and try again.');
    } else if (type === 'microphone-error') {
      setMediaNotice('The microphone could not start. Check microphone permission and try again.');
    } else if (type === 'load-error' || type === 'connection-failed') {
      reconnect();
    }
  }, [reconnect]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      if (event.data?.source === 'thinkz-jitsi') handleVideoEvent(event.data.type);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleVideoEvent]);

  if (loading) {
    return (
      <View style={styles.state}>
        <ActivityIndicator color={palette.brand} />
        <Text style={styles.muted}>Preparing the secure video room…</Text>
      </View>
    );
  }

  if (error || !credentials) {
    return (
      <View style={styles.state}>
        <Text style={styles.errorText}>{error || 'The video room is not available right now.'}</Text>
        <Pressable accessibilityRole="button" onPress={() => void load()} style={styles.secondary}>
          <Text style={styles.secondaryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  const embed = buildJitsiEmbed(credentials);
  return (
    <View style={styles.container}>
      {mediaNotice ? <Text style={styles.notice}>{mediaNotice}</Text> : null}
      {Platform.OS === 'web' ? createElement('iframe', {
        title: `${title} video room`, srcDoc: embed.html, ref: iframeRef,
        allow: 'camera; microphone; fullscreen; display-capture',
        style: { width: '100%', height: 480, border: 0, borderRadius: 12 },
      }) : <WebView
        testID="jitsi-room-webview"
        source={{ html: embed.html, baseUrl: embed.origin }}
        style={styles.webview}
        originWhitelist={['https://*', 'about:*']}
        javaScriptEnabled
        domStorageEnabled
        mediaPlaybackRequiresUserGesture={false}
        allowsInlineMediaPlayback
        allowsFullscreenVideo
        mediaCapturePermissionGrantType="grant"
        androidLayerType="hardware"
        onError={reconnect}
        onMessage={(event) => {
          try {
            const message = JSON.parse(event.nativeEvent.data);
            handleVideoEvent(message?.type);
          } catch { /* Ignore unrelated messages from the embedded page. */ }
        }}
        onShouldStartLoadWithRequest={(request) => request.url === 'about:blank' || request.url.startsWith(`${embed.origin}/`) || request.url === embed.origin}
        onHttpError={(event) => {
          if (event.nativeEvent.statusCode >= 400) {
            setError(`The video room could not be loaded (HTTP ${event.nativeEvent.statusCode}).`);
          }
        }}
        accessibilityLabel={`${title} video room`}
      />}
    </View>
  );
}

const createStyles = (palette: Palette) =>
  StyleSheet.create({
    container: {
      gap: spacing.xs,
      backgroundColor: '#050814',
      borderRadius: radii.lg,
      padding: spacing.xs,
      overflow: 'hidden',
      borderColor: palette.border,
      borderWidth: 1,
    },
    webview: { minHeight: 420, backgroundColor: '#050814', borderRadius: radii.md },
    state: {
      minHeight: 120,
      justifyContent: 'center',
      alignItems: 'center',
      gap: spacing.sm,
      padding: spacing.md,
      backgroundColor: palette.surface,
      borderRadius: radii.lg,
      borderColor: palette.border,
      borderWidth: 1,
    },
    muted: { ...typography.body, color: palette.textSecondary, textAlign: 'center' },
    errorText: { ...typography.body, color: palette.danger, textAlign: 'center' },
    notice: { ...typography.caption, color: palette.textSecondary, paddingHorizontal: spacing.xs },
    secondary: {
      borderWidth: 1,
      borderColor: palette.brand,
      borderRadius: radii.md,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    secondaryText: { ...typography.label, color: palette.brand },
  });
