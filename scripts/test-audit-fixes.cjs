// scripts/test-audit-fixes.cjs
//
// Regression suite covering the security, RBAC, clinical-logic, AI-pipeline,
// and UI bug fixes from the full-project audit.

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { startTestDb } = require('./lib/test-db.cjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(24).toString('hex');
process.env.BOOKING_UTC_OFFSET = '+08:00';
for (const key of Object.keys(process.env)) {
  if (key.startsWith('AZURE_OPENAI')) delete process.env[key];
}

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const backend = (p) => require(path.join(BACKEND, p));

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

(async () => {
  // 1. Clinical logic & AI helpers (no DB needed)
  console.log('\n=== clinical logic & AI helpers ===');

  const azureFindings = backend('utils/azureFindings');
  const { historyText } = backend('utils/historyReasoning');
  const laySummary = backend('utils/laySummary');
  const addAuditLog = backend('utils/auditLogger');
  const { normalizeRole } = backend('utils/roles');
  const reportTags = await import(path.join(ROOT, 'shared', 'reportTags.js'));

  await test('whiteoutDiagnosis does not mislabel patchy or negated opacification as white-out', () => {
    const patchy = azureFindings.pickDiagnosis('', [], 'Findings:\nMild patchy opacification in the right lower lobe.\n\nImpression:\nMild right lower lobe pneumonia.');
    assert.ok(!/white-?out/i.test(patchy), `got: ${patchy}`);
    const negated = azureFindings.pickDiagnosis('', [], 'Findings:\nNo opacification of the left lung.\n\nImpression:\nNormal chest radiograph.');
    assert.ok(!/white-?out/i.test(negated), `got: ${negated}`);
    const realWhiteout = azureFindings.pickDiagnosis('', [], 'Findings:\nComplete opacification of the left hemithorax with mediastinal shift.');
    assert.strictEqual(realWhiteout, 'Left hemithorax white-out');
  });

  await test('mixed findings and hedged exclusions keep abnormal severity (not downgraded to normal)', () => {
    const tags = [
      { key: 't1', text: 'Right lower lobe consolidation without pleural effusion.', abnormal: true },
      { key: 't2', text: 'Pneumonia cannot be excluded in the left base.', abnormal: true },
    ];
    const boxes = azureFindings.parseTagBoxes({
      boxes: [
        { key: 't1', severity: 'significant', zone: 'right_lower_lung', bbox: [15, 50, 25, 25] },
        { key: 't2', severity: 'minor', zone: 'left_lower_lung', bbox: [60, 50, 25, 25] },
      ],
    }, tags);
    assert.strictEqual(boxes.length, 2);
    assert.notStrictEqual(boxes[0].severity, 'normal', 'mixed positive+without clause must stay abnormal');
    assert.notStrictEqual(boxes[1].severity, 'normal', 'hedged exclusion must stay abnormal');
  });

  await test('historyText keeps the richer study history when patient history is a shorter substring', () => {
    const out = historyText(
      { history: 'Cough and fever for 5 days, haemoptysis' },
      { history: 'Cough' }
    );
    assert.strictEqual(out, 'Cough and fever for 5 days, haemoptysis');
  });

  await test('parseReportSections preserves Impression after a leading blank line', () => {
    const parsed = reportTags.parseReportSections('Findings:\nHeart is mildly enlarged.\n\nImpression:\n\n1. Mild cardiomegaly.');
    assert.strictEqual(parsed.impression, 'Mild cardiomegaly.');
  });

  await test('isNormalSentence recognises post-positioned negations (absent / not seen)', () => {
    assert.strictEqual(reportTags.isNormalSentence('Pleural effusion is absent.'), true);
    assert.strictEqual(reportTags.isNormalSentence('Pneumothorax is not seen.'), true);
    assert.strictEqual(reportTags.isNormalSentence('Consolidation is not identified.'), true);
    assert.strictEqual(reportTags.isNormalSentence('Right pleural effusion without pneumothorax.'), false);
  });

  await test('laySummary allows formal HK 係數 and rejects simplified characters in glossary', () => {
    const good = {
      english: {
        findings: [{ text: 'Heart size and lungs are normal.', status: 'normal' }],
        plain_explanation: 'Your chest X-ray looks reassuring with no acute problem.',
        questions_for_doctor: ['Do I need another X-ray?', 'Should I follow up routinely?'],
        when_to_seek_help: 'Seek urgent care for chest pain or shortness of breath.',
        glossary: [{ term: 'Cardiothoracic ratio', definition: 'Width of the heart compared to the chest.' }],
      },
      traditionalChinese: {
        findings: [{ text: '心胸係數正常，肺部清晰。', status: 'normal' }],
        plain_explanation: '您的胸部X光結果令人安心，未見急性異常情況，心臟及肺部外觀均在正常範圍內。',
        questions_for_doctor: ['我需要再次覆檢嗎？', '日常需要注意什麼？'],
        when_to_seek_help: '如出現胸痛或呼吸困難，請立即求醫。',
        glossary: [{ term: '心胸係數', definition: '心臟寬度與胸腔寬度的比例。' }],
      },
    };
    assert.deepStrictEqual(laySummary.problemsWith(good, 'Cardiothoracic ratio is normal.'), []);

    const badGlossary = structuredClone(good);
    badGlossary.traditionalChinese.glossary[0].definition = '心脏宽度与胸腔宽度的比例。';
    const problems = laySummary.problemsWith(badGlossary, 'Cardiothoracic ratio is normal.');
    assert.ok(problems.some((p) => /simplified character/i.test(p)), `expected simplified glossary warning, got: ${problems}`);
  });

  await test('addAuditLog.ACTIONS is preserved and normalizeRole trims/lowercases', () => {
    assert.strictEqual(addAuditLog.ACTIONS.AUDIT_DELETED, 'AUDIT_DELETED');
    assert.strictEqual(addAuditLog.ACTIONS.LOGIN, 'LOGIN');
    assert.strictEqual(normalizeRole('  NURSE '), 'technician');
    assert.strictEqual(normalizeRole(' Admin '), 'admin');
  });

  // 2. Backend HTTP security & RBAC regressions (using real backend/server.js app)
  console.log('\n=== backend HTTP security & RBAC ===');

  const db = await startTestDb();
  const app = backend('server');
  const User = backend('models/User');
  const Patient = backend('models/Patient');
  const Case = backend('models/Case');
  const { bucket } = backend('controllers/_gridfs');
  await db.ensureIndexes();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(method, url, { token, body } = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* binary/empty */ }
    return { status: res.status, body: json };
  }

  const secret = () => crypto.randomBytes(9).toString('base64url');
  const tokens = {};
  const accounts = {};
  async function setupUser(role, extra = {}) {
    const password = secret();
    const user = await User.create({
      userId: `${role.toUpperCase()}-AUD`,
      username: `aud-${role}`,
      email: `aud-${role}@radassist.hospital`,
      name: `Audit ${role}`,
      role,
      password,
      ...extra,
    });
    const res = await api('POST', '/api/auth/login', { body: { username: user.username, password } });
    assert.strictEqual(res.status, 200, `login failed for ${role}: ${JSON.stringify(res.body)}`);
    tokens[role] = res.body.token;
    accounts[role] = user;
  }

  try {
    await Patient.create({ patientId: 'PT-AUD-1', firstName: 'Mei', lastName: 'Chen', name: 'Mei Chen' });
    await setupUser('admin');
    await setupUser('radiologist');
    await setupUser('doctor');
    await setupUser('technician');
    await setupUser('patient', { patientId: 'PT-AUD-1' });

    // Upload two minimal 1x1 PNGs into GridFS (one draft, one finalized)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
    const uploadImg = async (name) => {
      const up = bucket().openUploadStream(name, { contentType: 'image/png' });
      await new Promise((resolve, reject) => up.end(png, (e) => (e ? reject(e) : resolve())));
      return up.id;
    };
    const draftImgId = await uploadImg('draft.png');
    const finalImgId = await uploadImg('final.png');

    await Case.create({
      caseId: 'CASE-AUD-DRAFT',
      patientId: 'PT-AUD-1',
      patientName: 'Mei Chen',
      status: 'pending_approve',
      diagnosis: 'SECRET_DRAFT_DIAGNOSIS',
      reportText: 'Findings:\nSecret draft text.',
      imageId: draftImgId,
    });
    await Case.create({
      caseId: 'CASE-AUD-FINAL',
      patientId: 'PT-AUD-1',
      patientName: 'Mei Chen',
      status: 'finalized',
      diagnosis: 'SECRET_FINAL_DIAGNOSIS',
      history: 'SECRET_CLINICAL_HISTORY_TOKEN',
      remarks: 'SECRET_RADIOLOGIST_REMARK',
      reportText: 'Findings:\nClear lungs.\n\nThinking:\nSECRET_THINKING_TOKEN\n\nImpression:\nNormal.',
      findings: [{ label: 'Opacity', bbox: [10, 10, 20, 20], source: 'Azure', confidence: 0.88, imageSupport: 0.7, bboxSource: 'vision' }],
      shareToken: 'aud-share-tok-1',
      imageId: finalImgId,
      finalizedBy: accounts.radiologist.userId,
      finalizedByName: accounts.radiologist.name,
      finalizedAt: new Date(),
    });
    await Case.create({
      caseId: 'CASE-AUD-REQ',
      patientId: 'PT-AUD-1',
      patientName: 'Mei Chen',
      status: 'requested',
      diagnosis: 'Chest X-ray requested',
    });

    await test('doctor cannot bypass RBAC via NoSQL operator ?status[$ne]=none', async () => {
      const res = await api('GET', '/api/cases?status[$ne]=none', { token: tokens.doctor });
      assert.strictEqual(res.status, 200);
      assert.ok(!res.body.cases.some((c) => c.caseId === 'CASE-AUD-DRAFT'), 'draft case must not be returned to doctor');
    });

    await test('statsCache is isolated per role and hides admin/draft counts from non-admins', async () => {
      const adminStats = await api('GET', '/api/stats', { token: tokens.admin });
      assert.strictEqual(adminStats.status, 200);
      assert.ok(adminStats.body.stats.totalUsers >= 5);
      assert.strictEqual(adminStats.body.stats.pendingCases, 1);

      const docStats = await api('GET', '/api/stats', { token: tokens.doctor });
      assert.strictEqual(docStats.status, 200);
      assert.strictEqual(docStats.body.stats.totalUsers, 0, 'doctor must not receive admin user count from cache');
      assert.strictEqual(docStats.body.stats.pendingCases, 0, 'doctor must not receive pending draft count');
      assert.strictEqual(docStats.body.stats.recentLogs, 0);

      const techStats = await api('GET', '/api/stats', { token: tokens.technician });
      assert.strictEqual(techStats.status, 200);
      assert.strictEqual(techStats.body.stats.totalCases, 1, 'technician sees only requested cases');
      assert.strictEqual(techStats.body.stats.finalizedCases, 0);
    });

    await test('GET /api/images/:id blocks technicians and blocks doctors on unendorsed draft films', async () => {
      const tech = await api('GET', `/api/images/${finalImgId}`, { token: tokens.technician });
      assert.strictEqual(tech.status, 403);

      const docDraft = await api('GET', `/api/images/${draftImgId}`, { token: tokens.doctor });
      assert.strictEqual(docDraft.status, 403);

      const docFinal = await api('GET', `/api/images/${finalImgId}`, { token: tokens.doctor });
      assert.strictEqual(docFinal.status, 200);
    });

    await test('patient cannot bypass /availability guard with uppercase /AVAILABILITY', async () => {
      const res = await api('GET', '/api/cases/AVAILABILITY?from=2026-12-10&to=2026-12-12', { token: tokens.patient });
      assert.strictEqual(res.status, 403);
    });

    await test('patient ?q= cannot search redacted history, diagnosis, remarks, or Thinking', async () => {
      for (const secretWord of ['SECRET_CLINICAL_HISTORY_TOKEN', 'SECRET_RADIOLOGIST_REMARK', 'SECRET_THINKING_TOKEN', 'SECRET_FINAL_DIAGNOSIS']) {
        const res = await api('GET', `/api/cases?q=${encodeURIComponent(secretWord)}`, { token: tokens.patient });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.cases.length, 0, `patient search leaked hidden field: ${secretWord}`);
      }
    });

    await test('GET /api/share/:token strips AI provenance and radiologist remarks', async () => {
      const res = await api('GET', '/api/share/aud-share-tok-1');
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.case.remarks, undefined);
      const f = res.body.case.findings[0];
      assert.strictEqual(f.source, undefined);
      assert.strictEqual(f.confidence, undefined);
      assert.strictEqual(f.imageSupport, undefined);
      assert.strictEqual(f.bboxSource, undefined);
    });

    await test('finalizeCase rejects requested (no-film) cases and already-finalized cases', async () => {
      const reqCase = await api('POST', '/api/cases/CASE-AUD-REQ/finalize', { token: tokens.radiologist });
      assert.strictEqual(reqCase.status, 400);
      const already = await api('POST', '/api/cases/CASE-AUD-FINAL/finalize', { token: tokens.radiologist });
      assert.strictEqual(already.status, 400);
    });

    await test('GET /api/patients hides diagnosis/imageId from technicians and draft diagnoses from doctors', async () => {
      const techList = await api('GET', '/api/patients', { token: tokens.technician });
      assert.strictEqual(techList.status, 200);
      assert.strictEqual(techList.body.patients[0].lastDiagnosis, '');

      const techOne = await api('GET', '/api/patients/PT-AUD-1', { token: tokens.technician });
      assert.strictEqual(techOne.status, 200);
      for (const c of techOne.body.cases) {
        assert.strictEqual(c.diagnosis, '');
        assert.strictEqual(c.imageId, null);
      }

      const docList = await api('GET', '/api/patients?q=SECRET_DRAFT_DIAGNOSIS', { token: tokens.doctor });
      assert.strictEqual(docList.status, 200);
      assert.strictEqual(docList.body.patients.length, 0, 'doctor cannot discover patient via unendorsed draft diagnosis');
    });

    await test('non-string password and query params return clean responses (no 500)', async () => {
      const badLogin = await api('POST', '/api/auth/login', { body: { username: 'aud-admin', password: { $ne: '' } } });
      assert.strictEqual(badLogin.status, 400);

      const badAudit = await api('GET', '/api/audit-logs?q[]=foo&action[$ne]=LOGIN', { token: tokens.admin });
      assert.strictEqual(badAudit.status, 200);

      const badUsers = await api('GET', '/api/users?q[]=foo&role[$ne]=admin', { token: tokens.admin });
      assert.strictEqual(badUsers.status, 200);
    });

    await test('long TLD email (.hospital) accepted when creating users', async () => {
      assert.ok(accounts.admin.email.endsWith('.hospital'));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.stop();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
