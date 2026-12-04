// One in-app notice for one user. Created when the event happens. Not backfilled.

const mongoose = require('mongoose');

const EVENT_TYPES = ['case_registered', 'draft_ready', 'endorsed', 'urgent', 'lay_summary', 'sla_reminder'];

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, trim: true, index: true },
    role: { type: String, required: true, trim: true },
    eventType: { type: String, required: true, enum: EVENT_TYPES },
    caseId: { type: String, default: '', trim: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    urgent: { type: Boolean, default: false },
    read: { type: Boolean, default: false },
    // Null until this row has been included in a digest, or sent immediately (urgent, or a patient's own email).
    digestSentAt: { type: Date, default: null },
  },
  { timestamps: true }
);

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, read: 1 });
notificationSchema.index({ userId: 1, digestSentAt: 1, createdAt: 1 });
notificationSchema.index({ userId: 1, eventType: 1, caseId: 1 });

module.exports = mongoose.model('Notification', notificationSchema);
module.exports.EVENT_TYPES = EVENT_TYPES;
