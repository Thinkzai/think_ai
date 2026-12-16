import { AppButton } from '@/components/common/AppButton';

export function SaveButton({ saving, onPress }: { saving: boolean; onPress: () => void }) {
  return (
    <AppButton title="Save Preferences" onPress={onPress} loading={saving} testID="save-preferences" />
  );
}
