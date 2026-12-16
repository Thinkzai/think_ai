import { useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';

import { useNotificationPreferences } from '../hooks/useNotificationPreferences';
import { PreferenceGroup } from '../components/PreferenceGroup';
import { SaveButton } from '../components/SaveButton';
import { UnsavedWarningModal } from '../components/UnsavedWarningModal';
import { EventGroup } from '../types';
import { registerPushNotificationsWithStatus } from '../pushRegistration';
import { AppButton } from '@/components/common/AppButton';
import { useTheme } from '@/theme/ThemeProvider';

export function NotificationPreferencesScreen() {
  const { palette } = useTheme();
  const nav = useNavigation<any>();
  const {
    prefs,
    loading,
    saving,
    hasUnsavedChanges,
    setGroupChannel,
    save,
  } = useNotificationPreferences();
  const [showWarning, setShowWarning] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [pushStatus, setPushStatus] = useState('');
  const pendingNav = useRef<any>(null);

  useFocusEffect(() => {
    const unsubscribe = nav.addListener('beforeRemove', (e: any) => {
      if (!hasUnsavedChanges) return;
      e.preventDefault();
      pendingNav.current = e.data.action;
      setShowWarning(true);
    });
    return unsubscribe;
  });

  const onSave = async () => {
    const ok = await save();
    if (ok) Alert.alert('Saved', 'Notification preferences saved.');
  };

  const enableDeviceNotifications = async () => {
    setRegistering(true);
    try {
      const result = await registerPushNotificationsWithStatus();
      setPushStatus(result.status === 'registered'
        ? 'This device is registered. A test notification is still needed to confirm delivery.'
        : result.status === 'unsupported'
          ? 'Remote notifications need a development or standalone build on a physical device.'
          : result.status === 'permission-denied'
            ? 'Notifications are off. Allow them in your device settings and try again.'
            : 'Could not register this device. Check your connection and push setup, then try again.');
    } finally {
      setRegistering(false);
    }
  };

  const discard = () => {
    setShowWarning(false);
    const action = pendingNav.current;
    pendingNav.current = null;
    if (action) nav.dispatch(action);
  };
  const cancel = () => {
    setShowWarning(false);
    pendingNav.current = null;
  };

  const groups: EventGroup[] = ['replies', 'mentions', 'sessions', 'payments'];
  return (
    <ScrollView
      style={{ backgroundColor: palette.background }}
      contentContainerStyle={styles.container}
      testID="notification-preferences-screen">
      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator testID="prefs-loading" />
          <Text style={{ color: palette.textSecondary }}>Loading preferences...</Text>
        </View>
      ) : null}
      <View style={[styles.deviceCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.deviceTitle, { color: palette.textPrimary }]}>Notifications on this device</Text>
        <Text style={{ color: palette.textSecondary }}>Register this device to receive push notifications.</Text>
        <AppButton title="Enable device notifications" onPress={() => void enableDeviceNotifications()} loading={registering} />
        {pushStatus ? <Text accessibilityLiveRegion="polite" style={{ color: palette.textSecondary }}>{pushStatus}</Text> : null}
      </View>
      {groups.map((g) => (
        <PreferenceGroup
          key={g}
          group={g}
          value={prefs[g]}
          onChannelChange={(c, v) => setGroupChannel(g, c, v)}
        />
      ))}
      <SaveButton saving={saving} onPress={onSave} />
      <UnsavedWarningModal
        visible={showWarning}
        onDiscard={discard}
        onCancel={cancel}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    gap: 12,
  },
  loading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  deviceCard: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  deviceTitle: { fontSize: 18, fontWeight: '600' },
});
