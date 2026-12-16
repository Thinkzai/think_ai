import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator } from 'react-native';
import { apiRequest } from '@/api/http';
import { AppButton } from '@/components/common/AppButton';
import { Card, Message, Screen } from '@/lms/ui';
import { CopilotConfigForm, type CopilotConfig } from './CopilotConfigForm';

type ConfigResponse = { settings: CopilotConfig | null; active: boolean };
const path = '/admin/copilot-config';

// Navigation is restricted to admins and shown when the endpoint is available.
export function CopilotConfigScreen() {
  const [data, setData] = useState<ConfigResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest<never>(path);
      setData({ settings: result.settings as CopilotConfig | null, active: result.active === true });
    } catch { setData(null); setError('Could not load Copilot settings.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const save = async (settings: CopilotConfig) => {
    const result = await apiRequest<never>(path, { method: 'PATCH', body: settings });
    setData({ settings: result.settings as CopilotConfig, active: result.active === true });
  };
  return <Screen title="Copilot configuration">
    {loading ? <ActivityIndicator accessibilityLabel="Loading settings" /> : null}
    {error ? <Card><Message text={error} error /><AppButton title="Retry" onPress={load} /></Card> : null}
    {data && !loading ? <>
      <Message text={data.active ? 'Settings are active on this server. Other servers may take up to 30 seconds to update.' : 'Saved settings are not active yet.'} />
      {!data.settings ? <Message text="No configuration has been saved yet. Enter the initial settings below." /> : null}
      <CopilotConfigForm initial={data.settings} onSave={save} />
    </> : null}
  </Screen>;
}
