// Running node:test files directly keeps each suite isolated without the Node 20
// test runner's serialized child-process output protocol.
const { spawnSync } = require('node:child_process');

const files = [
  'backendStartup.test.js', 'bootPreload.test.js', 'auditLogService.test.js',
  'emailIntegration.test.js', 'notificationPreferenceService.test.js',
  'roleHierarchy.test.js', 'roleMatrix.test.js', 'paymentEdgeCases.test.js',
  'voiceRoutes.test.js', 'assessmentCreate.test.js', 'razorpayCheckout.test.js',
  'dashboard.test.js', 'authJ7.test.js', 'requireRole.test.js',
  'sessionsJ8.test.js', 'coursesJ9.test.js', 'enrollmentsJ10.test.js',
  'assessmentsJ11.test.js', 'paymentsJ12.test.js', 'notificationsJ13.test.js',
  'forumJ14.test.js', 'usersJ17.test.js', 'analyticsJ20.test.js', 'healthJ23.test.js',
  'liveStudioService.test.js', 'liveControllerPermissions.test.js', 'liveChatRepository.test.js',
];

for (const file of files) {
  console.log(`\nRunning ${file}`);
  const result = spawnSync(process.execPath, [file], { stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    if (result.error) console.error(result.error);
    process.exit(result.status || 1);
  }
}
