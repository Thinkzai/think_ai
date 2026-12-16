import { StyleSheet, Text, View } from 'react-native';

import { EventGroup, GroupPrefs, Channel } from '../types';
import { ChannelToggles } from './ChannelToggles';
import { useTheme } from '@/theme/ThemeProvider';

const TITLES: Record<EventGroup, string> = {
  replies: 'Replies',
  mentions: 'Mentions',
  sessions: 'Sessions',
  payments: 'Payments',
};

export function PreferenceGroup({
  group,
  value,
  onChannelChange,
}: {
  group: EventGroup;
  value: GroupPrefs;
  onChannelChange: (c: Channel, v: boolean) => void;
}) {
  const { palette } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={`pref-group-${group}`}>
      <Text style={[styles.title, { color: palette.textPrimary }]}>{TITLES[group]}</Text>
      <ChannelToggles value={value} onChange={onChannelChange} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 12,
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
  },
});
