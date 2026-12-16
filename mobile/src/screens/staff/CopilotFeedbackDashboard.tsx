import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiData } from '@/api/http';
import { AppButton } from '@/components/common/AppButton';
import { Card, Message } from '@/lms/ui';
import { CopilotFeedbackSummary, type FeedbackSummary } from './CopilotFeedbackSummary';

export function CopilotFeedbackDashboard() {
  const [summary, setSummary] = useState<FeedbackSummary | null>(null);
  const [error, setError] = useState('');
  const requestRef = useRef(0);
  const loadingRef = useRef(false);
  const load = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    const request = ++requestRef.current;
    setError('');
    try {
      const result = await apiData<FeedbackSummary>('/admin/copilot-analytics/feedback-summary');
      if (requestRef.current === request) setSummary(result);
    }
    catch (cause) {
      if (requestRef.current === request) {
        setSummary(null);
        if (!(cause instanceof ApiError && cause.status === 404)) setError('Could not load Copilot feedback.');
      }
    }
    finally { if (requestRef.current === request) loadingRef.current = false; }
  }, []);
  useEffect(() => {
    void load();
    return () => { requestRef.current += 1; loadingRef.current = false; };
  }, [load]);
  if (summary) return <CopilotFeedbackSummary summary={summary} />;
  if (error) return <Card><Message text={error} error /><AppButton title="Retry feedback" onPress={load} /></Card>;
  return null;
}
