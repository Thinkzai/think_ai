import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { API_BASE_URL } from '@/api/http';
import { getSession, restoreSession } from '@/api/session';

export type UsagePeriod = { days: number } | { from: string; to: string };
export async function exportCopilotUsage(period: UsagePeriod) {
  await restoreSession();
  const token = getSession().token;
  if (!token) throw new Error('Sign in to export Copilot usage.');
  const query = 'days' in period ? `days=${encodeURIComponent(period.days)}` : `from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}`;
  const url = `${API_BASE_URL}/admin/copilot-analytics/usage-export.csv?${query}`;
  const headers = { Authorization: `Bearer ${token}` };
  if (Platform.OS === 'web') {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('Export failed. Try a shorter period or check admin access.');
    const target = URL.createObjectURL(await response.blob());
    const link = document.createElement('a'); link.href = target; link.download = 'copilot-usage.csv';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(target), 60000);
    return;
  }
  if (!FileSystem.cacheDirectory) throw new Error('Device file storage is unavailable.');
  const target = `${FileSystem.cacheDirectory}copilot-usage-${Date.now()}.csv`;
  try {
    const result = await FileSystem.downloadAsync(url, target, { headers });
    if (result.status !== 200) throw new Error('Export failed. Try a shorter period or check admin access.');
    if (!(await Sharing.isAvailableAsync())) throw new Error('File sharing is unavailable on this device.');
    await Sharing.shareAsync(target, { mimeType: 'text/csv', dialogTitle: 'Save Copilot usage report' });
  } finally { await FileSystem.deleteAsync(target, { idempotent: true }); }
}
