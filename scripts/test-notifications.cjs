// scripts/test-notifications.cjs
//
// Notification grouping, who can see a row, and which emails go out.
// In-memory MongoDB. The email client is a stub, so nothing is sent for real.

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { startTestDb } = require('./lib/test-db.cjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex');
process.env.ACS_CONNECTION_STRING = 'endpoint=https://example.invalid/;accesskey=dGVzdA==';
process.env.ACS_SENDER_ADDRESS = 'DoNotReply@example.invalid';
for (const key of Object.keys(process.env)) {
  if (key.startsWith('AZURE_OPENAI')) delete process.env[key];
}

const BACKEND = path.join(__dirname, '..', 'backend');
const backend = (p) => require(path.join(BACKEND, p));
const express = backend('node_modules/express');
const jwt = backend('node_modules/jsonwebtoken');

const sent = [];
backend('utils/notifyEmail')._setEmailClientFactory(() => ({
  beginSend: async (message) => ({
    pollUntilDone: async () => {
      sent.push(message);
      return { status: 'Succeeded', id: `msg-${sent.length}` };
    },
  }),
}));

const User = backend('models/User');
const Case = backend('models/Case');
const Notification = backend('models/Notification');
const centre = backend('utils/notificationCentre');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed++;
  } catch (err) {
    console.log(`  \u2717 ${name}\n      ${err.message}`);
    failed++;
  }
}

function assertNoPatientDetails(text, caseId) {
  const body = String(text || '');
  assert.ok(body.includes(caseId), `missing ${caseId} in: ${body}`);
  assert.ok(!/mei chen/i.test(body), body);
  assert.ok(!/pneumonia/i.test(body), body);
  assert.ok(!/consolidation/i.test(body), body);
  assert.ok(!/diagnosis/i.test(body), body);
  assert.ok(body.includes('This message has no patient details.'), body);
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/notifications', backend('routes/notifications'));
  app.use((err, req, res, next) => backend('middleware/errorHandler')(err, req, res, next));
  return app;
}

async function makeUser(fields) {
  return User.create({ password: 'secret12', department: 'Radiology', isActive: true, ...fields });
}

(async () => {
  const db = await startTestDb();
  await db.ensureIndexes();
  const server = http.createServer(buildApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(method, url, { token, body } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, body: json };
  }

  function tokenFor(user) {
    return jwt.sign({ userId: user.userId, role: user.role, name: user.name }, process.env.JWT_SECRET, { expiresIn: '1h' });
  }

  console.log('\n=== notifications ===');

  await test('3 same-day new cases are one row with count 3', async () => {
    await db.clear();
    const user = await makeUser({
      userId: 'USR-RAD-1', username: 'rad-note', name: 'Dr. Priya Nair', email: 'rad.note@radassist.demo', role: 'radiologist',
    });
    const day = ['2026-11-29T01:00:00.000Z', '2026-11-29T02:00:00.000Z', '2026-11-29T03:00:00.000Z'];
    for (let i = 0; i < 3; i++) {
      await Notification.create({
        userId: user.userId,
        role: 'radiologist',
        eventType: 'case_registered',
        caseId: `CASE-NEW-${i + 1}`,
        title: 'New case',
        message: `A film was registered for case CASE-NEW-${i + 1}.`,
        urgent: false,
        read: false,
        createdAt: new Date(day[i]),
      });
    }
    const listed = await centre.listFor(user);
    assert.equal(listed.notifications.length, 1);
    assert.equal(listed.notifications[0].count, 3);
    assert.equal(listed.notifications[0].message, '3 new cases');
    assert.equal(listed.notifications[0].eventType, 'case_registered');
    assert.equal(listed.unread, 3);
    await centre.markRead(user, listed.notifications[0].id);
    const after = await centre.listFor(user);
    assert.equal(after.unread, 0);
    assert.equal(after.notifications[0].read, true);
    assert.equal(after.notifications[0].count, 3);
  });

  await test('urgent notifications are never grouped and stay first', async () => {
    await db.clear();
    const user = await makeUser({
      userId: 'USR-RAD-2', username: 'rad-urgent', name: 'Dr. Priya Nair', email: 'rad.urgent@radassist.demo', role: 'radiologist',
    });
    const when = new Date('2026-11-29T04:00:00.000Z');
    for (const caseId of ['CASE-U-1', 'CASE-U-2']) {
      await Notification.create({
        userId: user.userId, role: 'radiologist', eventType: 'urgent', caseId,
        title: 'Urgent case', message: `Case ${caseId} was marked urgent.`,
        urgent: true, read: false, createdAt: when,
      });
    }
    await Notification.create({
      userId: user.userId, role: 'radiologist', eventType: 'case_registered', caseId: 'CASE-PLAIN',
      title: 'New case', message: 'A film was registered for case CASE-PLAIN.',
      urgent: false, read: false, createdAt: when,
    });
    const listed = await centre.listFor(user);
    assert.equal(listed.notifications.length, 3);
    assert.equal(listed.notifications[0].urgent, true);
    assert.equal(listed.notifications[1].urgent, true);
    assert.equal(listed.notifications[0].count, 1);
    assert.equal(listed.notifications[1].count, 1);
    assert.notEqual(listed.notifications[0].caseId, listed.notifications[1].caseId);
    assert.equal(listed.notifications[2].eventType, 'case_registered');
  });

  await test('a digest includes only items since the last one, and a second digest with nothing new sends nothing', async () => {
    await db.clear();
    sent.length = 0;
    await makeUser({
      userId: 'USR-RAD-3', username: 'rad-digest', name: 'Dr. Priya Nair', email: 'rad.digest@radassist.demo', role: 'radiologist',
    });
    await Case.create({
      caseId: 'CASE-NOTE-1',
      patientId: 'PT-MEI',
      patientName: 'Mei Chen',
      firstName: 'Mei',
      lastName: 'Chen',
      diagnosis: 'focal consolidation possibly pneumonia',
      reportText: 'Impression: pneumonia',
      status: 'finalized',
    });
    await centre.onFilmRegistered('CASE-NOTE-1');
    await Notification.updateMany({ caseId: 'CASE-NOTE-1' }, { $set: { createdAt: new Date('2026-11-28T23:00:00.000Z') } });

    const morning = new Date('2026-11-29T00:05:00.000Z');
    const first = await centre.runDueDigests(morning);
    assert.equal(first.filter((row) => row.sent).length, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.subject, 'RadAssist: daily digest');
    assertNoPatientDetails(sent[0].content.plainText, 'CASE-NOTE-1');

    const second = await centre.runDueDigests(morning);
    assert.ok(second.every((row) => !row.sent));
    assert.equal(sent.length, 1);

    await centre.onFilmRegistered('CASE-NOTE-2');
    await Notification.updateMany({ caseId: 'CASE-NOTE-2' }, { $set: { createdAt: new Date('2026-11-29T02:00:00.000Z') } });
    const stillToday = await centre.runDueDigests(morning);
    assert.ok(stillToday.every((row) => !row.sent));
    assert.equal(sent.length, 1);

    const nextMorning = new Date('2026-11-30T00:05:00.000Z');
    const third = await centre.runDueDigests(nextMorning);
    assert.equal(third.filter((row) => row.sent).length, 1);
    assert.equal(sent.length, 2);
    assert.ok(sent[1].content.plainText.includes('CASE-NOTE-2'), sent[1].content.plainText);
    assert.ok(!sent[1].content.plainText.includes('CASE-NOTE-1'), sent[1].content.plainText);
    assertNoPatientDetails(sent[1].content.plainText, 'CASE-NOTE-2');

    const fourth = await centre.runDueDigests(nextMorning);
    assert.ok(fourth.every((row) => !row.sent));
    assert.equal(sent.length, 2);
  });

  await test('a patient cannot see another patient\'s notifications', async () => {
    await db.clear();
    const patientA = await makeUser({
      userId: 'USR-PAT-A', username: 'patient-a', name: 'Patient A', email: 'patient.a@radassist.demo', role: 'patient', patientId: 'PT-A',
    });
    const patientB = await makeUser({
      userId: 'USR-PAT-B', username: 'patient-b', name: 'Mei Chen', email: 'mei.chen.b@radassist.demo', role: 'patient', patientId: 'PT-B',
    });
    const patientC = await makeUser({
      userId: 'USR-PAT-C', username: 'patient-c', name: 'Patient C', email: 'patient.c@radassist.demo', role: 'patient', patientId: 'PT-C',
    });
    await Notification.create({
      userId: patientA.userId, role: 'patient', eventType: 'endorsed', caseId: 'CASE-A',
      title: 'Report endorsed', message: 'The report for case CASE-A was endorsed.', read: false, createdAt: new Date(),
    });
    await Notification.create({
      userId: patientB.userId, role: 'patient', eventType: 'endorsed', caseId: 'CASE-B',
      title: 'Report endorsed', message: 'The report for case CASE-B was endorsed.', read: false, createdAt: new Date(),
    });
    await Notification.create({
      userId: patientA.userId, role: 'patient', eventType: 'draft_ready', caseId: 'CASE-DRAFT',
      title: 'Draft ready', message: 'A draft is ready for review for case CASE-DRAFT.', read: false, createdAt: new Date(),
    });
    const tokenA = tokenFor(patientA);
    const own = await api('GET', '/api/notifications', { token: tokenA });
    assert.equal(own.status, 200);
    assert.ok(own.body.notifications.length >= 1);
    assert.ok(own.body.notifications.every((row) => row.caseId === 'CASE-A'));
    assert.ok(!JSON.stringify(own.body).includes('CASE-B'));
    assert.ok(!JSON.stringify(own.body).includes('CASE-DRAFT'));
    assert.ok(!JSON.stringify(own.body).includes('draft'));
    assert.ok(!JSON.stringify(own.body).includes('Mei Chen'));

    const hidden = await Notification.findOne({ userId: patientB.userId });
    const denied = await api('POST', `/api/notifications/${hidden._id}/read`, { token: tokenA, body: {} });
    assert.equal(denied.status, 404);

    const empty = await api('GET', '/api/notifications', { token: tokenFor(patientC) });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.notifications, []);
    assert.equal(empty.body.unread, 0);
  });

  await test('an urgent email is sent immediately and is not held for the digest', async () => {
    await db.clear();
    sent.length = 0;
    await Case.create({
      caseId: 'CASE-URGENT-1',
      patientId: 'PT-MEI',
      patientName: 'Mei Chen',
      firstName: 'Mei',
      lastName: 'Chen',
      diagnosis: 'focal consolidation possibly pneumonia',
      status: 'pending_approve',
    });
    await makeUser({ userId: 'USR-TECH-U', username: 'tech-u', name: 'Jamie Lee', email: 'tech.u@radassist.demo', role: 'technician' });
    await makeUser({ userId: 'USR-RAD-U', username: 'rad-u', name: 'Dr. Priya Nair', email: 'rad.u@radassist.demo', role: 'radiologist' });
    await makeUser({ userId: 'USR-DOC-U', username: 'doc-u', name: 'Dr. Alex Wong', email: 'doc.u@radassist.demo', role: 'doctor' });
    await makeUser({ userId: 'USR-PAT-U', username: 'pat-u', name: 'Mei Chen', email: 'mei.chen.u@radassist.demo', role: 'patient', patientId: 'PT-MEI' });
    await makeUser({ userId: 'USR-ADMIN-U', username: 'admin-u', name: 'Admin', email: 'admin.u@radassist.demo', role: 'admin' });

    await centre.onUrgent('CASE-URGENT-1');
    assert.equal(sent.length, 3);
    const addresses = sent.map((message) => message.recipients.to[0].address).sort();
    assert.deepEqual(addresses, ['doc.u@radassist.demo', 'rad.u@radassist.demo', 'tech.u@radassist.demo']);
    for (const message of sent) {
      assert.equal(message.content.subject, 'RadAssist: urgent case CASE-URGENT-1');
      assertNoPatientDetails(message.content.plainText, 'CASE-URGENT-1');
    }
    const held = await Notification.countDocuments({ eventType: 'urgent', digestSentAt: null });
    assert.equal(held, 0);

    const after = sent.length;
    const evening = new Date('2026-11-29T10:05:00.000Z');
    await centre.runDueDigests(evening);
    assert.equal(sent.length, after);
  });

  await test('a digest email contains no patient name or diagnosis', async () => {
    await db.clear();
    sent.length = 0;
    await makeUser({
      userId: 'USR-DOC-D', username: 'doc-digest', name: 'Dr. Alex Wong', email: 'doc.digest@radassist.demo', role: 'doctor',
    });
    await Case.create({
      caseId: 'CASE-END-1',
      patientId: 'PT-MEI',
      patientName: 'Mei Chen',
      firstName: 'Mei',
      lastName: 'Chen',
      diagnosis: 'focal consolidation possibly pneumonia',
      reportText: 'Impression: aspiration or pneumonia',
      status: 'finalized',
      requestedBy: 'USR-DOC-D',
    });
    await makeUser({
      userId: 'USR-PAT-D', username: 'pat-digest', name: 'Mei Chen', email: 'mei.chen.d@radassist.demo', role: 'patient', patientId: 'PT-MEI',
    });
    await centre.onEndorsed('CASE-END-1');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].recipients.to[0].address, 'mei.chen.d@radassist.demo');
    assert.equal(sent[0].content.subject, 'RadAssist: report ready for case CASE-END-1');
    assertNoPatientDetails(sent[0].content.plainText, 'CASE-END-1');
    const doctorNote = await Notification.findOne({ userId: 'USR-DOC-D', eventType: 'endorsed' });
    assert.equal(doctorNote.digestSentAt, null);

    const evening = new Date('2026-11-29T10:05:00.000Z');
    await centre.runDueDigests(evening);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].recipients.to[0].address, 'doc.digest@radassist.demo');
    assert.equal(sent[1].content.subject, 'RadAssist: daily digest');
    assertNoPatientDetails(sent[1].content.plainText, 'CASE-END-1');
    assert.ok(!/alex wong/i.test(sent[1].content.plainText), sent[1].content.plainText);
  });

  await test('a lay summary email goes to the patient immediately and has no patient name or diagnosis', async () => {
    await db.clear();
    sent.length = 0;
    await Case.create({
      caseId: 'CASE-LAY-1',
      patientId: 'PT-MEI',
      patientName: 'Mei Chen',
      diagnosis: 'pneumonia',
      status: 'finalized',
    });
    await makeUser({
      userId: 'USR-PAT-L', username: 'pat-lay', name: 'Mei Chen', email: 'mei.chen.l@radassist.demo', role: 'patient', patientId: 'PT-MEI',
    });
    await centre.onLaySummary('CASE-LAY-1');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content.subject, 'RadAssist: summary ready for case CASE-LAY-1');
    assertNoPatientDetails(sent[0].content.plainText, 'CASE-LAY-1');
    assert.ok(!/draft/i.test(sent[0].content.plainText));
  });

  server.close();
  await db.stop();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
