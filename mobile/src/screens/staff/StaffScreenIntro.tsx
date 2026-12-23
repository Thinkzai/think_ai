import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { radii, spacing, typography, type Palette } from '@/theme/tokens';

export function StaffScreenIntro({ title, description, icon }: { title: string; description: string; icon: 'videocam-outline' | 'calendar-outline' | 'stats-chart-outline' | 'checkmark-done-outline' | 'settings-outline' | 'shield-checkmark-outline' }) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  return <View style={styles.row}>
    <View style={styles.icon}><Ionicons name={icon} size={24} color={palette.brand} /></View>
    <View style={styles.body}><Text accessibilityRole="header" style={styles.title}>{title}</Text><Text style={styles.description}>{description}</Text></View>
  </View>;
}
const createStyles = (palette: Palette) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: spacing.xs },
  icon: { width: 48, height: 48, borderRadius: radii.md, backgroundColor: palette.surfaceMuted, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, gap: spacing.xxs },
  title: { ...typography.title, color: palette.textPrimary },
  description: { ...typography.body, color: palette.textSecondary },
});
