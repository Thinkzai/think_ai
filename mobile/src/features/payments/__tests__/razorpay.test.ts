jest.mock('@/api/http', () => ({
  API_BASE_URL: 'http://10.0.2.2:5000/api',
  apiData: jest.fn(),
}));

import {
  buildRazorpayCheckoutHtml,
  isRazorpayDoneUrl,
  parseRazorpayDoneUrl,
  RAZORPAY_CALLBACK_URL,
  type RazorpayOrder,
} from '../razorpay';

const order: RazorpayOrder = {
  orderId: 'order_T1',
  amount: 49900,
  currency: 'INR',
  keyId: 'rzp_test_PUBLIC',
  mode: 'test',
  course: { id: 2, title: 'Razorpay Test Course </script>', price: 499 },
  prefill: { name: 'Demo Learner', email: 'learner@example.com' },
};

describe('Razorpay mobile checkout helpers', () => {
  it('recognises the backend done page', () => {
    expect(isRazorpayDoneUrl('http://10.0.2.2:5000/api/v1/payments/razorpay/done?status=success')).toBe(true);
    expect(isRazorpayDoneUrl('https://api.razorpay.com/v1/payments/x')).toBe(false);
  });

  it('parses a successful result', () => {
    const r = parseRazorpayDoneUrl(
      'http://10.0.2.2:5000/api/v1/payments/razorpay/done?status=success&orderId=order_T1&paymentId=pay_T1&courseId=2&amount=49900&alreadyEnrolled=false'
    );
    expect(r).toMatchObject({ status: 'success', orderId: 'order_T1', paymentId: 'pay_T1', courseId: '2', amount: 49900 });
  });

  it('parses a failed result with an encoded reason', () => {
    const r = parseRazorpayDoneUrl(
      'http://x/api/v1/payments/razorpay/done?status=failed&code=BAD_REQUEST_ERROR&reason=Payment+declined+by+the%3D+bank'
    );
    expect(r).toMatchObject({ status: 'failed', code: 'BAD_REQUEST_ERROR', reason: 'Payment declined by the= bank' });
  });

  it('treats anything but status=success as failed', () => {
    expect(parseRazorpayDoneUrl('http://x/done').status).toBe('failed');
  });

  it('builds redirect-mode checkout HTML with the public key only and an escaped title', () => {
    const html = buildRazorpayCheckoutHtml(order);
    expect(html).toContain('checkout.razorpay.com/v1/checkout.js');
    expect(html).toContain('"redirect":true');
    expect(html).toContain(`"callback_url":"${RAZORPAY_CALLBACK_URL}"`);
    expect(html).toContain('"key":"rzp_test_PUBLIC"');
    expect(html).toContain('"order_id":"order_T1"');
    expect(html).not.toContain('Course </script>');
  });
});
