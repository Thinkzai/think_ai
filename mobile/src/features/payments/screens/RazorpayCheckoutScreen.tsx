import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';

import { AppButton } from '@/components/common';
import type { ScreenProps } from '@/navigation/types';
import type { Palette } from '@/theme/tokens';
import { spacing, typography } from '@/theme/tokens';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { toErrorMessage } from '@/hooks/useAsyncResource';

import {
  buildRazorpayCheckoutHtml,
  createRazorpayOrder,
  isRazorpayDoneUrl,
  parseRazorpayDoneUrl,
  type RazorpayOrder,
} from '../razorpay';

type Phase = 'creating' | 'paying' | 'error';

/**
 * Razorpay checkout (Test Mode first, Live keys later): creates the order on the
 * backend, runs Razorpay Checkout in a WebView, and finishes on the backend's
 * `/razorpay/done` page, which reports whether the course was unlocked.
 */
export function RazorpayCheckoutScreen({ navigation, route }: ScreenProps<'RazorpayCheckout'>) {
  const styles = useThemedStyles(createStyles);
  const { courseId, courseTitle } = route.params;
  const [phase, setPhase] = useState<Phase>('creating');
  const [order, setOrder] = useState<RazorpayOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(false);

  const start = useCallback(async () => {
    setPhase('creating');
    setError(null);
    finished.current = false;
    try {
      setOrder(await createRazorpayOrder(courseId));
      setPhase('paying');
    } catch (cause) {
      setError(toErrorMessage(cause));
      setPhase('error');
    }
  }, [courseId]);

  useEffect(() => {
    void start();
  }, [start]);

  const finish = useCallback(
    (url: string) => {
      if (finished.current || !order) return;
      finished.current = true;
      const result = parseRazorpayDoneUrl(url);
      if (result.status === 'success') {
        const amountRupees = (result.amount ?? order.amount) / 100;
        navigation.replace('PaymentSuccess', {
          paymentId: result.paymentId ?? result.orderId,
          payment: {
            id: result.paymentId ?? order.orderId,
            planName: order.course.title,
            amount: amountRupees,
            currency: order.currency,
            transactionId: result.paymentId ?? order.orderId,
            paidAt: new Date().toISOString(),
            courseId: String(result.courseId ?? order.course.id),
            courseTitle: order.course.title,
            receiptEmail: order.prefill.email,
          },
        });
        return;
      }
      navigation.replace('PaymentFailed', {
        reason: 'declined',
        errorCode: result.code,
        message: result.reason ?? 'Payment was not completed.',
        preserve: true,
        formValues: { planId: `plan-${courseId}` },
      });
    },
    [courseId, navigation, order]
  );

  const onShouldStart = useCallback(
    (request: { url: string }) => {
      if (isRazorpayDoneUrl(request.url)) {
        finish(request.url);
        return false;
      }
      // UPI apps (Google Pay, PhonePe, Paytm, BHIM...) are opened through app
      // links such as gpay://, upi:// or intent://. A WebView cannot load
      // those, so hand them to Android; if no such app is installed, tell
      // the learner to pick another method instead of showing a broken page.
      if (!/^(https?|about|data|blob):/i.test(request.url)) {
        Linking.openURL(request.url).catch(() =>
          Alert.alert(
            'UPI app not found',
            'This UPI app is not installed on this device. Please choose Netbanking or Card instead.'
          )
        );
        return false;
      }
      return true;
    },
    [finish]
  );

  const onNavigation = useCallback(
    (state: WebViewNavigation) => {
      if (isRazorpayDoneUrl(state.url)) finish(state.url);
    },
    [finish]
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: { type?: string; message?: string } = {};
      try {
        message = JSON.parse(event.nativeEvent.data);
      } catch {
        return;
      }
      if (message.type === 'dismissed' && !finished.current) {
        navigation.goBack();
      } else if (message.type === 'error') {
        setError(message.message ?? 'Razorpay could not start.');
        setPhase('error');
      }
    },
    [navigation]
  );

  if (phase === 'error') {
    return (
      <SafeAreaView style={styles.center} testID="razorpay-error">
        <Text style={styles.title}>Payment could not start</Text>
        <Text style={styles.body}>{error}</Text>
        <AppButton onPress={() => void start()} testID="razorpay-retry" title="Try again" />
        <AppButton onPress={() => navigation.goBack()} title="Back" variant="secondary" />
      </SafeAreaView>
    );
  }

  if (phase === 'creating' || !order) {
    return (
      <SafeAreaView style={styles.center} testID="razorpay-creating">
        <ActivityIndicator size="large" />
        <Text style={styles.body}>Preparing secure payment for {courseTitle ?? 'your course'}…</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.flex} testID="razorpay-checkout">
      {order.mode === 'test' ? (
        <Text style={styles.testBanner} testID="razorpay-test-mode">
          Razorpay TEST mode · no real money
        </Text>
      ) : null}
      <WebView
        javaScriptEnabled
        domStorageEnabled
        onMessage={onMessage}
        onNavigationStateChange={onNavigation}
        onShouldStartLoadWithRequest={onShouldStart}
        originWhitelist={['*']}
        setSupportMultipleWindows={false}
        source={{ html: buildRazorpayCheckoutHtml(order), baseUrl: 'https://checkout.razorpay.com' }}
        style={styles.flex}
        testID="razorpay-webview"
      />
    </SafeAreaView>
  );
}

const createStyles = (palette: Palette) =>
  StyleSheet.create({
    flex: { flex: 1, backgroundColor: palette.background },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.md,
      padding: spacing.lg,
      backgroundColor: palette.background,
    },
    title: { ...typography.title, color: palette.textPrimary, textAlign: 'center' },
    body: { ...typography.body, color: palette.textSecondary, textAlign: 'center' },
    testBanner: {
      ...typography.caption,
      backgroundColor: '#fef3c7',
      color: '#92400e',
      paddingVertical: spacing.xs,
      textAlign: 'center',
    },
  });

export default RazorpayCheckoutScreen;
