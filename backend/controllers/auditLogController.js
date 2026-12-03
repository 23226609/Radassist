// controllers/auditLogController.js
// Admin-only listing with filtering.

const AuditLog = require('../models/AuditLog');
const ApiError = require('../utils/ApiError');
const catchAsync = require('../utils/catchAsync');
const addAuditLog = require('../utils/auditLogger');
const { parsePagination, pageMeta } = require('../utils/pagination');

const asString = (v) => (typeof v === 'string' ? v.trim() : '');

exports.listLogs = catchAsync(async (req, res) => {
  const action = asString(req.query.action);
  const userId = asString(req.query.userId);
  const q = asString(req.query.q);
  const sortDir = asString(req.query.sortDir) || 'desc';
  const dir = sortDir === 'asc' ? 1 : -1;
  const pag = parsePagination(req.query);
  const filter = {};
  if (action) filter.action = action;
  if (userId) filter.userId = userId;
  if (q) {
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ details: re }, { action: re }, { userId: re }, { affectedCaseId: re }];
  }

  // Prefer indexed DB sort + skip/limit when paginated; fall back cleanly if a
  // backend (e.g. Cosmos DB without a matching index) rejects the sort.
  if (pag.enabled) {
    try {
      const [total, logs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter).sort({ timestamp: dir }).skip(pag.skip).limit(pag.limit).lean(),
      ]);
      return res.json({ success: true, total, ...pageMeta(total, pag), logs });
    } catch {
      // Fall through to in-memory sort below.
    }
  }

  const docs = await AuditLog.find(filter).lean();
  docs.sort((a, b) => (new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()) * dir);
  const total = docs.length;
  const logs = pag.enabled ? docs.slice(pag.skip, pag.skip + pag.limit) : docs;
  res.json({ success: true, total, ...pageMeta(total, pag), logs });
});

function asIdList(body) {
  const raw = body?.ids;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))];
}

exports.deleteLog = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') {
    return next(ApiError.forbidden('Only admins can delete audit logs.'));
  }
  const id = String(req.params.id || '').trim();
  if (!id) return next(ApiError.badRequest('Log id is required.'));

  let log = await AuditLog.findOne({ logId: id });
  if (!log) log = await AuditLog.findById(id).catch(() => null);
  if (!log) return next(ApiError.notFound(`Audit log ${id} not found`));

  await AuditLog.deleteOne({ _id: log._id });
  await addAuditLog(req.user.userId, 'AUDIT_DELETED', `Deleted audit log ${log.logId || log._id}`);
  res.json({ success: true });
});

exports.deleteLogs = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') {
    return next(ApiError.forbidden('Only admins can delete audit logs.'));
  }
  const ids = asIdList(req.body);
  if (!ids.length) return next(ApiError.badRequest('Select at least one audit log.'));

  const mongoose = require('mongoose');
  const objectIds = ids.filter((id) => mongoose.Types.ObjectId.isValid(id));
  const result = await AuditLog.deleteMany(
    objectIds.length ? { $or: [{ logId: { $in: ids } }, { _id: { $in: objectIds } }] } : { logId: { $in: ids } }
  );
  const deleted = result.deletedCount || 0;
  if (deleted > 0) {
    await addAuditLog(req.user.userId, 'AUDIT_DELETED', `Deleted ${deleted} audit ${deleted === 1 ? 'log' : 'logs'}`);
  }
  res.json({ success: true, deleted });
});
