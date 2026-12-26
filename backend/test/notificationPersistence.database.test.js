const test = require('node:test');
const assert = require('node:assert/strict');

if (process.env.NOTIFICATIONS_DB_TEST_ACTIVE !== '1') {
  test('notification persistence needs the isolated database runner', { skip: true }, () => {});
} else {
  const target = new URL(process.env.DATABASE_URL || '');
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(target.hostname) ||
      target.pathname !== '/thinkz_rt11_test' || !/^rt11_test_[0-9a-f]{16}$/.test(target.searchParams.get('schema') || '')) {
    throw new Error('The persistence test requires its isolated local test schema.');
  }
  const prisma = require('../config/database');
  const notifications = require('../services/notificationApiService');
  const first = { id: 1, role: 'Learner' };
  const second = { id: 2, role: 'Learner' };

  test.after(async () => { await prisma.$disconnect(); });

  test('notification state and preferences persist and remain isolated by account', async () => {
    const one = await notifications.notify(1, { category: 'forumReplies', title: 'Reply', message: 'Test notification' });
    const two = await notifications.notify(2, { category: 'courseUpdates', title: 'Course', message: 'Other account' });
    assert.ok(one.notification);
    assert.ok(two.notification);
    assert.equal(await notifications.unreadCount(1), 1);
    assert.equal(await notifications.unreadCount(2), 1);
    await assert.rejects(() => notifications.markRead(2, one.notification.id), { code: 'NOTIFICATION_NOT_FOUND' });
    await notifications.markRead(1, one.notification.id);
    assert.equal(await notifications.unreadCount(1), 0);
    assert.equal(await notifications.unreadCount(2), 1);
    await notifications.updatePreferences(first, 1, { emailEnabled: false, categories: { forumReplies: false } });
    await prisma.$disconnect();
    await prisma.$connect();
    const persisted = await notifications.getPreferences(first, 1);
    assert.equal(persisted.emailEnabled, false);
    assert.equal(persisted.categories.forumReplies, false);
    assert.equal((await notifications.list(1)).items[0].read, true);
    assert.equal((await notifications.notify(1, { category: 'forumReplies', title: 'Reply', message: 'Disabled' })).skipped, 'CATEGORY_DISABLED');
    await assert.rejects(() => notifications.getPreferences(first, second.id), { code: 'FORBIDDEN' });
  });
}
