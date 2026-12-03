// Starts the Second Reader when a case becomes Pending (pending_approve).
// It reads the film and the chart only — never CURV's report — then the agent
// looks up evidence for that diagnosis. notify is never part of this run.
// A radiologist can still press Run again later. Nothing here endorses a report.

const Case = require('../models/Case');
const azureFindings = require('./azureFindings');
const addAuditLog = require('./auditLogger');
const { secondOpinion } = require('./secondOpinion');
const { runAgent } = require('./agent');
const { downloadImage } = require('../controllers/_gridfs');
const { publicStatus } = require('./caseStatus');

const STALE_MS = 3 * 60 * 1000;

function hasDiagnosis(doc) {
  return Boolean(String(doc?.fusionResult?.diagnosis || '').trim());
}

/**
 * Read the film and chart once, store the answer, then look up evidence.
 * A second call while one is in progress does nothing. A case that already
 * has a diagnosis is left alone. `deps` replaces the Azure calls in tests.
 * @returns {Promise<string>} the state after this attempt
 */
async function queueSecondReader(caseId, userId, deps = {}) {
  const id = String(caseId || '').trim();
  if (!id) return '';
  const opinion = deps.secondOpinion || secondOpinion;
  const agent = deps.runAgent || runAgent;
  const imageOf = deps.downloadImage || downloadImage;
  const configured = deps.configured != null ? deps.configured : azureFindings.isConfigured();

  const doc = await Case.findOne({ caseId: id });
  if (!doc || publicStatus(doc.status) === 'finalized' || !doc.imageId) return '';
  if (hasDiagnosis(doc)) return 'done';

  if (!configured) {
    await Case.updateOne(
      { caseId: id, secondOpinionState: { $in: ['', null] } },
      { $set: { secondOpinionState: 'unavailable', secondOpinionError: '' } }
    );
    return 'unavailable';
  }

  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_MS);
  const claim = await Case.updateOne(
    {
      caseId: id,
      status: { $ne: 'finalized' },
      $or: [
        { secondOpinionState: { $nin: ['running', 'done'] } },
        { secondOpinionState: 'running', $or: [{ secondOpinionAt: { $lt: staleBefore } }, { secondOpinionAt: null }] },
        { secondOpinionState: 'done', $or: [{ fusionResult: null }, { 'fusionResult.diagnosis': { $in: [null, ''] } }] },
      ],
    },
    { $set: { secondOpinionState: 'running', secondOpinionAt: now, secondOpinionError: '' } }
  );
  if (!claim.modifiedCount) return 'running';

  try {
    const image = await imageOf(doc.imageId);
    // Only these fields. The report, tags, findings and boxes stay out.
    const result = await opinion({
      caseId: doc.caseId,
      patientId: doc.patientId,
      history: doc.history,
      image,
    });
    const fusionResult = { ...result, generatedAt: new Date().toISOString() };
    const saved = await Case.updateOne(
      { caseId: id, status: { $ne: 'finalized' }, secondOpinionAt: now },
      { $set: { fusionResult, secondOpinionState: 'done', secondOpinionError: '' } }
    );
    if (!saved.modifiedCount) return 'done';

    await addAuditLog(
      userId || 'system',
      'AI_ANALYZED',
      `Second opinion for ${id}: ${result.diagnosis}`,
      id
    );

    const fresh = await Case.findOne({ caseId: id });
    if (fresh && publicStatus(fresh.status) !== 'finalized') {
      try {
        await agent({ caseDoc: fresh.toObject(), userId: userId || 'system', allowNotify: false });
      } catch (err) {
        console.warn('[secondReader] supporting evidence was not fetched:', err.message);
      }
    }
    return 'done';
  } catch (err) {
    await Case.updateOne(
      { caseId: id, status: { $ne: 'finalized' }, secondOpinionAt: now },
      { $set: { secondOpinionState: 'failed', secondOpinionError: String(err.message || err).slice(0, 500) } }
    );
    console.warn('[secondReader] did not finish:', err.message);
    return 'failed';
  }
}

function enqueueSecondReader(caseId, userId) {
  setImmediate(() => {
    queueSecondReader(caseId, userId).catch((err) => {
      console.error('[secondReader] background run failed:', err);
    });
  });
}

module.exports = { queueSecondReader, enqueueSecondReader };
