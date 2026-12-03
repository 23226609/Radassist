// controllers/patientController.js
// Patient list / chart: demographics + notes, with studies pulled from Case.

const Case = require('../models/Case');
const Patient = require('../models/Patient');
const ApiError = require('../utils/ApiError');
const catchAsync = require('../utils/catchAsync');
const addAuditLog = require('../utils/auditLogger');
const { nameFieldsFrom } = require('../utils/patientName');
const { nextPatientId } = require('../utils/patientId');
const { normalizeRole, isTechnician } = require('../utils/roles');
const { queueChartFindings, needsChartFindings, isStale } = require('../utils/chartFindings');
const { parsePagination, pageMeta } = require('../utils/pagination');
const {
  escapeRegex,
  findPatientRecord,
  upsertPatientFromCase,
  removePatientRecord,
} = require('../utils/recordSync');
const { OWNED } = Case;

function caseFilter(patientId) {
  return {
    ...OWNED,
    patientId: new RegExp(`^${escapeRegex(patientId)}$`, 'i'),
  };
}

async function patientIdTaken(patientId) {
  if (await findPatientRecord(patientId)) return true;
  return Boolean(await Case.findOne(caseFilter(patientId)).select('_id'));
}

// A number from the atomic counter that no patient or study already uses. A
// number someone typed by hand can sit in the way; the counter just moves on.
async function freshPatientId() {
  for (let tries = 0; tries < 50; tries += 1) {
    const id = await nextPatientId();
    if (!(await patientIdTaken(id))) return id;
  }
  throw ApiError.badRequest('Could not find a free patient number. Please try again.');
}

const isDuplicateKey = (err) => err?.code === 11000;

function lastDiagnosisOf(grouped, cases = []) {
  const raw = grouped.lastDiagnosis || cases[0]?.diagnosis || '';
  const text = String(raw || '').trim();
  if (!text || /^generating report/i.test(text)) return '';
  if (text.startsWith('{') && text.includes('"report"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed.report === 'string') {
        return parsed.report.split(/[.!\n]/)[0].trim().slice(0, 120);
      }
    } catch { /* keep original */ }
  }
  return text;
}

function summarisePatient(record, grouped = {}, cases = []) {
  const names = nameFieldsFrom({
    firstName: record?.firstName || grouped.firstName,
    middleName: record?.middleName || grouped.middleName,
    lastName: record?.lastName || grouped.lastName,
    name: record?.name,
    patientName: grouped.patientName || record?.name,
  });
  return {
    patientId: record?.patientId || grouped.patientId || '',
    firstName: names.firstName,
    middleName: names.middleName,
    lastName: names.lastName,
    name: names.name,
    age: record?.age || grouped.age || '',
    sex: record?.sex || grouped.sex || '',
    history: record?.history || grouped.history || '',
    medicines: record?.medicines || '',
    heartRate: record?.heartRate || '',
    labResults: record?.labResults || '',
    ward: record?.ward || '',
    bed: record?.bed || '',
    admissionStatus: record?.admissionStatus || '',
    observations: Array.isArray(record?.observations) ? record.observations : [],
    labOrders: Array.isArray(record?.labOrders) ? record.labOrders : [],
    medOrders: Array.isArray(record?.medOrders) ? record.medOrders : [],
    careNotes: Array.isArray(record?.careNotes) ? record.careNotes : [],
    remarks: record?.remarks || '',
    lastDiagnosis: lastDiagnosisOf(grouped, cases),
    lastStatus: grouped.lastStatus || cases[0]?.status || '',
    lastCaseAt: grouped.lastCaseAt || record?.updatedAt || record?.createdAt || null,
    caseCount: grouped.caseCount ?? cases.length,
    urgent: grouped.urgent ?? cases.some((c) => c.urgent),
  };
}

function summariseCase(c, { hideReport = false } = {}) {
  const endorsed = c.status === 'finalized' && !hideReport;
  const chartFindings = endorsed && Array.isArray(c.chartFindings) ? c.chartFindings : [];
  let chartFindingsState = endorsed ? (c.chartFindingsState || '') : '';
  if (endorsed && isStale(c)) chartFindingsState = 'failed';
  return {
    caseId: c.caseId || String(c._id),
    _id: c._id,
    status: c.status,
    urgent: Boolean(c.urgent),
    diagnosis: hideReport ? '' : (c.diagnosis || ''),
    history: c.history || '',
    createdAt: c.createdAt,
    scheduledAt: c.scheduledAt || null,
    requestedByName: c.requestedByName || '',
    examination: c.examination || '',
    bodyPart: c.bodyPart || '',
    clinicalReason: c.clinicalReason || '',
    equipment: c.equipment || '',
    examRoom: c.examRoom || '',
    assignedStaff: c.assignedStaff || '',
    preparation: c.preparation || '',
    arrival: {
      identity: Boolean(c.arrival?.identity),
      patientNumber: Boolean(c.arrival?.patientNumber),
      request: Boolean(c.arrival?.request),
      bodyPart: Boolean(c.arrival?.bodyPart),
      appointment: Boolean(c.arrival?.appointment),
      at: c.arrival?.at || null,
      byName: c.arrival?.byName || '',
    },
    finalizedByName: endorsed ? (c.finalizedByName || '') : '',
    finalizedAt: endorsed ? c.finalizedAt || null : null,
    imageId: hideReport ? null : (c.imageId || null),
    chartFindings: chartFindings.map((f) => ({
      label: f.label,
      detail: f.detail || '',
      location: f.location || '',
      severity: f.severity || 'minor',
    })),
    chartFindingsState,
    chartFindingsAt: endorsed ? c.chartFindingsAt || null : null,
  };
}

function nameSearch(re) {
  return [
    { patientId: re },
    { name: re },
    { firstName: re },
    { middleName: re },
    { lastName: re },
  ];
}

exports.upsertPatientFromCase = upsertPatientFromCase;

const LIST_FIELDS = 'patientId firstName middleName lastName name age sex createdAt updatedAt';

exports.listPatients = catchAsync(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const re = q ? new RegExp(escapeRegex(q), 'i') : null;
  const role = normalizeRole(req.user?.role);
  const caseScope = role === 'doctor'
    ? { status: { $in: ['finalized', 'requested'] } }
    : role === 'technician'
      ? { status: 'requested' }
      : {};

  const patientQuery = re ? { $or: nameSearch(re) } : {};
  let records = await Patient.find(patientQuery).select(LIST_FIELDS).lean();

  if (re) {
    const orClauses = [
      { patientId: re },
      { patientName: re },
      { firstName: re },
      { middleName: re },
      { lastName: re },
    ];
    if (role !== 'technician') orClauses.push({ diagnosis: re });
    const caseHits = await Case.find({
      ...OWNED,
      ...caseScope,
      $or: orClauses,
    }).select('patientId');
    const extraIds = [...new Set(caseHits.map((c) => c.patientId).filter(Boolean))];
    if (extraIds.length) {
      const extra = await Patient.find({ patientId: { $in: extraIds } }).select(LIST_FIELDS).lean();
      const seen = new Set(records.map((p) => String(p.patientId).toLowerCase()));
      for (const p of extra) {
        const key = String(p.patientId).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        records.push(p);
      }
    }
  }

  const ids = records.map((p) => p.patientId).filter(Boolean);
  const grouped = ids.length
    ? await Case.aggregate([
      { $match: { ...OWNED, ...caseScope, patientId: { $in: ids } } },
      {
        $project: {
          patientId: 1,
          patientName: 1,
          firstName: 1,
          middleName: 1,
          lastName: 1,
          age: 1,
          sex: 1,
          diagnosis: 1,
          status: 1,
          createdAt: 1,
          urgent: 1,
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$patientId',
          patientId: { $first: '$patientId' },
          patientName: { $first: '$patientName' },
          firstName: { $first: '$firstName' },
          middleName: { $first: '$middleName' },
          lastName: { $first: '$lastName' },
          age: { $first: '$age' },
          sex: { $first: '$sex' },
          lastDiagnosis: { $first: '$diagnosis' },
          lastStatus: { $first: '$status' },
          lastCaseAt: { $first: '$createdAt' },
          caseCount: { $sum: 1 },
          urgents: { $addToSet: '$urgent' },
        },
      },
    ])
    : [];
  const byStudy = new Map(grouped.map((g) => [String(g.patientId).toLowerCase(), g]));

  const patients = records.map((record) => {
    const g = byStudy.get(String(record.patientId).toLowerCase());
    const summary = summarisePatient(record, g ? {
      ...g,
      urgent: (g.urgents || []).some(Boolean),
    } : {});
    if (role === 'technician') summary.lastDiagnosis = '';
    return summary;
  });

  patients.sort((a, b) => new Date(b.lastCaseAt || 0) - new Date(a.lastCaseAt || 0));

  const pag = parsePagination(req.query);
  const total = patients.length;
  const pageItems = pag.enabled ? patients.slice(pag.skip, pag.skip + pag.limit) : patients;

  res.json({ success: true, total, ...pageMeta(total, pag), patients: pageItems });
});

exports.createPatient = catchAsync(async (req, res, next) => {
  if (normalizeRole(req.user.role) === 'doctor') {
    return next(ApiError.forbidden('Doctors cannot add patients.'));
  }

  const { patientId, age, sex, history, medicines, heartRate, labResults } = req.body || {};
  const names = nameFieldsFrom(req.body || {});
  if (!names.firstName || !names.lastName) {
    return next(ApiError.badRequest('First name and last name are required.'));
  }

  const sexValue = ['Female', 'Male', 'Other'].includes(sex) ? sex : '';
  let id = String(patientId || '').trim();
  if (id) {
    if (await patientIdTaken(id)) {
      return next(ApiError.badRequest(`Patient ${id} already exists.`));
    }
  } else {
    id = await freshPatientId();
  }

  const fields = {
    firstName: names.firstName,
    middleName: names.middleName,
    lastName: names.lastName,
    name: names.name,
    age: age != null ? String(age).trim() : '',
    sex: sexValue,
    history: history != null ? String(history) : '',
    medicines: medicines != null ? String(medicines) : '',
    heartRate: heartRate != null ? String(heartRate) : '',
    labResults: labResults != null ? String(labResults) : '',
    remarks: '',
  };
  let record;
  try {
    record = await Patient.create({ patientId: id, ...fields });
  } catch (err) {
    // The unique index on patientId is the last guard. A number typed by hand
    // can still be taken between the check above and this write.
    if (!isDuplicateKey(err)) throw err;
    if (patientId && String(patientId).trim()) {
      return next(ApiError.badRequest(`Patient ${id} already exists.`));
    }
    record = await Patient.create({ patientId: await freshPatientId(), ...fields });
  }

  await addAuditLog(
    req.user.userId,
    'PATIENT_CREATED',
    `Created patient ${record.patientId} (${record.name})`,
    record.patientId
  );

  res.status(201).json({
    success: true,
    patient: summarisePatient(record),
    cases: [],
  });
});

exports.getPatient = catchAsync(async (req, res, next) => {
  const patientId = String(req.params.id || '').trim();
  if (!patientId) return next(ApiError.badRequest('Patient id is required.'));

  let cases = await Case.find(caseFilter(patientId)).sort({ createdAt: -1 });
  if (normalizeRole(req.user.role) === 'doctor') {
    cases = cases.filter((c) => c.status === 'finalized' || c.status === 'requested');
  }
  let record = await findPatientRecord(patientId);
  if (!cases.length && !record) {
    return next(ApiError.notFound(`Patient ${patientId} not found`));
  }

  const latest = cases[0];
  if (!record && latest) {
    await upsertPatientFromCase(latest);
    record = await findPatientRecord(latest.patientId);
  }

  const patient = summarisePatient(record, latest || {}, cases);
  const hideReport = isTechnician(req.user);

  // Reports endorsed before this feature (or while Azure was down) get their
  // chart findings the first time someone opens the chart.
  if (!hideReport) {
    for (const c of cases) {
      if (!needsChartFindings(c)) continue;
      c.chartFindingsState = await queueChartFindings(c, { userId: req.user.userId });
      if (c.chartFindingsState === 'running') c.chartFindingsAt = new Date();
    }
  }

  res.json({
    success: true,
    patient,
    cases: cases.map((c) => summariseCase(c, { hideReport })),
  });
});

exports.updatePatient = catchAsync(async (req, res, next) => {
  const doctorChart = normalizeRole(req.user.role) === 'doctor';
  const hasLabs = Array.isArray(req.body?.labOrders);
  const hasMeds = Array.isArray(req.body?.medOrders);
  if (doctorChart && !hasLabs && !hasMeds) {
    return next(ApiError.forbidden('Doctors can arrange lab orders and prescriptions only.'));
  }

  const patientId = String(req.params.id || '').trim();
  if (!patientId) return next(ApiError.badRequest('Patient id is required.'));

  const latest = await Case.findOne(caseFilter(patientId)).sort({ createdAt: -1 });
  let record = await findPatientRecord(patientId);
  if (!record && !latest) {
    return next(ApiError.notFound(`Patient ${patientId} not found`));
  }
  if (!record) {
    record = await Patient.create({
      patientId: latest.patientId,
      ...nameFieldsFrom(latest),
      age: latest.age || '',
      sex: latest.sex || '',
      history: latest.history || '',
      remarks: '',
    });
  }

  const {
    history, remarks, age, sex, name, firstName, middleName, lastName,
    medicines, heartRate, labResults, ward, bed, admissionStatus,
    observations, labOrders, medOrders, careNotes,
  } = req.body || {};
  if (doctorChart) {
    if (hasLabs) {
      record.labOrders = labOrders.slice(-40);
      if (labResults !== undefined) record.labResults = String(labResults);
    }
    if (hasMeds) {
      record.medOrders = medOrders.slice(-40);
      if (medicines !== undefined) record.medicines = String(medicines);
    }
    await record.save();
    await addAuditLog(
      req.user.userId,
      'PATIENT_UPDATED',
      hasMeds ? `Prescribed for ${record.patientId}` : `Arranged lab orders for ${record.patientId}`,
      record.patientId
    );
    const doctorCases = await Case.find(caseFilter(record.patientId)).sort({ createdAt: -1 });
    const visible = doctorCases.filter((c) => c.status === 'finalized' || c.status === 'requested');
    return res.json({
      success: true,
      patient: summarisePatient(record, {}, visible),
      cases: visible.map((c) => summariseCase(c)),
    });
  }
  if (firstName !== undefined || middleName !== undefined || lastName !== undefined || name !== undefined) {
    const names = nameFieldsFrom({
      firstName: firstName !== undefined ? firstName : record.firstName,
      middleName: middleName !== undefined ? middleName : record.middleName,
      lastName: lastName !== undefined ? lastName : record.lastName,
      name,
    });
    record.firstName = names.firstName;
    record.middleName = names.middleName;
    record.lastName = names.lastName;
    record.name = names.name;
  }
  if (history !== undefined) record.history = String(history);
  if (medicines !== undefined) record.medicines = String(medicines);
  if (heartRate !== undefined) record.heartRate = String(heartRate);
  if (labResults !== undefined) record.labResults = String(labResults);
  if (ward !== undefined) record.ward = String(ward);
  if (bed !== undefined) record.bed = String(bed);
  if (admissionStatus !== undefined && ['', 'reserved', 'admitted', 'discharged'].includes(admissionStatus)) {
    record.admissionStatus = admissionStatus;
  }
  if (Array.isArray(observations)) record.observations = observations.slice(-40);
  if (Array.isArray(labOrders)) record.labOrders = labOrders.slice(-40);
  if (Array.isArray(medOrders)) record.medOrders = medOrders.slice(-40);
  if (Array.isArray(careNotes)) record.careNotes = careNotes.slice(-40);
  if (remarks !== undefined) record.remarks = String(remarks);
  if (age !== undefined) record.age = String(age);
  if (sex !== undefined && ['Female', 'Male', 'Other', ''].includes(sex)) record.sex = sex;
  await record.save();

  await addAuditLog(
    req.user.userId,
    'PATIENT_UPDATED',
    `Updated patient ${record.patientId}`,
    record.patientId
  );

  const cases = await Case.find(caseFilter(record.patientId)).sort({ createdAt: -1 });
  res.json({
    success: true,
    patient: summarisePatient(record, {}, cases),
    cases: cases.map((c) => summariseCase(c, { hideReport: isTechnician(req.user) })),
  });
});

async function removePatientById(patientId) {
  return removePatientRecord(patientId);
}

exports.deletePatient = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') {
    return next(ApiError.forbidden('Only admins can delete patients.'));
  }

  const patientId = String(req.params.id || '').trim();
  if (!patientId) return next(ApiError.badRequest('Patient id is required.'));

  const removed = await removePatientById(patientId);
  if (!removed) return next(ApiError.notFound(`Patient ${patientId} not found`));

  await addAuditLog(
    req.user.userId,
    'PATIENT_DELETED',
    `Deleted patient ${removed.patientId} and ${removed.deletedCases} ${removed.deletedCases === 1 ? 'study' : 'studies'}`,
    removed.patientId
  );

  res.json({ success: true, deletedCases: removed.deletedCases });
});

exports.deletePatients = catchAsync(async (req, res, next) => {
  if (req.user.role !== 'admin') {
    return next(ApiError.forbidden('Only admins can delete patients.'));
  }
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map((id) => String(id || '').trim()).filter(Boolean))]
    : [];
  if (!ids.length) return next(ApiError.badRequest('Select at least one patient.'));

  const deleted = [];
  let deletedCases = 0;
  for (const id of ids) {
    const removed = await removePatientById(id);
    if (!removed) continue;
    deleted.push(removed.patientId);
    deletedCases += removed.deletedCases;
  }
  await addAuditLog(
    req.user.userId,
    'PATIENT_DELETED',
    `Deleted ${deleted.length} ${deleted.length === 1 ? 'patient' : 'patients'} and ${deletedCases} ${deletedCases === 1 ? 'study' : 'studies'}`,
    deleted[0] || null
  );
  res.json({ success: true, deleted: deleted.length, deletedCases, ids: deleted });
});
