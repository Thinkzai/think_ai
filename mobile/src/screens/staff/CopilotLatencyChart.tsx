import { Text, View } from 'react-native';
import { useLmsStyles } from '@/lms/ui';
import { useTheme } from '@/theme/ThemeProvider';

type Point = { day: string; feature: string; measuredCount: number; averageLatencyMs: number };
export function CopilotLatencyChart({ points }: { points: Point[] }) {
  const styles = useLmsStyles(); const { palette } = useTheme();
  if (!points.length) return <Text style={styles.muted}>No latency measurements for this period.</Text>;
  const maximum = Math.max(1, ...points.map(point => point.averageLatencyMs));
  return <View accessibilityLabel="Daily average latency in milliseconds">
    {points.map(point => <View key={`${point.day}-${point.feature}`} style={{ marginBottom: 10 }}>
      <Text style={styles.text}>{point.day} · {point.feature}: {point.averageLatencyMs} ms average ({point.measuredCount} measured)</Text>
      <View accessible={false} style={{ height: 8, borderRadius: 4, backgroundColor: palette.surfaceMuted, overflow: 'hidden', marginTop: 4 }}>
        <View style={{ height: 8, backgroundColor: palette.brand, width: `${(point.averageLatencyMs / maximum) * 100}%` }} />
      </View>
    </View>)}
  </View>;
}
