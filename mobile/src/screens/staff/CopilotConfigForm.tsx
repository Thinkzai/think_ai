import { useRef, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { ApiError } from '@/api/http';
import { AppButton } from '@/components/common/AppButton';
import { Card, Field, Message, useLmsStyles } from '@/lms/ui';

export type CopilotConfig = {
  rateLimits: { free: number; premium: number };
  dailyTokenBudget: number;
  enabledContentTypes: Array<'chat' | 'hint' | 'generate' | 'summarize'>;
  model: string;
  cacheTtlSeconds: number;
};

const features = ['chat', 'hint', 'generate', 'summarize'] as const;
type Props = { initial: CopilotConfig | null; onSave: (value: CopilotConfig) => Promise<void> };

// The parent is responsible for loading current data, authorization, and
// displaying whether saved settings are active on the backend.
export function CopilotConfigForm({ initial, onSave }: Props) {
  const styles = useLmsStyles();
  const [free, setFree] = useState(initial ? String(initial.rateLimits.free) : '');
  const [premium, setPremium] = useState(initial ? String(initial.rateLimits.premium) : '');
  const [budget, setBudget] = useState(initial ? String(initial.dailyTokenBudget) : '');
  const [ttl, setTtl] = useState(initial ? String(initial.cacheTtlSeconds) : '');
  const [model, setModel] = useState(initial?.model ?? '');
  const [enabled, setEnabled] = useState<CopilotConfig['enabledContentTypes']>(initial?.enabledContentTypes ?? []);
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState(false);

  async function save() {
    if (savingRef.current) return;
    const number = (value: string, max: number) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max;
    if (!number(free, 10000) || !number(premium, 10000) || !number(budget, 1000000000) || !number(ttl, 604800) || !model.trim() || model.length > 200) {
      setError(true); setMessage('Enter valid positive limits, a cache duration up to 604800 seconds, and a model name.'); return;
    }
    savingRef.current = true; setBusy(true); setMessage('');
    try {
      await onSave({ rateLimits: { free: Number(free), premium: Number(premium) }, dailyTokenBudget: Number(budget), enabledContentTypes: enabled, model: model.trim(), cacheTtlSeconds: Number(ttl) });
      setError(false); setMessage('Settings saved. Activation status is shown by the server.');
    } catch (cause) {
      const fields = cause instanceof ApiError && cause.payload?.code === 'INVALID_CONFIG' ? cause.payload.fields : null;
      const missingBounds = fields && typeof fields === 'object' && 'model' in fields && fields.model === 'Verified token bounds are required for every enabled feature.';
      setError(true);
      setMessage(missingBounds ? 'Verified token limits are needed for this model and every enabled feature. Ask your backend administrator to configure them.' : 'Could not save settings. Please try again.');
    } finally { savingRef.current = false; setBusy(false); }
  }

  return <Card>
    <Text style={styles.heading}>Copilot configuration</Text>
    <Field label="Free requests per minute" value={free} onChangeText={setFree} keyboardType="number-pad" editable={!busy} />
    <Field label="Premium requests per minute" value={premium} onChangeText={setPremium} keyboardType="number-pad" editable={!busy} />
    <Field label="Daily token budget" value={budget} onChangeText={setBudget} keyboardType="number-pad" editable={!busy} />
    <Field label="Cache duration in seconds" value={ttl} onChangeText={setTtl} keyboardType="number-pad" editable={!busy} />
    <Field label="Model" value={model} onChangeText={setModel} editable={!busy} autoCapitalize="none" />
    {features.map(feature => <View key={feature} style={styles.row}>
      <Text style={styles.text}>{feature}</Text>
      <Switch accessibilityLabel={`Enable ${feature}`} value={enabled.includes(feature)} disabled={busy} onValueChange={on => setEnabled(old => on ? [...old, feature] : old.filter(item => item !== feature))} />
    </View>)}
    {message ? <Message text={message} error={error} /> : null}
    <AppButton title="Save settings" onPress={save} loading={busy} />
  </Card>;
}
