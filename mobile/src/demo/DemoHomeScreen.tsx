import { Pressable, ScrollView, Text, View } from 'react-native';

import { AppearanceToggle } from '@/components/learner';
import type { RootStackParamList, ScreenProps } from '@/navigation/types';
import { useTheme } from '@/theme/ThemeProvider';

import { DEMO_ACCOUNT } from './demoMode';

type Link = { label: string; route: keyof RootStackParamList; params?: object };

// Every screen in RootNavigator, grouped. Routes that need an id get a demo id.
const SECTIONS: { title: string; links: Link[] }[] = [
  {
    title: 'Courses',
    links: [
      { label: 'Learner dashboard', route: 'LearnerDashboard' },
      { label: 'My courses', route: 'MyCourses' },
      { label: 'My learning', route: 'MyLearning' },
      { label: 'Learning workspace (LMS)', route: 'LmsHome' },
      { label: 'Course player', route: 'CoursePlayer', params: { courseId: 1 } },
      { label: 'Lesson video', route: 'VideoPlayer', params: { courseId: '1' } },
      { label: 'Wishlist', route: 'Wishlist' },
      { label: 'Downloads', route: 'Downloads' },
      { label: 'Search', route: 'GlobalSearch' },
    ],
  },
  {
    title: 'Assessments',
    links: [
      { label: 'Assessment', route: 'Assessment', params: { assessmentId: 'demo-1' } },
      { label: 'Results', route: 'Results', params: { assessmentId: 'demo-1', score: 100, passed: true } },
      { label: 'Certificate', route: 'Certificate', params: { courseId: '1' } },
      { label: 'Assessment (LMS)', route: 'AssessmentTaking', params: { assessmentId: 1, enrollmentId: 1 } },
      { label: 'Code playground', route: 'CodePlayground' },
      { label: 'Playground history', route: 'PlaygroundHistory' },
    ],
  },
  {
    title: 'Live & staff',
    links: [
      { label: 'Live Studio', route: 'LiveStudio' },
      { label: 'Teaching tools', route: 'StaffTools' },
      { label: 'Instructor controls', route: 'InstructorControls' },
      { label: 'Attendance register', route: 'AttendanceRegister' },
      { label: 'Attendance report', route: 'AttendanceReport' },
      { label: 'Grading queue', route: 'GradingQueue' },
    ],
  },
  {
    title: 'Admin',
    links: [
      { label: 'Admin workspace', route: 'AdminHome' },
      { label: 'Analytics', route: 'Analytics' },
      { label: 'Role permissions (RBAC)', route: 'RbacMatrix' },
      { label: 'Moderation', route: 'Moderation' },
    ],
  },
  {
    title: 'Community',
    links: [
      { label: 'Forum', route: 'ForumHome' },
      { label: 'Forum categories', route: 'ForumCategories' },
      { label: 'New thread', route: 'CreatePost' },
      { label: 'Bookmarks', route: 'Bookmarks' },
      { label: 'Notifications', route: 'ForumNotifications' },
    ],
  },
  {
    title: 'Payments & account',
    links: [
      { label: 'Checkout', route: 'Checkout' },
      { label: 'Payment success', route: 'PaymentSuccess' },
      { label: 'Payment failed', route: 'PaymentFailed', params: { reason: 'declined' } },
      { label: 'Profile', route: 'Profile' },
      { label: 'Learner profile (LMS)', route: 'LearnerProfile' },
      { label: 'Settings', route: 'LmsSettings' },
      { label: 'Notification preferences', route: 'NotificationPreferences' },
      { label: 'My account', route: 'Account' },
    ],
  },
];

export function DemoHomeScreen({ navigation }: ScreenProps<'DemoHome'>) {
  const { palette } = useTheme();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: palette.background }}
      contentContainerStyle={{ padding: 16, gap: 20 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: 22, fontWeight: '700', color: palette.textPrimary }}>
          Demo: all screens
        </Text>
        <Text style={{ color: palette.textSecondary }}>
          Signed in as {DEMO_ACCOUNT.name} ({DEMO_ACCOUNT.role}). Role checks are
          off in demo mode.
        </Text>
      </View>
      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: palette.textPrimary }}>
          Appearance
        </Text>
        <AppearanceToggle testID="demo-appearance-toggle" />
      </View>
      {SECTIONS.map((section) => (
        <View key={section.title} style={{ gap: 8 }}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: palette.textPrimary }}>
            {section.title}
          </Text>
          {section.links.map((link) => (
            <Pressable
              key={link.label}
              accessibilityRole="button"
              onPress={() => (navigation.navigate as unknown as (r: string, p?: object) => void)(link.route, link.params)}
              style={{
                padding: 14,
                minHeight: 44,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.surface,
              }}>
              <Text style={{ color: palette.textPrimary, fontWeight: '600' }}>{link.label}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}
