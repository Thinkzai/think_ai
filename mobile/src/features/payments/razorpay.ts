/**
 * Razorpay checkout for the mobile app (Test Mode first, Live keys later).
 *
 * The backend creates the order and holds the key secret; the app only gets the
 * public key id. Checkout runs in a WebView in Razorpay's redirect mode: after
 * paying, Razorpay posts the result to the backend callback, which verifies the
 * signature, unlocks the course and redirects to `/razorpay/done?status=...`.
 * The screen watches for that URL (bank pages open as popups, which a WebView
 * cannot hand back to the opener, so the JS-handler mode is not used here).
 */
import { API_BASE_URL, apiData } from '@/api/http';

export interface RazorpayConfig {
  configured: boolean;
  keyId?: string;
  mode?: 'test' | 'live';
}

export interface RazorpayOrder {
  orderId: string;
  amount: number; // paise
  currency: string;
  keyId: string;
  mode: 'test' | 'live';
  course: { id: number; title: string; price: number };
  prefill: { name: string; email: string };
}

export interface RazorpayResult {
  status: 'success' | 'failed';
  orderId?: string;
  paymentId?: string;
  courseId?: string;
  amount?: number; // paise
  code?: string;
  reason?: string;
}

export const RAZORPAY_CALLBACK_URL = `${API_BASE_URL}/v1/payments/razorpay/callback`;
export const RAZORPAY_DONE_URL = `${API_BASE_URL}/v1/payments/razorpay/done`;

export function fetchRazorpayConfig(): Promise<RazorpayConfig> {
  return apiData<RazorpayConfig>('/v1/payments/razorpay/config');
}

export function createRazorpayOrder(courseId: string | number): Promise<RazorpayOrder> {
  return apiData<RazorpayOrder>('/v1/payments/razorpay/order', {
    method: 'POST',
    body: { courseId: Number(courseId) },
  });
}

/** True when `url` is the backend's result page (the end of the checkout). */
export function isRazorpayDoneUrl(url: string): boolean {
  return url.startsWith(RAZORPAY_DONE_URL);
}

/** Parses `/razorpay/done?status=...` (manual parse: RN's URL lacks searchParams). */
export function parseRazorpayDoneUrl(url: string): RazorpayResult {
  const query = url.includes('?') ? (url.slice(url.indexOf('?') + 1).split('#')[0] ?? '') : '';
  const params: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const value = eq === -1 ? '' : pair.slice(eq + 1);
    params[decodeURIComponent(key)] = decodeURIComponent(value.replace(/\+/g, ' '));
  }
  const amount = Number(params.amount);
  return {
    status: params.status === 'success' ? 'success' : 'failed',
    orderId: params.orderId || undefined,
    paymentId: params.paymentId || undefined,
    courseId: params.courseId || undefined,
    amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
    code: params.code || undefined,
    reason: params.reason || undefined,
  };
}

/** HTML that opens Razorpay Checkout (redirect mode) inside the WebView. */
export function buildRazorpayCheckoutHtml(order: RazorpayOrder, contact?: string): string {
  const options = {
    key: order.keyId,
    order_id: order.orderId,
    amount: order.amount,
    currency: order.currency,
    name: 'Thinkz AI',
    description: order.course.title,
    prefill: { name: order.prefill.name, email: order.prefill.email, ...(contact ? { contact } : {}) },
    theme: { color: '#6d28d9' },
    redirect: true,
    callback_url: RAZORPAY_CALLBACK_URL,
  };
  // Escape "<" so a value can never close the <script> tag.
  const json = JSON.stringify(options).replace(/</g, '\\u003c');
  return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
</head><body style="margin:0;font-family:sans-serif;text-align:center;padding-top:40vh;color:#6b7280">
Opening Razorpay…
<script>
function post(m) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
try {
  var options = ${json};
  options.modal = { ondismiss: function () { post({ type: 'dismissed' }); } };
  var rzp = new Razorpay(options);
  rzp.on('payment.failed', function (r) { post({ type: 'failed', reason: (r && r.error && r.error.description) || 'Payment failed' }); });
  rzp.open();
  post({ type: 'opened' });
} catch (e) {
  post({ type: 'error', message: 'Razorpay could not start: ' + e });
}
</script></body></html>`;
}
