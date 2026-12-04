// In-app notifications and the email that goes with them.
// The agent notify tool is separate: it still sends its own one email after endorsement.
// Nothing here writes a report, a lay summary, or a Second Reader result.

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');
const Case = require('../models/Case');
const { sendPlainEmail, emailConfigured } = require('./notifyEmail');

const HK = 'Asia/Hong_Kong';
const PATIENT_EVENTS = ['endorsed', 'lay_summary'];
const CLINICAL_ROLES = ['technician', 'radiologist', 'doctor'];
const DIGEST_SLOTS = {
  technician: [7, 30],
  radiologist: [8, 0],
  doctor: [18, 0],
};

const TITLES = {
  case_registered: 'New case',
  draft_ready: 'Draft ready',
  endorsed: 'Report endorsed',
  urgent: 'Urgent case',
  lay_summary: 'Summary ready',
  sla_reminder: 'Urgent SLA reminder',
};

function lineFor(eventType, caseId) {
  const id = String(caseId || '').trim() || 'unknown';
  if (eventType === 'case_registered') return `A film was registered for case ${id}.`;
  if (eventType === 'draft_ready') return `A draft is ready for review for case ${id}.`;
  if (eventType === 'endorsed') return `The report for case ${id} was endorsed.`;
  if (eventType === 'urgent') return `Case ${id} was marked urgent.`;
  if (eventType === 'lay_summary') return `A plain-language summary is ready for case ${id}.`;
  if (eventType === 'sla_reminder') return `Urgent case ${id} is still awaiting radiologist endorsement.`;
  return `There is an update for case ${id}.`;
}

function groupMessage(eventType, count, caseId) {
  const n = Number(count) || 1;
  if (n > 1) {
    if (eventType === 'case_registered') return `${n} new cases`;
    if (eventType === 'draft_ready') return `${n} drafts ready`;
    if (eventType === 'endorsed') return `${n} reports endorsed`;
    if (eventType === 'lay_summary') return `${n} summaries ready`;
  }
  return lineFor(eventType, caseId);
}

function subjectFor(eventType, caseId) {
  const id = String(caseId || '').trim() || 'unknown';
  if (eventType === 'urgent') return `RadAssist: urgent case ${id}`;
  if (eventType === 'endorsed') return `RadAssist: report ready for case ${id}`;
  if (eventType === 'lay_summary') return `RadAssist: summary ready for case ${id}`;
  if (eventType === 'sla_reminder') return `RadAssist: [URGENT SLA] case ${id} awaiting endorsement`;
  return 'RadAssist: daily digest';
}

function emailBody(lines) {
  return `${lines.filter(Boolean).join('\n')}\n\nThis message has no patient details.`;
}

function hkDay(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: HK,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function hkSlot(now, hour, minute) {
  const day = hkDay(now);
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${day}T${hh}:${mm}:00+08:00`);
}

function activeUsers(filter) {
  return User.find({ ...filter, isActive: { $ne: false } }).select('userId role email').lean();
}

async function addNote({ userId, role, eventType, caseId, urgent = false, emailNow = false }) {
  const id = String(caseId || '').trim();
  if (!urgent) {
    const existing = await Notification.findOne({ userId, eventType, caseId: id });
    if (existing) return existing;
  }
  const message = lineFor(eventType, id);
  const doc = await Notification.create({
    userId,
    role,
    eventType,
    caseId: id,
    title: TITLES[eventType] || 'Notification',
    message,
    urgent: Boolean(urgent),
    read: false,
    digestSentAt: null,
  });
  if (emailNow) await sendImmediate(doc);
  return doc;
}

async function sendImmediate(doc) {
  if (!emailConfigured()) return;
  const user = await User.findOne({ userId: doc.userId }).select('email').lean();
  const to = String(user?.email || '').trim();
  if (!to) return;
  try {
    await sendPlainEmail({
      to,
      subject: subjectFor(doc.eventType, doc.caseId),
      text: emailBody([lineFor(doc.eventType, doc.caseId)]),
    });
    doc.digestSentAt = new Date();
    await doc.save();
  } catch (err) {
    console.error('[notifications] email failed:', err.message);
  }
}

async function onFilmRegistered(caseId) {
  const users = await activeUsers({ role: { $in: ['technician', 'radiologist'] } });
  for (const user of users) {
    await addNote({
      userId: user.userId,
      role: user.role,
      eventType: 'case_registered',
      caseId,
    });
  }
}

async function onDraftReady(caseId) {
  const users = await activeUsers({ role: 'radiologist' });
  for (const user of users) {
    await addNote({
      userId: user.userId,
      role: user.role,
      eventType: 'draft_ready',
      caseId,
    });
  }
}

async function onEndorsed(caseId) {
  const c = await Case.findOne({ caseId }).select('caseId patientId requestedBy').lean();
  if (!c) return;
  const doctorId = String(c.requestedBy || '').trim();
  if (doctorId) {
    const doctor = await User.findOne({ userId: doctorId, role: 'doctor', isActive: { $ne: false } }).select('userId role').lean();
    if (doctor) {
      await addNote({
        userId: doctor.userId,
        role: 'doctor',
        eventType: 'endorsed',
        caseId: c.caseId,
      });
    }
  }
  const patientId = String(c.patientId || '').trim();
  if (!patientId) return;
  const patients = await activeUsers({ role: 'patient', patientId });
  for (const patient of patients) {
    await addNote({
      userId: patient.userId,
      role: 'patient',
      eventType: 'endorsed',
      caseId: c.caseId,
      emailNow: true,
    });
  }
}

async function onUrgent(caseId) {
  const users = await activeUsers({ role: { $in: CLINICAL_ROLES } });
  // Run in bounded batches so a slow email server does not block all recipients sequentially.
  const BATCH = 5;
  for (let i = 0; i < users.length; i += BATCH) {
    await Promise.allSettled(users.slice(i, i + BATCH).map((user) => addNote({
      userId: user.userId,
      role: user.role,
      eventType: 'urgent',
      caseId,
      urgent: true,
      emailNow: true,
    })));
  }
}

async function onLaySummary(caseId) {
  const c = await Case.findOne({ caseId }).select('caseId patientId status').lean();
  if (!c || c.status !== 'finalized') return;
  const patientId = String(c.patientId || '').trim();
  if (!patientId) return;
  const patients = await activeUsers({ role: 'patient', patientId });
  for (const patient of patients) {
    await addNote({
      userId: patient.userId,
      role: 'patient',
      eventType: 'lay_summary',
      caseId: c.caseId,
      emailNow: true,
    });
  }
}

function toGroup(members) {
  const row = members[0];
  const urgent = Boolean(row.urgent || row.eventType === 'urgent');
  return {
    id: String(row._id),
    userId: row.userId,
    eventType: row.eventType,
    caseId: row.caseId || '',
    title: row.title,
    message: groupMessage(row.eventType, members.length, row.caseId),
    urgent,
    read: members.every((member) => member.read),
    createdAt: row.createdAt,
    count: members.length,
    members,
  };
}

function groupNotifications(rows) {
  const groups = [];
  const index = new Map();
  const sorted = [...rows].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  for (const row of sorted) {
    if (row.urgent || row.eventType === 'urgent') {
      groups.push(toGroup([row]));
      continue;
    }
    const key = `${row.userId}|${row.eventType}|${hkDay(row.createdAt)}`;
    const existing = index.get(key);
    if (!existing) {
      const group = toGroup([row]);
      index.set(key, group);
      groups.push(group);
      continue;
    }
    existing.members.push(row);
    existing.count = existing.members.length;
    existing.message = groupMessage(row.eventType, existing.count, existing.caseId);
    existing.read = existing.members.every((member) => member.read);
  }
  groups.sort((a, b) => {
    if (a.urgent !== b.urgent) return a.urgent ? -1 : 1;
    return new Date(b.createdAt) - new Date(a.createdAt);
  });
  return groups;
}

function publicGroup(group) {
  return {
    id: group.id,
    eventType: group.eventType,
    caseId: group.caseId,
    title: group.title,
    message: group.message,
    urgent: group.urgent,
    read: group.read,
    createdAt: group.createdAt,
    count: group.count,
  };
}

function visibleFilter(user) {
  const filter = { userId: user.userId };
  if (user.role === 'patient') filter.eventType = { $in: PATIENT_EVENTS };
  return filter;
}

async function listFor(user, query = {}) {
  const rows = await Notification.find(visibleFilter(user)).lean();
  const grouped = groupNotifications(rows);
  const unread = rows.filter((row) => !row.read).length;
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const total = grouped.length;
  const pages = Math.max(1, Math.ceil(total / limit) || 1);
  const start = (page - 1) * limit;
  return {
    unread,
    page,
    pages,
    total,
    notifications: grouped.slice(start, start + limit).map(publicGroup),
  };
}

async function markRead(user, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const row = await Notification.findById(id);
  if (!row || row.userId !== user.userId) return null;
  if (user.role === 'patient' && !PATIENT_EVENTS.includes(row.eventType)) return null;
  if (row.urgent || row.eventType === 'urgent') {
    row.read = true;
    await row.save();
    return row;
  }
  const day = hkDay(row.createdAt);
  const around = new Date(row.createdAt).getTime();
  const same = await Notification.find({
    userId: user.userId,
    eventType: row.eventType,
    urgent: { $ne: true },
    createdAt: { $gte: new Date(around - 24 * 3600 * 1000), $lte: new Date(around + 24 * 3600 * 1000) },
  }).select('_id createdAt').lean();
  const ids = same.filter((item) => hkDay(item.createdAt) === day).map((item) => item._id);
  if (ids.length) await Notification.updateMany({ _id: { $in: ids } }, { $set: { read: true } });
  return row;
}

async function markAllRead(user) {
  await Notification.updateMany(visibleFilter(user), { $set: { read: true } });
}

async function sendDigest(user, now) {
  const query = {
    userId: user.userId,
    urgent: { $ne: true },
    eventType: { $ne: 'urgent' },
    digestSentAt: null,
  };
  if (user.lastDigestAt) query.createdAt = { $gt: new Date(user.lastDigestAt) };
  const items = (await Notification.find(query).lean())
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  if (!items.length) {
    await User.updateOne({ userId: user.userId }, { $set: { lastDigestAt: now } });
    return { userId: user.userId, sent: false };
  }
  if (!user.email) {
    await User.updateOne({ userId: user.userId }, { $set: { lastDigestAt: now } });
    return { userId: user.userId, sent: false };
  }
  if (!emailConfigured()) return { userId: user.userId, sent: false };
  const lines = items.map((item) => lineFor(item.eventType, item.caseId));
  const text = emailBody(lines);
  await sendPlainEmail({ to: user.email, subject: 'RadAssist: daily digest', text });
  await Notification.updateMany({ _id: { $in: items.map((item) => item._id) } }, { $set: { digestSentAt: now } });
  await User.updateOne({ userId: user.userId }, { $set: { lastDigestAt: now } });
  return { userId: user.userId, sent: true, count: items.length, text };
}

async function runDueDigests(now = new Date()) {
  const users = await User.find({
    role: { $in: Object.keys(DIGEST_SLOTS) },
    isActive: { $ne: false },
  }).select('userId role email lastDigestAt').lean();
  const results = [];
  for (const user of users) {
    const [hour, minute] = DIGEST_SLOTS[user.role];
    const slotAt = hkSlot(now, hour, minute);
    if (now < slotAt) continue;
    if (user.lastDigestAt && new Date(user.lastDigestAt) >= slotAt) continue;
    try {
      results.push(await sendDigest(user, now));
    } catch (err) {
      console.error(`[notifications] digest failed for ${user.userId}:`, err.message);
      results.push({ userId: user.userId, sent: false, error: err.message });
    }
  }
  return results;
}

let timer = null;
let digestRunning = false;
async function checkUrgentSlaReminders(thresholdMinutes = Number(process.env.URGENT_SLA_MINUTES) || 15) {
  const mins = Math.max(1, Number(thresholdMinutes) || 15);
  const cutoff = new Date(Date.now() - mins * 60 * 1000);
  const overdue = await Case.find({
    status: 'pending_approve',
    urgent: true,
    updatedAt: { $lte: cutoff },
  })
    .select('caseId')
    .limit(50)
    .lean();
  if (!overdue.length) return [];

  const radiologists = await activeUsers({ role: 'radiologist' });
  const sent = [];
  for (const c of overdue) {
    const caseId = String(c.caseId || '').trim();
    if (!caseId) continue;
    for (const u of radiologists) {
      const existing = await Notification.findOne({ userId: u.userId, eventType: 'sla_reminder', caseId });
      if (existing) continue;
      const doc = await addNote({
        userId: u.userId,
        role: u.role,
        eventType: 'sla_reminder',
        caseId,
        urgent: true,
        emailNow: true,
      });
      sent.push(doc);
    }
  }
  return sent;
}

function startDigestScheduler() {
  if (timer || process.env.NODE_ENV === 'test') return timer;
  const tick = () => {
    if (digestRunning) return;
    digestRunning = true;
    Promise.allSettled([runDueDigests(), checkUrgentSlaReminders()])
      .catch((err) => console.error('[notifications] scheduler check failed:', err.message))
      .finally(() => { digestRunning = false; });
  };
  timer = setInterval(tick, 60 * 1000);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = {
  lineFor,
  groupMessage,
  emailBody,
  hkDay,
  groupNotifications,
  onFilmRegistered,
  onDraftReady,
  onEndorsed,
  onUrgent,
  onLaySummary,
  checkUrgentSlaReminders,
  listFor,
  markRead,
  markAllRead,
  sendDigest,
  runDueDigests,
  startDigestScheduler,
  PATIENT_EVENTS,
  DIGEST_SLOTS,
};
