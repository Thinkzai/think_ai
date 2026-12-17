import { useRef, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError } from '@/api/http';
import { AttendanceReportRow, getAttendanceReport } from '@/api/staffApi';
import { radii, spacing, typography } from '@/theme/tokens';
import type { Palette } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { useThemedStyles } from '@/theme/useThemedStyles';

const csvEscape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
export function AttendanceReportScreen() {
  const { palette } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [status, setStatus] = useState(''); const [rows, setRows] = useState<AttendanceReportRow[]>([]); const [notice, setNotice] = useState('Choose optional filters, then load the report.');
  const requestId = useRef(0);
  const load = async (selectedStatus = status) => {
    const id = ++requestId.current;
    setRows([]);
    setNotice('Loading attendance report…');
    try {
      const next = await getAttendanceReport(from, to, selectedStatus);
      if (id !== requestId.current) return;
      setRows(next);
      setNotice(`${next.length} attendance records loaded.`);
    } catch (caught) {
      if (id !== requestId.current) return;
      setNotice(caught instanceof ApiError ? caught.message : 'Could not load attendance report.');
    }
  };
  const changeDate = (setDate: (value: string) => void, value: string) => {
    requestId.current += 1;
    setDate(value);
    setRows([]);
    setNotice('Date filters changed. Load the report to see matching records.');
  };
  const shareCsv = async () => { const headers = ['Student', 'Email', 'Course', 'Date', 'Session', 'Status', 'Notes']; const csv = [headers.join(','), ...rows.map((row) => [row.studentName, row.studentEmail, row.courseTitle, row.sessionDate, row.sessionTitle, row.status, row.notes].map(csvEscape).join(','))].join('\n'); try { await Share.share({ title: 'Attendance report.csv', message: csv }); } catch { setNotice('Could not open CSV sharing.'); } };
  return <SafeAreaView edges={['top','left','right']} style={styles.safe}><ScrollView contentContainerStyle={styles.content}><Text style={styles.title}>Attendance report</Text><Text style={styles.note}>{notice}</Text><TextInput value={from} onChangeText={(value) => changeDate(setFrom, value)} placeholder="From YYYY-MM-DD" placeholderTextColor={palette.textMuted} style={styles.input}/><TextInput value={to} onChangeText={(value) => changeDate(setTo, value)} placeholder="To YYYY-MM-DD" placeholderTextColor={palette.textMuted} style={styles.input}/><View style={styles.filters}>{['','PRESENT','TARDY','ABSENT','EXCUSED'].map((item) => <Pressable key={item || 'all'} onPress={() => { setStatus(item); void load(item); }} style={[styles.filter, status === item && styles.selected]}><Text style={styles.filterText}>{item || 'All'}</Text></Pressable>)}</View><View style={styles.actions}><Pressable onPress={() => void load()} style={styles.button}><Text style={styles.buttonText}>Load report</Text></Pressable><Pressable onPress={() => void shareCsv()} disabled={!rows.length} style={[styles.export, !rows.length && styles.disabled]}><Text style={styles.exportText}>Share CSV</Text></Pressable></View>{rows.map((row, index) => <View key={`${row.studentEmail}-${row.sessionDate}-${index}`} style={styles.card}><Text style={styles.name}>{row.studentName}</Text><Text style={styles.detail}>{row.courseTitle} · {row.sessionTitle}</Text><Text style={styles.detail}>{row.sessionDate} · {row.status}</Text>{row.notes ? <Text style={styles.detail}>{row.notes}</Text> : null}</View>)}</ScrollView></SafeAreaView>;
}
const createStyles=(palette: Palette)=>StyleSheet.create({safe:{flex:1,backgroundColor:palette.background},content:{padding:spacing.md,gap:spacing.sm},title:{...typography.title,color:palette.textPrimary},note:{...typography.body,color:palette.textSecondary},input:{minHeight:44,borderColor:palette.border,borderWidth:1,borderRadius:radii.md,paddingHorizontal:spacing.sm,color:palette.textPrimary,...typography.body},filters:{flexDirection:'row',flexWrap:'wrap',gap:spacing.xs},filter:{borderWidth:1,borderColor:palette.border,borderRadius:radii.pill,paddingHorizontal:spacing.sm,paddingVertical:spacing.xs},selected:{borderColor:palette.brand,backgroundColor:palette.surfaceMuted},filterText:{...typography.caption,color:palette.textPrimary},actions:{flexDirection:'row',gap:spacing.sm},button:{flex:1,backgroundColor:palette.brand,padding:spacing.sm,borderRadius:radii.pill,minHeight:48,justifyContent:'center',alignItems:'center'},buttonText:{...typography.label,color:palette.textOnBrand},export:{flex:1,backgroundColor:palette.brand,padding:spacing.sm,borderRadius:radii.pill,minHeight:48,justifyContent:'center',alignItems:'center'},exportText:{...typography.label,color:palette.textOnBrand},disabled:{opacity:.45},card:{backgroundColor:palette.surface,borderColor:palette.border,borderWidth:1,borderRadius:radii.lg,padding:spacing.md,gap:spacing.xs},name:{...typography.subtitle,color:palette.textPrimary},detail:{...typography.body,color:palette.textSecondary}});
