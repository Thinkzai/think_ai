import { Modal, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { useTheme } from '@/theme/ThemeProvider';

export function UnsavedWarningModal({
  visible,
  onDiscard,
  onCancel,
}: {
  visible: boolean;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const { palette } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel} testID="unsaved-warning-modal">
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: palette.surface }]}>
          <Text style={[styles.title, { color: palette.textPrimary }]}>Unsaved changes</Text>
          <Text style={{ color: palette.textSecondary }}>You have unsaved changes. Discard them?</Text>
          <View style={styles.actions}>
            <AppButton title="Cancel" variant="secondary" onPress={onCancel} testID="unsaved-cancel" />
            <AppButton title="Discard" variant="danger" onPress={onDiscard} testID="unsaved-discard" />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  card: {
    padding: 20,
    borderRadius: 12,
    width: '80%',
    gap: 12,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
});
