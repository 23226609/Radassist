// controllers/caseController.js
// All case-related operations: list, create (upload + AI), read, update, delete.

const mongoose = require('mongoose');
const crypto = require('crypto');
const Case = require('../models/Case');
const Patient = require('../models/Patient');
const ApiError = require('../utils/ApiError');
const catchAsync = require('../utils/catchAsync');
const addAuditLog = require('../utils/auditLogger');
const { analyzeXray } = require('../utils/aiService');
const { prepareFilm } = require('../utils/dicom');
const { buildEditChanges } = require('../utils/editDiff');
const azureFindings = require('../utils/azureFindings');
const { reasonAboutHistory } = require('../utils/historyReasoning');
const { secondOpinion } = require('../utils/secondOpinion');
const { runAgent } = require('../utils/agent');
const { dedupeFindings, mergeTagBoxes } = require('../utils/findingsMerge');
const tagReport = require('../utils/tagReport');
const { bucket, downloadImage, deleteGridFile } = require('./_gridfs');
const { nameFieldsFrom } = require('../utils/patientName');
const { toPublicCase, statusFilter, publicStatus, clinicianEdited } = require('../utils/caseStatus');
const { upsertPatientFromCase, removeCaseRecord } = require('../utils/recordSync');
const { queueChartFindings } = require('../utils/chartFindings');
const xraySlots = require('../utils/xraySlots');
const { normalizeRole, isAdmin, isReferringDoctor, isTechnician, isPatient } = require('../utils/roles');
const { queueLaySummary } = require('../utils/laySummary');
const { enqueueSecondReader } = require('../utils/secondReaderJob');
const notes = require('../utils/notificationCentre');
const { parsePagination, pageMeta } = require('../utils/pagination');
const { detectCriticalFindings, extractFollowUp, buildClinicalContextFromPatient } = require('../utils/clinicalAutomation');

let requestRules;
function radiologyRequest() {
  if (!requestRules) {
    requestRules = import('../../shared/radiologyRequest.js').catch((err) => {
      requestRules = null;
      throw err;
    });
  }
  return requestRules;
}
const { OWNED } = Case;

function publicCaseOpts(req, doc) {
  const role = normalizeRole(req.user?.role);
  const finalized = publicStatus(doc?.status) === 'finalized';
  return {
    includeShareToken: role === 'radiologist' || role === 'admin',
    includeEditLog: (role === 'radiologist' || role === 'admin') && !finalized,
    stripProvenance: role === 'doctor' || finalized,
    hideFilm: role === 'technician',
    hideReasoning: role === 'doctor',
    patientView: role === 'patient',
  };
}

function pushEditLog(doc, entry) {
  const rows = Array.isArray(doc.editLog) ? doc.editLog : [];
  rows.push({ at: new Date(), ...entry });
  doc.editLog = rows.slice(-80);
}

function sanitizeFindings(findings) {
  return (Array.isArray(findings) ? findings : []).slice(0, 100).map((raw) => {
    const f = raw && typeof raw.toObject === 'function' ? raw.toObject() : { ...raw };
    if (f._id && !mongoose.Types.ObjectId.isValid(String(f._id))) delete f._id;
    if (String(f.id || '').startsWith('tmp-')) delete f.id;
    if (!Array.isArray(f.bbox) || f.bbox.length !== 4) f.bbox = [];
    return f;
  });
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
}

function tagKeyOf(value) {
  const key = String(value || '').trim();
  return /^[A-Za-z0-9_-]{1,24}$/.test(key) ? key : '';
}

// One sentence per tag, in the radiologist's order. A key is used once.
function sanitizeTags(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const key = tagKeyOf(raw?.key);
    const text = String(raw?.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!key || !text || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      text,
      abnormal: raw.abnormal !== false,
      manual: Boolean(raw.manual),
      kind: raw.kind === 'ctr' ? 'ctr' : '',
      boxDeclined: Boolean(raw.boxDeclined),
    });
    if (out.length >= 60) break;
  }
  return out;
}

function cleanView(value) {
  return ['PA', 'AP', 'AP supine', 'Lateral'].includes(value) ? value : '';
}

// The fields a film adds to its case: both spacing tags, which one was used, view and time.
function filmFields(film) {
  const fields = {};
  for (const key of ['pixelSpacingMm', 'imagerPixelSpacingMm', 'dicomPixelSpacingMm']) {
    if (Array.isArray(film[key]) && film[key].length === 2) fields[key] = film[key];
  }
  if (film.pixelSpacingSource) fields.pixelSpacingSource = film.pixelSpacingSource;
  for (const key of ['estimatedMagnification', 'distanceSourceToDetectorMm', 'distanceSourceToPatientMm', 'bodyPartThicknessMm']) {
    const n = Number(film[key]);
    if (n > 0) fields[key] = n;
  }
  if (film.view) fields.view = film.view;
  if (film.dicomViewPosition) fields.dicomViewPosition = String(film.dicomViewPosition).slice(0, 16);
  if (film.patientPosition) fields.patientPosition = String(film.patientPosition).slice(0, 16);
  if (film.projectionCues) fields.projectionCues = String(film.projectionCues).slice(0, 400);
  if (film.examinedAt) fields.examinedAt = film.examinedAt;
  return fields;
}

function sanitizeMeasurements(list) {
  const pct = (n) => Math.min(100, Math.max(0, Math.round((Number(n) || 0) * 100) / 100));
  return (list || [])
    .filter((m) => m && ['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(Number(m[k]))))
    .slice(0, 50)
    .map((m) => {
      const row = {
        x1: pct(m.x1),
        y1: pct(m.y1),
        x2: pct(m.x2),
        y2: pct(m.y2),
        text: String(m.text || '').trim().slice(0, 160),
        label: String(m.label || '').trim().slice(0, 80),
        kind: ['lesion', 'ctr-heart', 'ctr-thorax'].includes(m.kind) ? m.kind : 'lesion',
        tagKey: tagKeyOf(m.tagKey),
        dxPx: numberOrNull(m.dxPx),
        dyPx: numberOrNull(m.dyPx),
        lengthPx: numberOrNull(m.lengthPx),
        lengthMm: numberOrNull(m.lengthMm),
        bodyLengthMm: numberOrNull(m.bodyLengthMm),
        magnification: numberOrNull(m.magnification),
        magnificationSource: ['PixelSpacing', 'EstimatedRadiographicMagnificationFactor', 'MidPlane', 'SupportPlane', 'HkPaStandard'].includes(m.magnificationSource) ? m.magnificationSource : '',
        spacingTag: ['ImagerPixelSpacing', 'PixelSpacing'].includes(m.spacingTag) ? m.spacingTag : '',
      };
      if (m._id && !String(m._id).startsWith('tmp-')) row._id = m._id;
      return row;
    });
}

function notifyQuiet(work) {
  Promise.resolve(work).catch((err) => console.error('[notifications]', err.message));
}

const UPLOAD_DIR = process.env.UPLOAD_DIR || require('os').tmpdir();
const path = require('path');
const fs = require('fs');

function escapeRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Generate a short readable id like CASE-26H8K2-3F8A
function newCaseId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `CASE-${stamp}-${rand}`;
}

const asQueryString = (v) => (typeof v === 'string' ? v.trim() : '');
const STAFF_SORT_FIELDS = new Set(['createdAt', 'updatedAt', 'registeredAt', 'scheduledAt', 'finalizedAt', 'caseId', 'patientId', 'patientName', 'status', 'diagnosis', 'urgent']);
const PATIENT_SORT_FIELDS = new Set(['createdAt', 'finalizedAt', 'examinedAt', 'caseId', 'view']);

// ---------------------------------------------------------------------------
// Read endpoints
// ---------------------------------------------------------------------------

exports.listCases = catchAsync(async (req, res) => {
  const status = asQueryString(req.query.status);
  const patientId = asQueryString(req.query.patientId);
  const q = asQueryString(req.query.q);
  const rawSortBy = asQueryString(req.query.sortBy) || 'createdAt';
  const sortDir = asQueryString(req.query.sortDir) || 'desc';
  const filter = { ...OWNED };

  if (status) {
    const statusMatch = statusFilter(status);
    if (statusMatch) filter.status = statusMatch;
  }
  if (patientId) filter.patientId = new RegExp(escapeRegex(patientId), 'i');
  if (isReferringDoctor(req.user)) {
    const allowed = ['finalized', 'requested'];
    if (!filter.status) {
      filter.status = { $in: allowed };
    } else if (typeof filter.status === 'string') {
      if (!allowed.includes(publicStatus(filter.status))) filter.status = '__none__';
    } else if (Array.isArray(filter.status.$in)) {
      const kept = filter.status.$in.filter((s) => allowed.includes(publicStatus(s)));
      filter.status = kept.length ? { $in: kept } : '__none__';
    } else {
      filter.status = '__none__';
    }
  } else if (isTechnician(req.user)) {
    filter.status = 'requested';
  } else if (!isAdmin(req.user) && !isPatient(req.user)) {
    // Radiologists only see imaged studies on their worklist, not un-imaged requests.
    const allowed = ['pending', 'pending_approve', 'finalized'];
    if (!filter.status) {
      filter.status = { $in: allowed };
    } else if (typeof filter.status === 'string') {
      if (!allowed.includes(publicStatus(filter.status))) filter.status = '__none__';
    } else if (Array.isArray(filter.status.$in)) {
      const kept = filter.status.$in.filter((s) => allowed.includes(publicStatus(s)));
      filter.status = kept.length ? { $in: kept } : '__none__';
    } else {
      filter.status = '__none__';
    }
  }
  const patientUser = isPatient(req.user);
  // A patient sees their own endorsed cases only. Set last so nothing in the query string can widen it.
  const patientScope = () => {
    filter.patientId = String(req.user.patientId || '').trim() || '__none__';
    filter.status = 'finalized';
  };
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    // Patients may only search fields they are allowed to see, never hidden remarks/Thinking/history/diagnosis.
    filter.$or = patientUser
      ? [
          { caseId: re },
          { patientName: re },
          { firstName: re },
          { middleName: re },
          { lastName: re },
          { view: re },
        ]
      : [
          { caseId: re },
          { patientId: re },
          { patientName: re },
          { firstName: re },
          { middleName: re },
          { lastName: re },
          { createdByName: re },
          { diagnosis: re },
          { reportText: re },
          { history: re },
        ];
  }

  if (patientUser) patientScope();

  const allowedSorts = patientUser ? PATIENT_SORT_FIELDS : STAFF_SORT_FIELDS;
  const sortBy = allowedSorts.has(rawSortBy) ? rawSortBy : 'createdAt';
  const pag = parsePagination(req.query);

  // Cosmos DB can't sort by indexed fields the index doesn't cover reliably;
  // do an in-memory sort to be safe across all fields.
  const docs = await Case.find(filter).lean();
  const dir = sortDir === 'asc' ? 1 : -1;
  docs.sort((a, b) => {
    const av = a[sortBy];
    const bv = b[sortBy];
    if (av === bv) return 0;
    if (av === undefined || av === null) return 1;
    if (bv === undefined || bv === null) return -1;
    if (av instanceof Date || bv instanceof Date) {
      return (new Date(av).getTime() - new Date(bv).getTime()) * dir;
    }
    return String(av).localeCompare(String(bv)) * dir;
  });

  const total = docs.length;
  const windowDocs = pag.enabled ? docs.slice(pag.skip, pag.skip + pag.limit) : docs;
  const items = windowDocs.map((c) => toPublicCase(c, publicCaseOpts(req, c)));

  res.json({ success: true, total, ...pageMeta(total, pag), cases: items });
});

exports.getCase = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const raw = typeof c.toObject === 'function' ? c.toObject() : c;
  const visibleStatus = publicStatus(raw.status);
  if (isReferringDoctor(req.user) && visibleStatus !== 'finalized' && visibleStatus !== 'requested') {
    return next(ApiError.forbidden('Doctors can only open endorsed reports and their X-ray requests.'));
  }
  if (isTechnician(req.user) && visibleStatus !== 'requested') {
    return next(ApiError.forbidden('Technicians can only open requested cases.'));
  }
  // Another patient's case, and an own case that is not endorsed yet, look the same as one that does not exist.
  if (isPatient(req.user)
    && (!req.user.patientId || raw.patientId !== req.user.patientId || visibleStatus !== 'finalized')) {
    return next(ApiError.notFound(`Case ${req.params.id} not found`));
  }
  const pub = toPublicCase(raw, publicCaseOpts(req, raw));
  if (!isPatient(req.user) && raw.patientId) {
    const h = String(raw.history || '').trim();
    if (!h || /^(?:not recorded|chest\s*x-?ray|cxr)$/i.test(h)) {
      const patient = await Patient.findOne({ patientId: raw.patientId }).lean();
      const ctx = buildClinicalContextFromPatient(patient);
      if (ctx) pub.clinicalContext = ctx;
    }
  }
  res.json({ success: true, case: pub });
});

// ---------------------------------------------------------------------------
// Create (upload + AI analyze)
// ---------------------------------------------------------------------------

exports.createCase = catchAsync(async (req, res, next) => {
  if (!req.file) return next(ApiError.badRequest('Please upload an X-Ray image.'));
  const { patientId, age, sex, history } = req.body || {};
  if (!patientId) return next(ApiError.badRequest('patientId is required.'));
  const names = nameFieldsFrom(req.body || {});
  if (!names.firstName || !names.lastName) {
    return next(ApiError.badRequest('First name and last name are required.'));
  }

  const sexValue = ['Female', 'Male', 'Other'].includes(sex) ? sex : '';
  const userId = req.user.userId;
  const userName = req.user.name;
  const requestCaseId = String(req.body.requestCaseId || '').trim();

  // Validate open request and check-in BEFORE uploading the film to GridFS so
  // rejected requests never leave orphaned images behind.
  let open = null;
  if (requestCaseId) {
    open = await Case.findOne({ caseId: requestCaseId, status: 'requested' });
    if (!open) return next(ApiError.badRequest('That X-ray request is not open.'));
    const { arrivalComplete } = await radiologyRequest();
    if (!arrivalComplete(open.arrival)) {
      return next(ApiError.badRequest('Check the patient in before registering the film.'));
    }
  }

  let film;
  try {
    film = prepareFilm(req.file);
  } catch (err) {
    return next(ApiError.badRequest(err.message || 'Could not read that DICOM file.'));
  }

  const up = bucket().openUploadStream(film.filename, {
    contentType: film.contentType,
    metadata: { patientId, uploader: req.user.userId, sourceFilename: req.file.originalname },
  });
  await new Promise((resolve, reject) => {
    up.end(film.buffer, (err) => (err ? reject(err) : resolve()));
  });
  const imageId = up.id;

  if (requestCaseId) {
    let tmpPath = '';
    try {
      const filmMeta = filmFields(film);
      const patch = {
        ...filmMeta,
        imageId,
        registeredAt: new Date(),
        imageFilename: film.filename,
        imageContentType: film.contentType,
        imageSize: film.size,
        createdBy: userId,
        createdByName: userName,
        status: 'pending',
        analysisState: 'running',
        diagnosis: 'Generating report…',
      };
      if (history) patch.history = history;
      tmpPath = await writeAnalysisFile(patch, film.buffer);
      const claimed = await Case.findOneAndUpdate(
        { caseId: requestCaseId, status: 'requested' },
        { $set: patch },
        { new: true }
      );
      if (!claimed) {
        await fs.promises.unlink(tmpPath).catch(() => {});
        await deleteGridFile(imageId);
        return next(ApiError.badRequest('That X-ray request is no longer open.'));
      }
      await addAuditLog(userId, 'CASE_CREATED', `Registered film for request ${claimed.caseId}`, claimed.caseId, null, 'pending');
      notifyQuiet(notes.onFilmRegistered(claimed.caseId));
      enqueueAnalysis(claimed, userId, tmpPath);
      return res.status(201).json({
        success: true,
        analysing: true,
        case: toPublicCase(claimed, publicCaseOpts(req, claimed)),
      });
    } catch (err) {
      if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
      await deleteGridFile(imageId);
      await restoreOpenRequest(requestCaseId);
      return next(ApiError.badRequest(err.message || 'The film was not saved. The request is still open.'));
    }
  }

  const caseId = newCaseId();

  let doc;
  let tmpPath = '';
  try {
    await upsertPatientFromCase({
      patientId,
      firstName: names.firstName,
      middleName: names.middleName,
      lastName: names.lastName,
      patientName: names.name,
      age: age || '',
      sex: sexValue,
      history: history || '',
    });

    doc = await Case.create({
      caseId,
      patientId,
      firstName: names.firstName,
      middleName: names.middleName,
      lastName: names.lastName,
      patientName: names.name,
      age: age || '',
      sex: sexValue,
      history: history || '',
      diagnosis: 'Generating report…',
      diagnosisSource: '',
      reportText: '',
      findings: [],
      status: 'pending',
      analysisState: 'running',
      editLog: [],
      createdBy: userId,
      createdByName: userName,
      registeredAt: new Date(),
      ...filmFields(film),
      imageId,
      imageFilename: film.filename,
      imageContentType: film.contentType,
      imageSize: film.size,
      aiProvider: '',
      aiModel: '',
    });
    tmpPath = await writeAnalysisFile(doc, film.buffer);
  } catch (err) {
    if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
    if (!doc) await deleteGridFile(imageId);
    throw err;
  }

  await addAuditLog(
    userId,
    'CASE_CREATED',
    `Created case ${caseId} for ${patientId}`,
    caseId,
    null,
    'pending'
  );
  notifyQuiet(notes.onFilmRegistered(caseId));
  enqueueAnalysis(doc, userId, tmpPath);

  res.status(201).json({
    success: true,
    analysing: true,
    case: toPublicCase(doc, publicCaseOpts(req, doc)),
  });
});

function markGenerating(doc) {
  doc.status = 'pending';
  doc.analysisState = 'running';
  doc.diagnosis = 'Generating report…';
}

async function writeAnalysisFile(doc, fileBuffer) {
  const ext = path.extname(doc.imageFilename || '') || '.jpg';
  const tmpPath = path.join(UPLOAD_DIR, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);
  await fs.promises.writeFile(tmpPath, fileBuffer);
  return tmpPath;
}

function enqueueAnalysis(doc, userId, tmpPath) {
  const caseId = doc.caseId;
  const patientId = doc.patientId;
  const age = doc.age;
  const sex = doc.sex;
  const history = doc.history;
  const aiModel = process.env.AI_MODEL_PATH || 'CURV-mlx';
  setImmediate(() => {
    finishAnalysis({ caseId, tmpPath, patientId, age, sex, history, userId, aiModel })
      .catch((err) => console.error('[createCase] background analysis failed:', err));
  });
}

async function restoreOpenRequest(requestCaseId) {
  await Case.updateOne({ caseId: requestCaseId }, {
    $set: {
      status: 'requested',
      analysisState: 'none',
      diagnosis: 'Chest X-ray requested',
      diagnosisSource: '',
      reportText: '',
      findings: [],
      findingTags: [],
      comment: '',
      measurements: [],
      imageId: null,
      imageFilename: '',
      imageContentType: '',
      imageSize: 0,
      registeredAt: null,
    },
    $unset: {
      pixelSpacingMm: '', imagerPixelSpacingMm: '', dicomPixelSpacingMm: '', pixelSpacingSource: '',
      estimatedMagnification: '', distanceSourceToDetectorMm: '', distanceSourceToPatientMm: '', bodyPartThicknessMm: '',
      dicomViewPosition: '', patientPosition: '', projectionCues: '',
      view: '', examinedAt: '',
    },
  });
}

async function queueAnalysis(doc, userId, fileBuffer) {
  markGenerating(doc);
  const tmpPath = await writeAnalysisFile(doc, fileBuffer);
  try {
    await doc.save();
  } catch (err) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  }
  enqueueAnalysis(doc, userId, tmpPath);
}

exports.availability = catchAsync(async (req, res, next) => {
  const from = String(req.query.from || '');
  const to = String(req.query.to || from);
  let days;
  try {
    days = await xraySlots.availability(from, to);
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }
  res.json({
    success: true,
    slotCapacity: xraySlots.SLOT_CAPACITY,
    dailyQuota: xraySlots.DAILY_QUOTA,
    slotMinutes: xraySlots.SLOT_MINUTES,
    days,
  });
});

exports.requestExam = catchAsync(async (req, res, next) => {
  const patientId = String(req.body?.patientId || '').trim();
  if (!patientId) return next(ApiError.badRequest('patientId is required.'));
  const patient = await Patient.findOne({ patientId });
  if (!patient) return next(ApiError.badRequest('Register the patient before requesting an X-ray.'));
  const open = await Case.findOne({ ...OWNED, patientId, status: 'requested' });
  if (open) return next(ApiError.badRequest('This patient already has an open X-ray request.'));
  let day = String(req.body?.day || '').trim();
  let time = String(req.body?.time || '').trim();
  if (!day && req.body?.scheduledAt) {
    const booked = new Date(req.body.scheduledAt);
    if (Number.isNaN(booked.getTime())) return next(ApiError.badRequest('Choose a valid day on the calendar.'));
    ({ day, time } = xraySlots.localParts(booked));
  }
  if (!day || !time) return next(ApiError.badRequest('Choose a day and a time for the X-ray.'));
  const urgent = req.body?.urgent === true || req.body?.urgent === 'true';
  const reason = String(req.body?.clinicalReason || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!reason) return next(ApiError.badRequest('Enter the clinical reason for this X-ray.'));
  const problem = await xraySlots.slotProblem(day, time, new Date(), { urgent });
  if (problem) return next(ApiError.badRequest(problem));
  const scheduledAt = xraySlots.slotInstant(day, time);
  const { arrangementFor } = await radiologyRequest();
  const already = await Case.countDocuments({ status: 'requested', scheduledAt });
  const plan = arrangementFor(already, urgent);

  // 7-day duplicate X-ray check (radiation safety screening).
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const recentExam = await Case.findOne({
    ...OWNED,
    patientId,
    status: { $ne: 'requested' },
    $or: [
      { examinedAt: { $gte: sevenDaysAgo } },
      { createdAt: { $gte: sevenDaysAgo } },
    ],
  })
    .sort({ examinedAt: -1, createdAt: -1 })
    .select('caseId view examinedAt createdAt')
    .lean();
  const recentExamWarning = recentExam
    ? {
        caseId: recentExam.caseId,
        view: recentExam.view || '',
        date: (recentExam.examinedAt || recentExam.createdAt || '').toString(),
        message: `Patient already had a chest X-ray (${recentExam.caseId}) within the last 7 days.`,
      }
    : null;

  const doc = await Case.create({
    caseId: newCaseId(),
    patientId,
    firstName: patient.firstName || '',
    middleName: patient.middleName || '',
    lastName: patient.lastName || '',
    patientName: patient.name || '',
    age: patient.age || '',
    sex: patient.sex || '',
    history: reason,
    clinicalReason: reason,
    examination: plan.examination,
    bodyPart: plan.bodyPart,
    equipment: plan.equipment,
    examRoom: plan.examRoom,
    assignedStaff: plan.assignedStaff,
    preparation: plan.preparation,
    diagnosis: 'Chest X-ray requested',
    status: 'requested',
    analysisState: 'none',
    reportText: '',
    findings: [],
    editLog: [],
    urgent,
    scheduledAt,
    requestedBy: req.user.userId,
    requestedByName: req.user.name,
    createdBy: req.user.userId,
    createdByName: req.user.name,
  });
  const lost = await xraySlots.overbooked(doc.caseId, day, time);
  if (lost) {
    await Case.deleteOne({ _id: doc._id });
    return next(new ApiError(409, lost));
  }
  await addAuditLog(req.user.userId, 'CASE_CREATED', `Requested chest X-ray ${doc.caseId} for ${patientId} on ${day} ${time} in ${doc.examRoom}`, doc.caseId, null, 'requested');
  res.status(201).json({
    success: true,
    case: toPublicCase(doc, publicCaseOpts(req, doc)),
    ...(recentExamWarning ? { recentExamWarning } : {}),
  });
});

// The radiographer confirms identity, number, request, body part and the appointment
// before the film can be registered. The request itself is not changed.
exports.confirmArrival = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status !== 'requested') return next(ApiError.badRequest('Only an open request can be checked in.'));
  const { ARRIVAL_CHECKS } = await radiologyRequest();
  const body = req.body || {};
  const checks = {};
  for (const item of ARRIVAL_CHECKS) {
    if (body[item.key] !== true) {
      return next(ApiError.badRequest(`Confirm the ${item.label.toLowerCase()} before check-in.`));
    }
    checks[item.key] = true;
  }
  c.arrival = { ...checks, at: new Date(), byName: req.user.name || '' };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Checked in ${c.patientId} for ${c.caseId}`, c.caseId, null, 'requested');
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// GET /api/cases/handover-summary
exports.handoverSummary = catchAsync(async (req, res) => {
  const [pendingCases, urgentCases, followUpCases, requestedCases] = await Promise.all([
    Case.find({ ...OWNED, status: 'pending_approve' })
      .sort({ urgent: -1, createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName diagnosis urgent createdAt')
      .lean(),
    Case.find({ ...OWNED, status: { $ne: 'finalized' }, urgent: true })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName status diagnosis createdAt')
      .lean(),
    Case.find({ ...OWNED, status: 'finalized', 'followUp.recommended': true, 'followUp.status': 'pending' })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .select('caseId patientId patientName followUp finalizedAt')
      .lean(),
    Case.find({ ...OWNED, status: 'requested' })
      .sort({ scheduledAt: 1 })
      .limit(20)
      .select('caseId patientId patientName scheduledAt urgent')
      .lean(),
  ]);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    counts: {
      pendingEndorsement: pendingCases.length,
      urgentOpen: urgentCases.length,
      pendingFollowUp: followUpCases.length,
      requestedOpen: requestedCases.length,
    },
    pendingCases,
    urgentCases,
    followUpCases,
    requestedCases,
  });
});

// POST /api/cases/sla-check
exports.runSlaCheck = catchAsync(async (req, res) => {
  const mins = req.body?.thresholdMinutes;
  const sent = await notes.checkUrgentSlaReminders(mins);
  res.json({ success: true, count: sent.length });
});

// POST /api/cases/:id/follow-up
exports.updateFollowUp = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const status = String(req.body?.status || '').trim();
  if (!['pending', 'scheduled', 'dismissed'].includes(status)) {
    return next(ApiError.badRequest('status must be pending, scheduled, or dismissed.'));
  }
  c.followUp = {
    ...(c.followUp || {}),
    recommended: true,
    status,
    updatedBy: req.user.userId,
    updatedAt: new Date(),
  };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Marked follow-up ${status} for ${c.caseId}`, c.caseId);
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// POST /api/cases/:id/classify-tags
// Uses Azure OpenAI to classify finding sentences as normal or abnormal
// (with local denial-rule safeguard and fallback).
exports.classifyTags = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const requested = Array.isArray(req.body?.sentences)
    ? req.body.sentences.map((s) => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    : null;
  const sentences = requested || plainTags(c.findingTags).map((t) => t.text).filter(Boolean);
  if (!sentences.length) {
    return res.json({ success: true, ai: false, labels: [] });
  }

  let labels = [];
  let ai = false;
  if (azureFindings.isConfigured()) {
    try {
      labels = await azureFindings.classifySentences(sentences, tagReport.isNormalSentence);
      ai = true;
    } catch (err) {
      console.warn('[classifyTags] Azure classification failed, using local fallback:', err.message);
    }
  }
  if (!labels.length) {
    labels = await Promise.all(
      sentences.map(async (text) => ({
        text,
        abnormal: !(await tagReport.isNormalSentence(text)),
        source: 'local',
      }))
    );
  }

  res.json({ success: true, ai, labels });
});

exports.analyzeCase = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status === 'finalized') {
    return next(ApiError.badRequest('This case is finalized and cannot be analysed again.'));
  }
  const runningFor = c.updatedAt ? Date.now() - new Date(c.updatedAt).getTime() : 0;
  if (c.analysisState === 'running' && runningFor < 3 * 60 * 1000) {
    return res.json({ success: true, analysing: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
  }
  if (!c.imageId) return next(ApiError.badRequest('This case has no X-ray image.'));

  // Answer before reading the film. A 10 MB GridFS download was holding this
  // request open, so Re-run AI looked like it did nothing.
  // Atomic claim prevents two concurrent clicks from spawning duplicate runs.
  const staleBefore = new Date(Date.now() - 3 * 60 * 1000);
  const claimed = await Case.findOneAndUpdate(
    {
      _id: c._id,
      status: { $ne: 'finalized' },
      $or: [
        { analysisState: { $ne: 'running' } },
        { updatedAt: { $lt: staleBefore } },
      ],
    },
    {
      $set: {
        status: 'pending',
        analysisState: 'running',
        boxesState: '',
        findings: [],
        findingTags: [],
        comment: '',
        measurements: [],
        diagnosis: 'Generating report…',
      },
    },
    { new: true }
  );
  if (!claimed) {
    return res.json({ success: true, analysing: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
  }

  const caseId = claimed.caseId;
  const imageId = claimed.imageId;
  const imageFilename = claimed.imageFilename;
  const patientId = claimed.patientId;
  const age = claimed.age;
  const sex = claimed.sex;
  const history = claimed.history;
  const userId = req.user.userId;
  const aiModel = process.env.AI_MODEL_PATH || 'CURV-mlx';

  res.json({
    success: true,
    analysing: true,
    case: toPublicCase(claimed, publicCaseOpts(req, claimed)),
  });

  setImmediate(() => {
    runStoredAnalysis({
      caseId,
      imageId,
      imageFilename,
      patientId,
      age,
      sex,
      history,
      userId,
      aiModel,
    }).catch((err) => console.error('[analyzeCase] background analysis failed:', err));
  });
});

async function runStoredAnalysis({ caseId, imageId, imageFilename, patientId, age, sex, history, userId, aiModel }) {
  let tmpPath = '';
  try {
    const image = await downloadImage(imageId);
    if (!image?.buffer) throw new Error('Could not load the stored X-ray.');
    const ext = path.extname(imageFilename || '') || '.png';
    tmpPath = path.join(UPLOAD_DIR, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);
    await fs.promises.writeFile(tmpPath, image.buffer);
    await finishAnalysis({
      caseId,
      tmpPath,
      patientId,
      age,
      sex,
      history,
      userId,
      aiModel,
    });
  } catch (err) {
    console.error('[analyzeCase] could not start from the stored film:', err.message);
    if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
    await Case.updateOne(
      { caseId, status: { $ne: 'finalized' } },
      {
        $set: {
          reportText: `[AI analysis unavailable: ${err.message}]\n\nA clinician should review the uploaded image and complete this report.`,
          diagnosis: 'Report needs a manual draft',
          status: 'pending_approve',
          analysisState: 'done',
        },
      }
    ).catch((err2) => console.error('[analyzeCase] could not clear the stuck run:', err2.message));
  }
}

function mapAiFindings(aiFindings, reportText) {
  return (aiFindings || []).map((f, idx) => {
    const mapped = {
      id: f.id || `ai-${idx}`,
      label: f.label || 'AI finding',
      confidence: typeof f.confidence === 'number' ? f.confidence : 0.5,
      bbox: Array.isArray(f.bbox) && f.bbox.length === 4 ? f.bbox : [10, 10, 20, 20],
      location: f.location || '',
      size: f.size || '',
      pattern: f.pattern || 'Other',
      sentence: f.sentence || (reportText ? reportText.slice(0, 240) : ''),
      status: f.status || 'pending',
      source: f.source || 'AI',
    };
    if (f._id && mongoose.Types.ObjectId.isValid(String(f._id))) {
      mapped._id = f._id;
    }
    return mapped;
  });
}

async function finishAnalysis({ caseId, tmpPath, patientId, age, sex, history, userId, aiModel }) {
  let reportText = '';
  let aiFindings = [];
  let aiError = null;
  try {
    const aiResult = await analyzeXray({
      imagePath: tmpPath,
      patientId,
      age,
      sex,
      history,
    });
    reportText = aiResult.report || aiResult.reportText || '';
    aiFindings = Array.isArray(aiResult.findings) ? aiResult.findings : [];
    await addAuditLog(userId, 'AI_ANALYZED', `Middleware analysed X-ray for ${patientId} (${aiFindings.length} findings)`, caseId);
  } catch (err) {
    aiError = err.message;
    console.warn('AI middleware call failed:', err.message);
    reportText = `[AI analysis unavailable: ${err.message}]\n\nA clinician should review the uploaded image and complete this report.`;
  } finally {
    if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
  }

  const c = await Case.findOne({ caseId });
  if (!c || c.status === 'finalized') return;

  // One tag per FINDINGS sentence and the COMMENT line. Thinking stays inside the
  // stored text, out of the list.
  let tags = [];
  let comment = '';
  if (!aiError && reportText.trim()) {
    try {
      const derived = await tagReport.derive(reportText);
      if (derived.findingTags.length || derived.comment) {
        tags = derived.findingTags;
        comment = derived.comment;
        reportText = await tagReport.assemble({ view: c.view, tags, comment, previousReportText: reportText, remarks: '' });
      }
    } catch (err) {
      console.warn('[finishAnalysis] could not split the draft into sentences:', err.message);
    }
  }

  let findings = dedupeFindings(mapAiFindings(aiFindings, reportText));
  let diagnosis = azureFindings.pickDiagnosis('', [], reportText) || (aiError ? 'Report needs a manual draft' : 'AI report');

  // Store the CURV draft before any slower labelling step. The model log
  // already says OK at this point; leaving analysisState running made the
  // work list stay on Generating.
  const wantBoxes = !aiError && Boolean((reportText || '').trim()) && azureFindings.isConfigured();
  c.reportText = reportText;
  c.findingTags = tags;
  c.comment = comment;
  c.findings = findings;
  c.diagnosis = diagnosis;
  c.diagnosisSource = 'local';
  c.status = 'pending_approve';
  c.analysisState = 'done';
  c.boxesState = wantBoxes ? 'running' : '';
  c.aiProvider = aiError ? '' : 'mlx_vlm';
  c.aiModel = aiError ? '' : aiModel;
  pushEditLog(c, {
    userId: userId || 'system',
    userName: 'CURV',
    kind: 'ai',
    summary: aiError
      ? `AI unavailable (${aiError}). Radiologist can complete the report by hand.`
      : 'AI generated draft report.',
  });
  try {
    await c.save();
  } catch (err) {
    console.error('[finishAnalysis] could not store the draft:', err.message);
    c.findings = [];
    c.findingTags = [];
    c.comment = '';
    c.diagnosis = 'Report needs a manual draft';
    c.reportText = reportText || `The draft could not be stored: ${err.message}`;
    c.status = 'pending_approve';
    c.analysisState = 'done';
    c.boxesState = '';
    await c.save().catch((err2) => console.error('[finishAnalysis] fallback save failed:', err2.message));
    notifyQuiet(notes.onDraftReady(c.caseId));
    if (c.imageId) enqueueSecondReader(c.caseId, userId);
    return;
  }

  // The worklist now says Pending. The Second Reader starts on its own from the film and the chart.
  notifyQuiet(notes.onDraftReady(c.caseId));
  if (!wantBoxes) {
    const crit = detectCriticalFindings(tags);
    if (crit.urgent && !c.urgent) {
      await Case.updateOne({ caseId: c.caseId }, { $set: { urgent: true } });
      notifyQuiet(notes.onUrgent(c.caseId));
    }
  }
  if (c.imageId) enqueueSecondReader(c.caseId, userId);
  if (wantBoxes) await placeFilmBoxes(c, userId);
}

// Azure classifies each sentence normal/abnormal, then places one box for each
// abnormal sentence tag. The report text and diagnosis stay as CURV produced them.
async function placeFilmBoxes(c, userId) {
  const { caseId, reportText } = c;
  let tags = plainTags(c.findingTags);
  let tagsReclassified = false;
  if (tags.length) {
    try {
      const labeled = await azureFindings.classifySentences(
        tags.map((t) => t.text),
        tagReport.isNormalSentence
      );
      if (Array.isArray(labeled) && labeled.length === tags.length) {
        tags = tags.map((t, i) => ({ ...t, abnormal: Boolean(labeled[i]?.abnormal) }));
        tagsReclassified = true;
      }
    } catch (err) {
      console.warn('[placeFilmBoxes] Azure sentence classification skipped:', err.message);
    }
  }
  let boxes = [];
  let failed = false;
  try {
    const image = await downloadImage(c.imageId);
    boxes = (await azureFindings.placeTagBoxes(tags, image)).boxes || [];
  } catch (err) {
    failed = true;
    console.warn('[placeFilmBoxes] Azure boxes skipped:', err.message);
  }
  const fresh = await Case.findOne({ caseId });
  if (!fresh) return;
  const stale = fresh.status === 'finalized' || fresh.reportText !== reportText;
  const patch = { boxesState: failed ? 'failed' : 'done' };
  if (!stale && tagsReclassified) patch.findingTags = tags;
  const crit = detectCriticalFindings(tags);
  const autoEscalated = !stale && crit.urgent && !fresh.urgent;
  if (autoEscalated) patch.urgent = true;
  if (boxes.length && !stale) patch.findings = mergeTagBoxes(fresh.findings, tags, boxes);
  // Targeted update, so a Second Reader answer saved while boxes were being placed is kept.
  await Case.updateOne({ caseId }, { $set: patch });
  if (autoEscalated) {
    notifyQuiet(notes.onUrgent(caseId));
    await addAuditLog(userId, 'CASE_UPDATED', `Auto-escalated ${caseId} to URGENT (${crit.reasons.join(', ')})`, caseId);
  }
  if (boxes.length && !stale) {
    await addAuditLog(userId, 'CASE_UPDATED', `Azure AI placed ${boxes.length} film boxes for ${caseId}`, caseId);
  }
}

function plainTags(list) {
  return (Array.isArray(list) ? list : []).map((t) => (t && typeof t.toObject === 'function' ? t.toObject() : { ...t }));
}

// ---------------------------------------------------------------------------
// Update (edit findings / save draft / finalize / delete)
// ---------------------------------------------------------------------------

// Locate a case by human-readable `caseId` (CASE-...) or Mongo ObjectId.
// UUID `_id` documents from the old FastAPI writer have no `caseId` and
// cannot be saved through Mongoose, so they are treated as not found.
async function findCaseByAnyId(id) {
  const sid = String(id || "").trim();
  if (!sid) return null;
  let c = await Case.findOne({ caseId: sid });
  if (c) return c;
  // Missing CASE-* ids are gone from Mongo; skip ObjectId / raw _id
  // lookups so deleted-case polls do not burn Cosmos RUs.
  if (/^CASE-/i.test(sid)) return null;
  if (mongoose.Types.ObjectId.isValid(sid)) {
    try {
      c = await Case.findById(sid);
      if (c && c.caseId) return c;
    } catch { /* UUID-shaped values can look valid to isValid() */ }
  }
  try {
    const raw = await mongoose.connection.db.collection("cases").findOne({ _id: sid });
    if (!raw || !raw.caseId) return null;
    return Case.hydrate(raw);
  } catch {
    return null;
  }
}

exports.updateCase = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const oldStatus = c.status;
  const prevSnapshot = {
    findingTags: plainTags(c.findingTags),
    reportText: c.reportText,
    remarks: c.remarks,
    findings: (c.findings || []).map((row) => (row.toObject ? row.toObject() : { ...row })),
    measurements: (c.measurements || []).map((row) => (row.toObject ? row.toObject() : { ...row })),
  };
  const wasUrgent = Boolean(c.urgent);
  const { diagnosis, reportText, findings, remarks, urgent, measurements, findingTags, comment, view } = req.body || {};
  const tagged = Array.isArray(findingTags);
  if (c.analysisState === 'running' && (diagnosis !== undefined || reportText !== undefined || Array.isArray(findings) || tagged)) {
    return next(ApiError.badRequest('The report is still generating.'));
  }
  // A finalized report is locked. Clinicians can still leave remarks and
  // toggle urgency, but those notes must not rewrite the stored report.
  if (urgent !== undefined) c.urgent = Boolean(urgent);
  if (c.status === 'finalized') {
    if (remarks !== undefined) c.remarks = remarks;
  } else {
    if (diagnosis !== undefined) c.diagnosis = diagnosis;
    if (reportText !== undefined) c.reportText = reportText;
    if (remarks !== undefined) c.remarks = remarks;
    if (Array.isArray(findings)) c.findings = sanitizeFindings(findings);
    if (Array.isArray(measurements)) c.measurements = sanitizeMeasurements(measurements);
    if (view !== undefined) c.view = cleanView(view);
    if (tagged) {
      c.findingTags = sanitizeTags(findingTags);
      if (comment !== undefined) c.comment = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    } else if (comment !== undefined) {
      c.comment = String(comment || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    }
    if (tagged || comment !== undefined || view !== undefined) {
      // The stored report is always what the tags say, so the referring doctor,
      // the share link and both downloads match what the radiologist sees.
      if (tagged || c.findingTags.length || c.comment) {
        c.reportText = await tagReport.assemble({
          view: c.view,
          tags: c.findingTags,
          comment: c.comment,
          previousReportText: c.reportText,
          remarks: c.remarks,
        });
      }
    }
    const diff = buildEditChanges(prevSnapshot, {
      findingTags: plainTags(c.findingTags),
      reportText: c.reportText,
      remarks: c.remarks,
      findings: (c.findings || []).map((row) => (row.toObject ? row.toObject() : { ...row })),
      measurements: (c.measurements || []).map((row) => (row.toObject ? row.toObject() : { ...row })),
    });
    if (diff.changes.length) {
      pushEditLog(c, {
        userId: req.user.userId,
        userName: req.user.name,
        kind: 'manual',
        summary: diff.summary,
        changes: diff.changes,
      });
    }
  }

  await c.save();
  if (!wasUrgent && c.urgent) notifyQuiet(notes.onUrgent(c.caseId));

  if (oldStatus !== c.status) {
    await addAuditLog(req.user.userId, 'CASE_UPDATED', `Status ${oldStatus} -> ${c.status}`, c.caseId, oldStatus, c.status);
  } else {
    await addAuditLog(req.user.userId, 'CASE_UPDATED', `Edited case ${c.caseId || c._id}`, c.caseId || String(c._id));
  }

  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// GET /api/cases/handover-summary
exports.handoverSummary = catchAsync(async (req, res) => {
  const [pendingCases, urgentCases, followUpCases, requestedCases] = await Promise.all([
    Case.find({ ...OWNED, status: 'pending_approve' })
      .sort({ urgent: -1, createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName diagnosis urgent createdAt')
      .lean(),
    Case.find({ ...OWNED, status: { $ne: 'finalized' }, urgent: true })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName status diagnosis createdAt')
      .lean(),
    Case.find({ ...OWNED, status: 'finalized', 'followUp.recommended': true, 'followUp.status': 'pending' })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .select('caseId patientId patientName followUp finalizedAt')
      .lean(),
    Case.find({ ...OWNED, status: 'requested' })
      .sort({ scheduledAt: 1 })
      .limit(20)
      .select('caseId patientId patientName scheduledAt urgent')
      .lean(),
  ]);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    counts: {
      pendingEndorsement: pendingCases.length,
      urgentOpen: urgentCases.length,
      pendingFollowUp: followUpCases.length,
      requestedOpen: requestedCases.length,
    },
    pendingCases,
    urgentCases,
    followUpCases,
    requestedCases,
  });
});

// POST /api/cases/sla-check
exports.runSlaCheck = catchAsync(async (req, res) => {
  const mins = req.body?.thresholdMinutes;
  const sent = await notes.checkUrgentSlaReminders(mins);
  res.json({ success: true, count: sent.length });
});

// POST /api/cases/:id/follow-up
exports.updateFollowUp = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const status = String(req.body?.status || '').trim();
  if (!['pending', 'scheduled', 'dismissed'].includes(status)) {
    return next(ApiError.badRequest('status must be pending, scheduled, or dismissed.'));
  }
  c.followUp = {
    ...(c.followUp || {}),
    recommended: true,
    status,
    updatedBy: req.user.userId,
    updatedAt: new Date(),
  };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Marked follow-up ${status} for ${c.caseId}`, c.caseId);
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// POST /api/cases/:id/classify-tags
// Uses Azure OpenAI to classify finding sentences as normal or abnormal
// (with local denial-rule safeguard and fallback).
exports.classifyTags = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const requested = Array.isArray(req.body?.sentences)
    ? req.body.sentences.map((s) => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    : null;
  const sentences = requested || plainTags(c.findingTags).map((t) => t.text).filter(Boolean);
  if (!sentences.length) {
    return res.json({ success: true, ai: false, labels: [] });
  }

  let labels = [];
  let ai = false;
  if (azureFindings.isConfigured()) {
    try {
      labels = await azureFindings.classifySentences(sentences, tagReport.isNormalSentence);
      ai = true;
    } catch (err) {
      console.warn('[classifyTags] Azure classification failed, using local fallback:', err.message);
    }
  }
  if (!labels.length) {
    labels = await Promise.all(
      sentences.map(async (text) => ({
        text,
        abnormal: !(await tagReport.isNormalSentence(text)),
        source: 'local',
      }))
    );
  }

  res.json({ success: true, ai, labels });
});

exports.finalizeCase = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status === 'requested') {
    return next(ApiError.badRequest('A requested exam cannot be endorsed before a film is registered.'));
  }
  if (c.status === 'finalized') {
    return next(ApiError.badRequest('This report is already endorsed.'));
  }
  if (c.analysisState === 'running') {
    return next(ApiError.badRequest('The report is still generating.'));
  }

  c.status = 'finalized';
  c.finalizedBy = req.user.userId;
  c.finalizedByName = req.user.name;
  c.finalizedAt = new Date();
  c.chartFindings = [];
  c.chartFindingsState = '';
  c.chartFindingsError = '';
  const fu = extractFollowUp(c.comment, c.reportText);
  if (fu.recommended) {
    c.followUp = {
      ...fu,
      status: 'pending',
      extractedAt: new Date(),
    };
  }
  await c.save();
  notifyQuiet(notes.onEndorsed(c.caseId));
  await addAuditLog(req.user.userId, 'CASE_FINALIZED', `Finalized case ${c.caseId || c._id}`, c.caseId || String(c._id), null, 'finalized');

  c.chartFindingsState = await queueChartFindings(c, { userId: req.user.userId });
  // The lay summary is written only now, from the endorsed report, in the background. It does not slow
  // endorsement down and a failure cannot undo it.
  c.laySummaryState = await queueLaySummary(c, { userId: req.user.userId });
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// GET /api/cases/handover-summary
exports.handoverSummary = catchAsync(async (req, res) => {
  const [pendingCases, urgentCases, followUpCases, requestedCases] = await Promise.all([
    Case.find({ ...OWNED, status: 'pending_approve' })
      .sort({ urgent: -1, createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName diagnosis urgent createdAt')
      .lean(),
    Case.find({ ...OWNED, status: { $ne: 'finalized' }, urgent: true })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName status diagnosis createdAt')
      .lean(),
    Case.find({ ...OWNED, status: 'finalized', 'followUp.recommended': true, 'followUp.status': 'pending' })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .select('caseId patientId patientName followUp finalizedAt')
      .lean(),
    Case.find({ ...OWNED, status: 'requested' })
      .sort({ scheduledAt: 1 })
      .limit(20)
      .select('caseId patientId patientName scheduledAt urgent')
      .lean(),
  ]);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    counts: {
      pendingEndorsement: pendingCases.length,
      urgentOpen: urgentCases.length,
      pendingFollowUp: followUpCases.length,
      requestedOpen: requestedCases.length,
    },
    pendingCases,
    urgentCases,
    followUpCases,
    requestedCases,
  });
});

// POST /api/cases/sla-check
exports.runSlaCheck = catchAsync(async (req, res) => {
  const mins = req.body?.thresholdMinutes;
  const sent = await notes.checkUrgentSlaReminders(mins);
  res.json({ success: true, count: sent.length });
});

// POST /api/cases/:id/follow-up
exports.updateFollowUp = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const status = String(req.body?.status || '').trim();
  if (!['pending', 'scheduled', 'dismissed'].includes(status)) {
    return next(ApiError.badRequest('status must be pending, scheduled, or dismissed.'));
  }
  c.followUp = {
    ...(c.followUp || {}),
    recommended: true,
    status,
    updatedBy: req.user.userId,
    updatedAt: new Date(),
  };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Marked follow-up ${status} for ${c.caseId}`, c.caseId);
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// POST /api/cases/:id/classify-tags
// Uses Azure OpenAI to classify finding sentences as normal or abnormal
// (with local denial-rule safeguard and fallback).
exports.classifyTags = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const requested = Array.isArray(req.body?.sentences)
    ? req.body.sentences.map((s) => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    : null;
  const sentences = requested || plainTags(c.findingTags).map((t) => t.text).filter(Boolean);
  if (!sentences.length) {
    return res.json({ success: true, ai: false, labels: [] });
  }

  let labels = [];
  let ai = false;
  if (azureFindings.isConfigured()) {
    try {
      labels = await azureFindings.classifySentences(sentences, tagReport.isNormalSentence);
      ai = true;
    } catch (err) {
      console.warn('[classifyTags] Azure classification failed, using local fallback:', err.message);
    }
  }
  if (!labels.length) {
    labels = await Promise.all(
      sentences.map(async (text) => ({
        text,
        abnormal: !(await tagReport.isNormalSentence(text)),
        source: 'local',
      }))
    );
  }

  res.json({ success: true, ai, labels });
});

// Write the lay summary again (after a failure, or when Azure was not set up at endorsement).
// Refused for a report that is not endorsed. Waits for the result.
exports.laySummaryCase = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status !== 'finalized') {
    return next(ApiError.badRequest('A lay summary is written only after the report is endorsed.'));
  }
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest('Azure OpenAI is not configured on the server. See docs/azure-findings.md.'));
  }
  const state = await queueLaySummary(c, { userId: req.user.userId, force: true, wait: true });
  const fresh = await findCaseByAnyId(req.params.id);
  res.json({ success: true, state, case: toPublicCase(fresh, publicCaseOpts(req, fresh)) });
});

// Retry from the patient chart when Azure failed on an endorsed report.
exports.rewriteChartFindings = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status !== 'finalized') {
    return next(ApiError.badRequest('Chart findings are written after the report is endorsed.'));
  }
  const state = await queueChartFindings(c, { userId: req.user.userId, force: true });
  res.json({ success: true, chartFindingsState: state });
});

exports.createShareLink = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status !== 'finalized') {
    return next(ApiError.badRequest('Only a finalized report can be shared.'));
  }
  if (!c.shareToken) {
    c.shareToken = crypto.randomBytes(24).toString('base64url');
    await c.save();
    await addAuditLog(
      req.user.userId,
      'CASE_SHARED',
      `Created a share link for ${c.caseId || c._id}`,
      c.caseId || String(c._id)
    );
  }
  res.json({
    success: true,
    token: c.shareToken,
    case: toPublicCase(c, publicCaseOpts(req, c)),
  });
});

exports.revokeShareLink = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  c.shareToken = undefined; // unset, not null: see the shareToken note in models/Case.js
  await c.save();
  await addAuditLog(
    req.user.userId,
    'CASE_SHARED',
    `Revoked the share link for ${c.caseId || c._id}`,
    c.caseId || String(c._id)
  );
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// GET /api/cases/handover-summary
exports.handoverSummary = catchAsync(async (req, res) => {
  const [pendingCases, urgentCases, followUpCases, requestedCases] = await Promise.all([
    Case.find({ ...OWNED, status: 'pending_approve' })
      .sort({ urgent: -1, createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName diagnosis urgent createdAt')
      .lean(),
    Case.find({ ...OWNED, status: { $ne: 'finalized' }, urgent: true })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName status diagnosis createdAt')
      .lean(),
    Case.find({ ...OWNED, status: 'finalized', 'followUp.recommended': true, 'followUp.status': 'pending' })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .select('caseId patientId patientName followUp finalizedAt')
      .lean(),
    Case.find({ ...OWNED, status: 'requested' })
      .sort({ scheduledAt: 1 })
      .limit(20)
      .select('caseId patientId patientName scheduledAt urgent')
      .lean(),
  ]);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    counts: {
      pendingEndorsement: pendingCases.length,
      urgentOpen: urgentCases.length,
      pendingFollowUp: followUpCases.length,
      requestedOpen: requestedCases.length,
    },
    pendingCases,
    urgentCases,
    followUpCases,
    requestedCases,
  });
});

// POST /api/cases/sla-check
exports.runSlaCheck = catchAsync(async (req, res) => {
  const mins = req.body?.thresholdMinutes;
  const sent = await notes.checkUrgentSlaReminders(mins);
  res.json({ success: true, count: sent.length });
});

// POST /api/cases/:id/follow-up
exports.updateFollowUp = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const status = String(req.body?.status || '').trim();
  if (!['pending', 'scheduled', 'dismissed'].includes(status)) {
    return next(ApiError.badRequest('status must be pending, scheduled, or dismissed.'));
  }
  c.followUp = {
    ...(c.followUp || {}),
    recommended: true,
    status,
    updatedBy: req.user.userId,
    updatedAt: new Date(),
  };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Marked follow-up ${status} for ${c.caseId}`, c.caseId);
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// POST /api/cases/:id/classify-tags
// Uses Azure OpenAI to classify finding sentences as normal or abnormal
// (with local denial-rule safeguard and fallback).
exports.classifyTags = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const requested = Array.isArray(req.body?.sentences)
    ? req.body.sentences.map((s) => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    : null;
  const sentences = requested || plainTags(c.findingTags).map((t) => t.text).filter(Boolean);
  if (!sentences.length) {
    return res.json({ success: true, ai: false, labels: [] });
  }

  let labels = [];
  let ai = false;
  if (azureFindings.isConfigured()) {
    try {
      labels = await azureFindings.classifySentences(sentences, tagReport.isNormalSentence);
      ai = true;
    } catch (err) {
      console.warn('[classifyTags] Azure classification failed, using local fallback:', err.message);
    }
  }
  if (!labels.length) {
    labels = await Promise.all(
      sentences.map(async (text) => ({
        text,
        abnormal: !(await tagReport.isNormalSentence(text)),
        source: 'local',
      }))
    );
  }

  res.json({ success: true, ai, labels });
});

async function findSharedCase(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  return Case.findOne({ shareToken: t, status: 'finalized', ...OWNED });
}

exports.getSharedCase = catchAsync(async (req, res, next) => {
  const c = await findSharedCase(req.params.token);
  if (!c) return next(ApiError.notFound('This share link is invalid or has been turned off.'));
  const pub = toPublicCase(c, { stripProvenance: true });
  const safeFindings = (Array.isArray(pub.findings) ? pub.findings : []).map((f) => ({
    _id: f._id,
    label: f.label || '',
    bbox: Array.isArray(f.bbox) ? f.bbox : [],
    location: f.location || '',
    size: f.size || '',
    pattern: f.pattern || 'Other',
    sentence: f.sentence || '',
    status: f.status || 'pending',
    severity: f.severity || '',
    tagKey: f.tagKey || '',
  }));
  res.json({
    success: true,
    case: {
      caseId: pub.caseId,
      patientId: pub.patientId,
      patientName: pub.patientName,
      firstName: pub.firstName,
      middleName: pub.middleName,
      lastName: pub.lastName,
      age: pub.age,
      sex: pub.sex,
      history: pub.history,
      diagnosis: pub.diagnosis,
      reportText: pub.reportText,
      findings: safeFindings,
      findingTags: pub.findingTags,
      comment: pub.comment,
      view: pub.view,
      examinedAt: pub.examinedAt,
      requestedByName: pub.requestedByName,
      measurements: pub.measurements,
      imagerPixelSpacingMm: pub.imagerPixelSpacingMm,
      dicomPixelSpacingMm: pub.dicomPixelSpacingMm,
      pixelSpacingMm: pub.pixelSpacingMm,
      pixelSpacingSource: pub.pixelSpacingSource,
      estimatedMagnification: pub.estimatedMagnification,
      distanceSourceToDetectorMm: pub.distanceSourceToDetectorMm,
      distanceSourceToPatientMm: pub.distanceSourceToPatientMm,
      bodyPartThicknessMm: pub.bodyPartThicknessMm,
      dicomViewPosition: pub.dicomViewPosition,
      patientPosition: pub.patientPosition,
      projectionCues: pub.projectionCues,
      status: pub.status,
      imageId: pub.imageId,
      createdByName: pub.createdByName,
      finalizedByName: pub.finalizedByName,
      finalizedAt: pub.finalizedAt,
    },
  });
});

exports.streamSharedImage = catchAsync(async (req, res, next) => {
  const c = await findSharedCase(req.params.token);
  if (!c || !c.imageId) return next(ApiError.notFound('Image not found.'));
  req.params.id = String(c.imageId);
  return exports.streamImage(req, res, next);
});

async function removeCaseDoc(c) {
  return removeCaseRecord(c);
}

exports.deleteCase = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') return next(ApiError.forbidden('Only admins can delete.'));
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const caseId = await removeCaseDoc(c);
  await addAuditLog(req.user.userId, 'CASE_DELETED', `Deleted case ${caseId}`, caseId);
  res.json({ success: true });
});

exports.deleteCases = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') return next(ApiError.forbidden('Only admins can delete.'));
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
  if (!ids.length) return next(ApiError.badRequest('Select at least one case.'));

  const deleted = [];
  for (const id of ids) {
    const c = await findCaseByAnyId(id);
    if (!c) continue;
    deleted.push(await removeCaseDoc(c));
  }
  await addAuditLog(
    req.user.userId,
    'CASE_DELETED',
    `Deleted ${deleted.length} ${deleted.length === 1 ? 'case' : 'cases'}`,
    deleted[0] || null
  );
  res.json({ success: true, deleted: deleted.length, ids: deleted });
});

// ---------------------------------------------------------------------------
// Image streaming
// ---------------------------------------------------------------------------

exports.streamImage = catchAsync(async (req, res, next) => {
  let oid;
  try { oid = new mongoose.Types.ObjectId(req.params.id); }
  catch (_) { return next(ApiError.badRequest('Invalid image id.')); }

  // Role-based film access (skipped when called via streamSharedImage where req.user is unset).
  if (req.user) {
    if (isTechnician(req.user)) {
      return next(ApiError.forbidden('Technicians cannot view diagnostic films.'));
    }
    if (isReferringDoctor(req.user)) {
      const allowed = await Case.findOne({
        imageId: oid,
        status: 'finalized',
        ...OWNED,
      }).select('caseId').lean();
      if (!allowed) {
        return next(ApiError.forbidden('Doctors can only view films on endorsed reports.'));
      }
    }
    // A patient may open only the film on one of their own endorsed reports (the View X-ray modal).
    if (isPatient(req.user)) {
      const patientId = String(req.user.patientId || '').trim();
      const own = patientId
        ? await Case.findOne({
          imageId: oid,
          patientId,
          status: 'finalized',
          ...OWNED,
        }).select('caseId').lean()
        : null;
      if (!own) return next(ApiError.forbidden('Patients can only open the X-ray on their own endorsed reports.'));
    }
  }

  const image = await downloadImage(req.params.id);
  if (!image?.buffer) return next(ApiError.notFound('Image not found.'));

  res.set('Content-Type', image.contentType || 'image/jpeg');
  res.set('Content-Length', image.buffer.length);
  res.set('Cache-Control', 'private, max-age=86400');
  if ((image.rowScale && image.rowScale !== 1) || (image.colScale && image.colScale !== 1)) {
    res.set('X-Pixel-Scale', `${image.rowScale},${image.colScale}`);
    res.set('Access-Control-Expose-Headers', 'X-Pixel-Scale');
  }
  return res.end(image.buffer);
});

// ---------------------------------------------------------------------------
// Azure AI findings summary
// ---------------------------------------------------------------------------

// Replace the case's machine-generated findings with a short, grouped set
// produced by Azure OpenAI from the report text. Findings the clinician has
// already accepted, rejected or added by hand are kept.
exports.summariseFindings = catchAsync(async (req, res, next) => {
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest(
      'Azure OpenAI is not configured on the server. See docs/azure-findings.md.'
    ));
  }

  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status === 'pending') {
    return next(ApiError.badRequest('The report is still generating.'));
  }
  if (c.status === 'finalized') {
    return next(ApiError.badRequest('This case is finalized and cannot be changed.'));
  }

  // An older case has only report text: split it into tags once.
  if (!c.findingTags.length && String(c.reportText || '').trim()) {
    const derived = await tagReport.derive(c.reportText);
    if (derived.findingTags.length || derived.comment) {
      c.findingTags = derived.findingTags;
      if (!c.comment) c.comment = derived.comment;
    }
  }
  const tags = plainTags(c.findingTags);
  if (!azureFindings.tagsNeedingBoxes(tags).length) {
    return next(ApiError.badRequest('No abnormal sentence in this report needs a box.'));
  }

  let placed;
  try {
    const image = await downloadImage(c.imageId);
    placed = await azureFindings.placeTagBoxes(tags, image);
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }
  const findings = placed.boxes || [];
  if (findings.length === 0) {
    return next(ApiError.badRequest('Azure AI did not return any boxes for this report.'));
  }

  const merged = mergeTagBoxes(c.findings, tags, findings);
  const patch = { findings: merged, boxesState: 'done' };
  if (tags.length) patch.findingTags = tags;
  if (c.comment) patch.comment = c.comment;
  const updated = await Case.findOneAndUpdate(
    { _id: c._id, status: { $ne: 'finalized' } },
    { $set: patch },
    { new: true }
  );
  if (!updated) {
    return next(ApiError.badRequest('This case was finalized while boxes were being placed.'));
  }

  await addAuditLog(
    req.user.userId,
    'CASE_UPDATED',
    `Azure AI summarised ${findings.length} findings for ${updated.caseId || updated._id}`,
    updated.caseId || String(updated._id)
  );

  res.json({
    success: true,
    case: toPublicCase(updated, publicCaseOpts(req, updated)),
  });
});

// History LLM: summary, differentials and questions from the patient's chart
// history alone. The logic is in utils/historyReasoning.js; this stores it.
// It does not run the second opinion and does not touch the report or the film.
// Allowed on a finalized case because it does not touch the stored report.
exports.reasonCase = catchAsync(async (req, res, next) => {
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest(
      'Azure OpenAI is not configured on the server. See docs/azure-findings.md.'
    ));
  }

  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  let analysis;
  try {
    analysis = await reasonAboutHistory(c);
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }

  const historyAnalysis = { ...analysis, generatedAt: new Date().toISOString() };
  await Case.updateOne({ _id: c._id }, { $set: { historyAnalysis } });
  c.historyAnalysis = historyAnalysis;

  await addAuditLog(
    req.user.userId,
    'AI_ANALYZED',
    `History reasoning for ${c.caseId || c._id} (${analysis.differentials.length} differentials)`,
    c.caseId || String(c._id)
  );

  res.json({
    success: true,
    historyAnalysis: c.historyAnalysis,
    case: toPublicCase(c, publicCaseOpts(req, c)),
  });
});

// Independent second opinion (utils/secondOpinion.js): the AI reads the film and the
// patient's chart, never CURV's sentences, the report or the boxes. It starts on its own
// when the case becomes Pending, and a radiologist can run it again from the review page.
// The answer is kept on Case.fusionResult as reference text. It never edits the report
// and never finalises a case: only finalizeCase does, and only a radiologist can call that.
exports.secondOpinionCase = catchAsync(async (req, res, next) => {
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest(
      'Azure OpenAI is not configured on the server. See docs/azure-findings.md.'
    ));
  }

  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  // It reads the film and the chart, not the report, so it can run while the case is still pending
  // and CURV is still writing. Once the report is endorsed it is no longer offered.
  if (publicStatus(c.status) === 'finalized') {
    return next(ApiError.badRequest('The Second Reader is not available once the report is endorsed.'));
  }
  if (!c.imageId) return next(ApiError.badRequest('This case has no X-ray image.'));

  let result;
  try {
    const image = await downloadImage(c.imageId);
    // Only these three case fields go in: no reportText, findingTags, findings or boxes.
    result = await secondOpinion({
      caseId: c.caseId,
      patientId: c.patientId,
      history: c.history,
      image,
      sepsisScreen: req.body?.sepsisScreen,
    });
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }

  // Saved with a targeted update, so a draft edit made while Azure was thinking is not overwritten.
  const fusionResult = { ...result, generatedAt: new Date().toISOString() };
  await Case.updateOne({ caseId: c.caseId }, {
    $set: { fusionResult, secondOpinionState: 'done', secondOpinionError: '' },
  });
  c.fusionResult = fusionResult;
  c.secondOpinionState = 'done';
  c.secondOpinionError = '';

  await addAuditLog(
    req.user.userId,
    'AI_ANALYZED',
    `Second opinion for ${c.caseId || c._id}: ${result.diagnosis}`,
    c.caseId || String(c._id)
  );

  res.json({
    success: true,
    secondOpinion: fusionResult,
    case: toPublicCase(c, publicCaseOpts(req, c)),
  });
});

// ---------------------------------------------------------------------------
// The reasoning agent (utils/agent.js). It runs after the Second Reader, on demand, for a
// radiologist or admin, and its two searches use the Second Reader's diagnosis. It never edits
// the report: it returns suggestions and the results of its tools, and keeps them on
// Case.agentResult. Each tool call is in the audit log. notify is part of a run only when the
// request body says {"notify": true}; the review panel never sends that.
// ---------------------------------------------------------------------------
exports.agentCase = catchAsync(async (req, res, next) => {
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest(
      'Azure OpenAI is not configured on the server. See docs/azure-findings.md.'
    ));
  }

  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (!c.caseId) return next(ApiError.badRequest('This record cannot be analysed by the agent.'));
  // The review panel calls this straight after the Second Reader, including while the case is still
  // pending and CURV is still writing. Any other run still needs a saved draft.
  const followsSecondReader = Boolean(c.fusionResult && String(c.fusionResult.diagnosis || '').trim());
  const stillPending = publicStatus(c.status) === 'pending' || c.analysisState === 'running';
  if (c.analysisState === 'running' && !followsSecondReader) {
    return next(ApiError.badRequest('The report is still generating.'));
  }
  if (!(followsSecondReader && stillPending) && !String(c.reportText || '').trim() && !plainTags(c.findingTags).length) {
    return next(ApiError.badRequest('There is no saved draft yet. Save a draft first.'));
  }

  let outcome;
  try {
    // The review panel's run is for supporting evidence only. notify is offered only when asked for.
    outcome = await runAgent({ caseDoc: c.toObject(), userId: req.user.userId, allowNotify: req.body?.notify === true });
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }

  const fresh = await findCaseByAnyId(req.params.id);
  res.json({
    success: true,
    agent: outcome.agent,
    toolCalls: outcome.calls,
    reusedTools: outcome.reused,
    case: toPublicCase(fresh || c, publicCaseOpts(req, fresh || c)),
  });
});

// Dashboard Diagnosis column. Text-only, cheap, and allowed on finalized
// cases because it does not rewrite the stored report.
exports.summariseDiagnosis = catchAsync(async (req, res, next) => {
  if (!azureFindings.isConfigured()) {
    return next(ApiError.badRequest(
      'Azure OpenAI is not configured on the server. See docs/azure-findings.md.'
    ));
  }

  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  if (c.status === 'pending') {
    return next(ApiError.badRequest('The report is still generating.'));
  }
  if (!clinicianEdited(c)) {
    return res.json({ success: true, reused: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
  }
  if (c.diagnosisSource === 'azure' && String(c.diagnosis || '').trim() && !azureFindings.needsAzureDiagnosis(c)) {
    return res.json({ success: true, reused: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
  }

  let diagnosis;
  try {
    diagnosis = await azureFindings.summariseDiagnosis(c.reportText);
  } catch (err) {
    return next(ApiError.badRequest(err.message));
  }

  await Case.updateOne({ _id: c._id }, { $set: { diagnosis, diagnosisSource: 'azure' } });
  c.diagnosis = diagnosis;
  c.diagnosisSource = 'azure';

  await addAuditLog(
    req.user.userId,
    'CASE_UPDATED',
    `Azure AI wrote diagnosis for ${c.caseId || c._id}`,
    c.caseId || String(c._id)
  );

  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// GET /api/cases/handover-summary
exports.handoverSummary = catchAsync(async (req, res) => {
  const [pendingCases, urgentCases, followUpCases, requestedCases] = await Promise.all([
    Case.find({ ...OWNED, status: 'pending_approve' })
      .sort({ urgent: -1, createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName diagnosis urgent createdAt')
      .lean(),
    Case.find({ ...OWNED, status: { $ne: 'finalized' }, urgent: true })
      .sort({ createdAt: -1 })
      .limit(20)
      .select('caseId patientId patientName status diagnosis createdAt')
      .lean(),
    Case.find({ ...OWNED, status: 'finalized', 'followUp.recommended': true, 'followUp.status': 'pending' })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .select('caseId patientId patientName followUp finalizedAt')
      .lean(),
    Case.find({ ...OWNED, status: 'requested' })
      .sort({ scheduledAt: 1 })
      .limit(20)
      .select('caseId patientId patientName scheduledAt urgent')
      .lean(),
  ]);

  res.json({
    success: true,
    generatedAt: new Date().toISOString(),
    counts: {
      pendingEndorsement: pendingCases.length,
      urgentOpen: urgentCases.length,
      pendingFollowUp: followUpCases.length,
      requestedOpen: requestedCases.length,
    },
    pendingCases,
    urgentCases,
    followUpCases,
    requestedCases,
  });
});

// POST /api/cases/sla-check
exports.runSlaCheck = catchAsync(async (req, res) => {
  const mins = req.body?.thresholdMinutes;
  const sent = await notes.checkUrgentSlaReminders(mins);
  res.json({ success: true, count: sent.length });
});

// POST /api/cases/:id/follow-up
exports.updateFollowUp = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));
  const status = String(req.body?.status || '').trim();
  if (!['pending', 'scheduled', 'dismissed'].includes(status)) {
    return next(ApiError.badRequest('status must be pending, scheduled, or dismissed.'));
  }
  c.followUp = {
    ...(c.followUp || {}),
    recommended: true,
    status,
    updatedBy: req.user.userId,
    updatedAt: new Date(),
  };
  await c.save();
  await addAuditLog(req.user.userId, 'CASE_UPDATED', `Marked follow-up ${status} for ${c.caseId}`, c.caseId);
  res.json({ success: true, case: toPublicCase(c, publicCaseOpts(req, c)) });
});

// POST /api/cases/:id/classify-tags
// Uses Azure OpenAI to classify finding sentences as normal or abnormal
// (with local denial-rule safeguard and fallback).
exports.classifyTags = catchAsync(async (req, res, next) => {
  const c = await findCaseByAnyId(req.params.id);
  if (!c) return next(ApiError.notFound(`Case ${req.params.id} not found`));

  const requested = Array.isArray(req.body?.sentences)
    ? req.body.sentences.map((s) => String(s || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    : null;
  const sentences = requested || plainTags(c.findingTags).map((t) => t.text).filter(Boolean);
  if (!sentences.length) {
    return res.json({ success: true, ai: false, labels: [] });
  }

  let labels = [];
  let ai = false;
  if (azureFindings.isConfigured()) {
    try {
      labels = await azureFindings.classifySentences(sentences, tagReport.isNormalSentence);
      ai = true;
    } catch (err) {
      console.warn('[classifyTags] Azure classification failed, using local fallback:', err.message);
    }
  }
  if (!labels.length) {
    labels = await Promise.all(
      sentences.map(async (text) => ({
        text,
        abnormal: !(await tagReport.isNormalSentence(text)),
        source: 'local',
      }))
    );
  }

  res.json({ success: true, ai, labels });
});
