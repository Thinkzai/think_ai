// Authenticated, per-user delivery for the persistent notification centre.
const prisma = require('../config/database');
const { getTokenSecret, verifyAccessToken } = require('../config/authConfig');

let namespace = null;

function initNotificationSocket(io) {
  namespace = io.of('/notifications');
  namespace.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) throw new Error('Authentication required');
      const claims = verifyAccessToken(String(token), getTokenSecret());
      const id = Number(claims.id ?? claims.userId ?? claims.sub);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid identity');
      const user = await prisma.user.findUnique({ where: { id }, select: { id: true, status: true } });
      if (!user || user.status === 'INACTIVE') throw new Error('Account unavailable');
      socket.data.userId = id;
      next();
    } catch {
      next(new Error('Authentication failed'));
    }
  });
  namespace.on('connection', (socket) => socket.join(`user:${socket.data.userId}`));
  return namespace;
}

function pushNotification(userId, notification) {
  if (namespace) namespace.to(`user:${userId}`).emit('notification:new', notification);
}

module.exports = { initNotificationSocket, pushNotification };
