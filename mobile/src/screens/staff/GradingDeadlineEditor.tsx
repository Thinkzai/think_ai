import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { setGradingDeadline } from '@/api/staffApi';
import { useTheme } from '@/theme/ThemeProvider';

export function GradingDeadlineEditor({ id, learnerName, deadline, onSaved }: { id: number; learnerName: string; deadline?: string | null; onSaved: (id: number, deadline: string | null) => void }) {
  const { palette } = useTheme();
  const format = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 16) : '';
  const [value, setValue] = useState(() => format(deadline));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [message, setMessage] = useState('');
  useEffect(() => { setValue(format(deadline)); }, [deadline]);

  const save = async (clear = false) => {
    if (savingRef.current) return;
    let iso: string | null = null;
    if (!clear) {
      const text = value.trim();
      const date = new Date(`${text}:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== text) {
        setMessage('Enter a valid UTC date and time, for example 2027-01-15T14:30.'); return;
      }
      iso = date.toISOString();
    }
    savingRef.current = true; setSaving(true); setMessage('');
    try {
      const result = await setGradingDeadline(id, iso);
      onSaved(id, result.gradingDeadline);
      setValue(format(result.gradingDeadline));
      setMessage(clear ? 'Deadline removed.' : 'Deadline saved.');
    } catch { setMessage('Could not save the grading deadline. Please try again.'); }
    finally { savingRef.current = false; setSaving(false); }
  };

  return <View style={{ gap: 8 }}>
    <Text style={{ color: palette.textSecondary }}>Grading deadline (UTC) {deadline ? '' : '· Not set'}</Text>
    <TextInput accessibilityLabel={`Grading deadline UTC for ${learnerName}`} value={value} onChangeText={setValue} editable={!saving} autoCapitalize="none" placeholder="YYYY-MM-DDTHH:mm" placeholderTextColor={palette.textMuted} style={{ color: palette.textPrimary, borderColor: palette.border, borderWidth: 1, borderRadius: 8, padding: 10, minHeight: 44 }} />
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Save grading deadline for ${learnerName}`} disabled={saving} onPress={() => void save()} style={{ backgroundColor: palette.brand, borderRadius: 8, padding: 12 }}><Text style={{ color: palette.textOnBrand }}>{saving ? 'Saving…' : 'Set deadline'}</Text></Pressable>
      {deadline ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove grading deadline for ${learnerName}`} disabled={saving} onPress={() => void save(true)} style={{ borderColor: palette.border, borderWidth: 1, borderRadius: 8, padding: 12 }}><Text style={{ color: palette.textPrimary }}>Clear deadline</Text></Pressable> : null}
    </View>
    {message ? <Text accessibilityLiveRegion="polite" style={{ color: palette.textSecondary }}>{message}</Text> : null}
  </View>;
}
