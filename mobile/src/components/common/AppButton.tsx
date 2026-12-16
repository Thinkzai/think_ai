import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import type { Palette } from '@/theme/tokens';
import { radii, spacing, typography } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';
import { AppIcon, actionIcon, type AppIconName } from './AppIcon';

export type AppButtonVariant = 'primary' | 'secondary' | 'danger';

export interface AppButtonProps {
  title: string;
  onPress: () => void;
  variant?: AppButtonVariant;
  /** Shows a spinner and blocks presses (submit / paying states). */
  loading?: boolean;
  disabled?: boolean;
  loadingLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  icon?: AppIconName;
}

/** Shared action button so every screen's primary/secondary actions match. */
export function AppButton({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  loadingLabel,
  style,
  testID,
  icon,
}: AppButtonProps) {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const isBlocked = loading || disabled;
  const label = loading && loadingLabel ? loadingLabel : title;
  const iconName = icon ?? actionIcon(title);

  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: isBlocked, busy: loading }}
      disabled={isBlocked}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        variant === 'secondary' && styles.secondary,
        variant === 'danger' && styles.danger,
        isBlocked && styles.blocked,
        pressed && !isBlocked && styles.pressed,
        style,
      ]}
      testID={testID}>
      {loading ? (
        <ActivityIndicator
          color={
            variant === 'secondary'
              ? palette.textPrimary
              : variant === 'primary'
                ? palette.textOnBrand
                : palette.textInverse
          }
          size="small"
          style={styles.spinner}
        />
      ) : iconName ? (
        <AppIcon name={iconName} size={16} color={variant === 'primary' ? palette.textOnBrand : variant === 'danger' ? palette.textInverse : palette.textPrimary} />
      ) : null}
      <Text
        style={[
          styles.label,
          variant === 'primary' && styles.primaryLabel,
          variant === 'secondary' && styles.secondaryLabel,
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

const createStyles = (palette: Palette) =>
  StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: palette.brand,
  },
  secondary: {
    backgroundColor: palette.surfaceMuted,
    borderWidth: 1,
    borderColor: palette.borderStrong,
  },
  danger: {
    backgroundColor: palette.danger,
  },
  blocked: {
    opacity: 0.55,
  },
  pressed: {
    opacity: 0.85,
  },
  spinner: {
    marginRight: spacing.xxs,
  },
  label: {
    ...typography.label,
    color: palette.textInverse,
    fontWeight: '700',
  },
  // Always white on the purple brand fill (dark 5.7:1, light 7.1:1). The old
  // `textPrimary` override gave dark-on-purple (2.5:1) in the light theme.
  primaryLabel: {
    color: palette.textOnBrand,
  },
  secondaryLabel: {
    color: palette.textPrimary,
  },
});

export default AppButton;
