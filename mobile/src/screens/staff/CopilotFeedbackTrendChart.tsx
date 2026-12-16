import { Text, View } from 'react-native';
import { useLmsStyles } from '@/lms/ui';
import { useTheme } from '@/theme/ThemeProvider';

type Point = { day: string; up: number; down: number; positivePercent: number };
export function CopilotFeedbackTrendChart({ points }: { points: Point[] }) {
  const styles = useLmsStyles(); const { palette } = useTheme();
  if (!points.length) return <Text style={styles.muted}>No feedback for this period.</Text>;
  return <View accessibilityLabel="Daily feedback trend">
    {points.map(point => <View key={point.day} style={{ marginBottom: 10 }}>
      <Text style={styles.text}>{point.day}: {point.positivePercent}% positive · {point.up} helpful · {point.down} not helpful</Text>
      <View accessible={false} style={{ height: 8, borderRadius: 4, backgroundColor: palette.danger, overflow: 'hidden', marginTop: 4 }}>
        <View style={{ height: 8, backgroundColor: palette.success, width: `${Math.max(0, Math.min(100, point.positivePercent))}%` }} />
      </View>
    </View>)}
  </View>;
}
