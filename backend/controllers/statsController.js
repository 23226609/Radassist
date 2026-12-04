// controllers/statsController.js
// Simple counters for the dashboard tiles.

const mongoose = require('mongoose');
const Case = require('../models/Case');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const catchAsync = require('../utils/catchAsync');
const { OWNED } = Case;
const { normalizeRole } = require('../utils/roles');

const statsCache = new Map();
const STATS_TTL_MS = 15_000;
const STATS_CACHE_MAX = 64;

function cacheKeyFor(role, userId) {
  return role === 'technician' ? `technician:${userId || ''}` : role;
}

exports.getStats = catchAsync(async (req, res) => {
  const role = normalizeRole(req.user?.role);
  if (role === 'patient') {
    return res.status(403).json({ success: false, error: 'Patient accounts cannot view hospital statistics.' });
  }
  const key = cacheKeyFor(role, req.user?.userId);
  const hit = statsCache.get(key);
  if (hit && Date.now() - hit.at < STATS_TTL_MS) {
    return res.json(hit.body);
  }

  const scope = { ...OWNED };
  if (role === 'doctor') scope.status = { $in: ['finalized', 'requested'] };
  else if (role === 'technician') scope.status = 'requested';
  else if (role === 'radiologist') scope.status = { $ne: 'requested' };

  const isAdmin = role === 'admin';
  const canSeePending = role === 'admin' || role === 'radiologist';

  const [totalCases, finalizedCases, pendingCases, urgentCases, totalUsers, recentLogs, imagesCount] = await Promise.all([
    Case.countDocuments(scope),
    role === 'technician'
      ? Promise.resolve(0)
      : Case.countDocuments({ ...scope, status: 'finalized' }),
    canSeePending
      ? Case.countDocuments({ ...scope, status: { $in: ['pending_approve', 'completed'] } })
      : Promise.resolve(0),
    Case.countDocuments({ ...scope, urgent: true }),
    isAdmin ? User.countDocuments({ isActive: { $ne: false } }) : Promise.resolve(0),
    isAdmin ? AuditLog.countDocuments({}) : Promise.resolve(0),
    isAdmin ? mongoose.connection.db.collection('images.files').countDocuments().catch(() => 0) : Promise.resolve(0),
  ]);
  const body = {
    success: true,
    stats: {
      totalCases,
      finalizedCases,
      pendingCases,
      urgentCases,
      totalUsers,
      recentLogs,
      imagesStored: imagesCount,
    },
  };
  if (statsCache.size >= STATS_CACHE_MAX) {
    statsCache.delete(statsCache.keys().next().value);
  }
  statsCache.set(key, { at: Date.now(), body });
  res.json(body);
});
