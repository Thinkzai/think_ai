async function dashboardCounts(db) {
  const [totalUsers, activeSessions] = await Promise.all([
    db.user.count(),
    db.liveSession.count({ where: { status: 'live' } }),
  ]);
  return { totalUsers, activeSessions };
}

module.exports = { dashboardCounts };
