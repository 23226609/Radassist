// backend/utils/clinicalAutomation.js
// Clinical automation helpers:
// 1. High-risk / critical finding detection for urgent escalation.
// 2. Follow-up / repeat-imaging extraction from endorsed reports.
// 3. Automatic EHR clinical context assembly when referring indication is missing.

const CRITICAL_PATTERNS = [
  { re: /\btension\s+pneumothorax\b/i, label: 'Tension pneumothorax' },
  { re: /\bpneumothorax\b/i, label: 'Pneumothorax' },
  { re: /\b(?:large|massive)\s+(?:(?:left|right|bilateral)\s+)?(?:pleural\s+)?effusion\b/i, label: 'Large pleural effusion' },
  { re: /\bpneumoperitoneum\b|\bfree\s+(?:subdiaphragmatic\s+)?air\b/i, label: 'Free air / pneumoperitoneum' },
  { re: /\bsepsis\b|\bseptic\b/i, label: 'Suspected sepsis' },
];

const FOLLOW_UP_TRIGGER_RE = /\b(?:follow[- ]?up|repeat|re-?evaluate|re-?assess|recommend(?:ed|s)?|suggest(?:ed|s)?|advise[ds]?|interval)\b/i;
const FOLLOW_UP_NEGATION_RE = /\b(?:no|not|without|neither)\b[^.]{0,35}\b(?:follow[- ]?up|repeat|further\s+imaging|recommend(?:ed)?|indicated|needed|necessary|required)\b/i;
const FOLLOW_UP_TARGET_RE = /\b(?:cxr|chest\s+x-?ray|chest\s+radiograph|ct(?:\s+chest|\s+thorax)?|hrct|ultrasound|echo(?:cardiogram)?|imaging|film|weeks?|months?|days?|clinic|specialist|pulmonology|respiratory)\b/i;
const TIMEFRAME_RE = /\b(?:in\s+)?(\d{1,2}\s*(?:[-–to]+\s*\d{1,2}\s*)?(?:days?|weeks?|months?|years?))\b/i;
const THINKING_XML_RE = /<thinking>[\s\S]*?(?:<\/thinking>|$)/gi;
const THINKING_HEAD_RE = /(^|\n)([ \t]*#*\s*Thinking\s*:?[ \t]*\n[\s\S]*?)(?=\n[ \t]*#*\s*(?:Findings|Impression|Conclusion|COMMENT|Radiologist remarks|Clinician-added findings)\s*:?[ \t]*\n|$)/gi;
const REMARKS_RE = /(^|\n)[ \t]*#*\s*Radiologist remarks\s*:?[ \t]*\n[\s\S]*$/i;

function stripHiddenSections(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(THINKING_XML_RE, '')
    .replace(THINKING_HEAD_RE, '$1')
    .replace(REMARKS_RE, '$1')
    .trim();
}

function squash(v, max = 300) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Detect critical findings in abnormal tags (ignoring negated/normal sentences).
 * @param {Array<{text?: string, abnormal?: boolean}>} tags
 * @returns {{ urgent: boolean, reasons: string[] }}
 */
function detectCriticalFindings(tags = []) {
  const abnormalText = (Array.isArray(tags) ? tags : [])
    .filter((t) => t && t.abnormal && String(t.text || '').trim())
    .map((t) => t.text)
    .join(' ');
  if (!abnormalText) return { urgent: false, reasons: [] };

  const reasons = [];
  for (const { re, label } of CRITICAL_PATTERNS) {
    if (re.test(abnormalText) && !reasons.includes(label)) {
      reasons.push(label);
    }
  }
  return { urgent: reasons.length > 0, reasons };
}

/**
 * Extract follow-up / further imaging recommendation from COMMENT or report text.
 * @param {string} comment
 * @param {string} reportText
 * @returns {{ recommended: boolean, summary: string, timeframe: string, modality: string }}
 */
function extractFollowUp(comment = '', reportText = '') {
  const cleanReport = stripHiddenSections(reportText);
  const cleanComment = stripHiddenSections(comment);
  const candidates = [
    ...cleanComment.split(/\n+|(?<=[.!?])\s+/),
    ...cleanReport.split(/\n+|(?<=[.!?])\s+/),
  ]
    .map((s) => squash(s.replace(/^[-–—•]\s*/, ''), 240))
    .filter(Boolean);

  for (const line of candidates) {
    if (FOLLOW_UP_NEGATION_RE.test(line)) continue;
    if (FOLLOW_UP_TRIGGER_RE.test(line) && FOLLOW_UP_TARGET_RE.test(line)) {
      const tfMatch = line.match(TIMEFRAME_RE);
      let modality = 'Follow-up';
      if (/\b(?:hrct|ct\b)/i.test(line)) modality = 'CT Chest';
      else if (/\b(?:cxr|chest\s+x-?ray|chest\s+radiograph|film)\b/i.test(line)) modality = 'Repeat CXR';
      else if (/\bultrasound\b/i.test(line)) modality = 'Ultrasound';
      return {
        recommended: true,
        summary: line,
        timeframe: tfMatch ? tfMatch[1] : '',
        modality,
      };
    }
  }
  return { recommended: false, summary: '', timeframe: '', modality: '' };
}

/**
 * Build a concise clinical context line from patient EHR when referring indication is blank.
 * @param {object|null} patient
 * @returns {string}
 */
function buildClinicalContextFromPatient(patient) {
  if (!patient) return '';
  const parts = [];
  const hist = squash(patient.history, 160);
  if (hist && !/^not recorded$/i.test(hist)) {
    parts.push(`History: ${hist}`);
  }
  if (Array.isArray(patient.labResults)) {
    const abnormalLabs = patient.labResults
      .filter((l) => l && l.abnormal && l.testName)
      .slice(-3)
      .map((l) => `${l.testName} ${l.value || ''}${l.unit ? ` ${l.unit}` : ''}`.trim());
    if (abnormalLabs.length) {
      parts.push(`Abnormal labs: ${abnormalLabs.join(', ')}`);
    }
  } else {
    const labText = squash(patient.labResults, 160);
    if (labText && !/^not recorded$/i.test(labText)) {
      parts.push(`Labs: ${labText}`);
    }
  }
  const obs = Array.isArray(patient.observations) ? patient.observations : [];
  const latestObs = obs[obs.length - 1];
  if (latestObs) {
    const vitals = [];
    const temp = latestObs.temp ?? latestObs.temperature;
    const spo2 = latestObs.spo2;
    const rr = latestObs.rr ?? latestObs.respiratoryRate;
    const hr = latestObs.hr ?? latestObs.heartRate;
    const sbp = latestObs.sbp ?? latestObs.systolicBp;
    if (temp != null && String(temp).trim() !== '') vitals.push(`Temp ${temp}°C`);
    if (spo2 != null && String(spo2).trim() !== '') vitals.push(`SpO2 ${spo2}%`);
    if (rr != null && String(rr).trim() !== '') vitals.push(`RR ${rr}/min`);
    if (hr != null && String(hr).trim() !== '') vitals.push(`HR ${hr} bpm`);
    if (sbp != null && String(sbp).trim() !== '') vitals.push(`SBP ${sbp} mmHg`);
    if (vitals.length) parts.push(`Latest vitals: ${vitals.join(', ')}`);
  }
  return parts.join(' | ');
}

module.exports = {
  detectCriticalFindings,
  extractFollowUp,
  buildClinicalContextFromPatient,
};
