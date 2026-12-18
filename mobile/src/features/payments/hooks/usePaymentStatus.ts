import { useEffect, useRef, useState } from 'react';

import { buildRequestUrl } from '@/api/http';

import { PaymentStatusResponse } from '../types';

/**
 * Polls `GET /api/payments/:id/status` until the payment is confirmed or failed.
 *
 * Uses the configured API base URL (a relative `/api/...` URL only resolves in
 * a browser, so on Android/iOS every poll failed and a successful payment timed
 * out into the failure screen). The endpoint answers `{ success, data: {...} }`;
 * a bare `{ status, payment }` body is accepted too.
 */
export function usePaymentStatus(
  paymentId: string | null,
  opts = { intervalMs: 2000, maxAttempts: 30 }
) {
  const [data, setData] = useState<PaymentStatusResponse | null>(null);
  const [status, setStatus] = useState<'idle' | 'polling' | 'success' | 'timeout' | 'error'>('idle');
  const [attempts, setAttempts] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptsRef = useRef(0);
  const optsRef = useRef(opts);

  useEffect(() => {
    attemptsRef.current = attempts;
  }, [attempts]);

  useEffect(() => {
    optsRef.current = opts;
  }, [opts]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (!paymentId) return;
    let cancelled = false;
    const poll = async () => {
      if (attemptsRef.current >= optsRef.current.maxAttempts) {
        if (!cancelled) setStatus('timeout');
        return;
      }
      try {
        const res = await fetch(buildRequestUrl(`/payments/${encodeURIComponent(paymentId)}/status`));
        const json = (await res.json()) as { data?: PaymentStatusResponse } & Partial<PaymentStatusResponse>;
        if (cancelled) return;
        const body = (json.data ?? json) as PaymentStatusResponse;
        if (res.ok && body?.status) setData(body);
        const s = res.ok ? body?.status : undefined;
        if (s === 'confirmed' || s === 'succeeded' || s === 'completed') {
          setStatus('success');
          return;
        }
        if (s === 'failed' || s === 'cancelled') {
          setStatus('error');
          return;
        }
        setAttempts((a) => a + 1);
        timer.current = setTimeout(poll, optsRef.current.intervalMs);
      } catch {
        if (cancelled) return;
        setAttempts((a) => a + 1);
        timer.current = setTimeout(poll, optsRef.current.intervalMs);
      }
    };
    setStatus('polling');
    poll();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [paymentId]);

  return { ...data, status, attempts };
}
