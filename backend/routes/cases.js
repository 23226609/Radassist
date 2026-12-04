// routes/cases.js
const router = require('express').Router();
const c = require('../controllers/caseController');
const { authenticate, authorize, denyPatient, patientReadsOwnOnly } = require('../middleware/auth');
const upload = require('../middleware/upload');

router.use(authenticate);
router.use(patientReadsOwnOnly);

router.get('/', c.listCases);
router.get('/availability', denyPatient, c.availability);
router.get('/handover-summary', authorize('radiologist', 'technician', 'admin'), c.handoverSummary);
router.post('/sla-check', authorize('radiologist', 'admin'), c.runSlaCheck);
router.post('/request', authorize('doctor', 'admin'), c.requestExam);
router.post('/:id/arrive', authorize('technician', 'admin'), c.confirmArrival);
router.post('/', authorize('technician', 'admin'), upload.single('file'), c.createCase);
router.post('/bulk-delete', authorize('admin'), c.deleteCases);
router.get('/:id', c.getCase);
router.put('/:id', authorize('radiologist', 'admin'), c.updateCase);
router.post('/:id/analyze', authorize('radiologist', 'admin'), c.analyzeCase);
router.post('/:id/finalize', authorize('radiologist', 'admin'), c.finalizeCase);
router.post('/:id/share', authorize('radiologist', 'admin'), c.createShareLink);
router.delete('/:id/share', authorize('radiologist', 'admin'), c.revokeShareLink);
router.post('/:id/summarise-findings', authorize('radiologist', 'admin'), c.summariseFindings);
router.post('/:id/summarise-diagnosis', authorize('radiologist', 'admin'), c.summariseDiagnosis);
router.post('/:id/classify-tags', authorize('radiologist', 'admin'), c.classifyTags);
router.post('/:id/reason', authorize('radiologist', 'admin'), c.reasonCase);
router.post('/:id/second-opinion', authorize('radiologist', 'admin'), c.secondOpinionCase);
router.post('/:id/agent', authorize('radiologist', 'admin'), c.agentCase);
router.post('/:id/lay-summary', authorize('radiologist', 'admin'), c.laySummaryCase);
router.post('/:id/chart-findings', authorize('radiologist', 'admin'), c.rewriteChartFindings);
router.post('/:id/follow-up', authorize('doctor', 'radiologist', 'admin'), c.updateFollowUp);
router.delete('/:id', authorize('admin'), c.deleteCase);

module.exports = router;
