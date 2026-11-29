// A user's own notifications. Every query is limited to the signed-in user.

const catchAsync = require('../utils/catchAsync');
const ApiError = require('../utils/ApiError');
const centre = require('../utils/notificationCentre');

exports.list = catchAsync(async (req, res) => {
  const data = await centre.listFor(req.user, req.query);
  res.json({ success: true, ...data });
});

exports.readOne = catchAsync(async (req, res, next) => {
  const row = await centre.markRead(req.user, req.params.id);
  if (!row) return next(ApiError.notFound('Notification not found.'));
  res.json({ success: true });
});

exports.readAll = catchAsync(async (req, res) => {
  await centre.markAllRead(req.user);
  res.json({ success: true });
});
