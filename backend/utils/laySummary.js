// utils/laySummary.js
//
// A plain-language summary of an ENDORSED report, in English and in formal written Traditional Chinese.
//
//   - It is made only after endorsement. A draft report never gets one (queueLaySummary refuses it).
//   - The model reads ONE thing: the endorsed report text. Not the X-ray, not the Second Reader, not the
//     agent's evidence, not the chart.
//   - New shape per language: findings (bullets with status), plain_explanation, questions_for_doctor,
//     when_to_seek_help, glossary. Older summaries still stored as found/meaning/next/help remain readable.
//   - The model's answer is checked in code and thrown away if it breaks a rule. It gets one second try;
//     if that fails too, nothing is saved.
//   - The fixed disclaimer is added by this code, never by the model.
//
// Same Azure OpenAI setup as the Second Reader (AZURE_OPENAI_* in backend/.env, deployment gpt-4.1-mini).

const crypto = require('crypto');
const Case = require('../models/Case');
const azureFindings = require('./azureFindings');
const addAuditLog = require('./auditLogger');

const MAX_ENGLISH_WORDS = 180;
const MAX_CHINESE_CHARS = 420;
const MIN_CHINESE_CHARS = 40;
const STALE_MS = 3 * 60 * 1000;
const STATUSES = new Set(['follow_up', 'normal']);

const DISCLAIMER = {
  english: 'This is an explanation aid, not a diagnosis. If you are worried, speak to your doctor.',
  traditionalChinese: '本摘要僅供參考，並非診斷。如有擔心，請諮詢醫生。',
};

// Older summaries used these four string parts. Kept for checks that still name them.
const PARTS = ['found', 'meaning', 'next', 'help'];

const PROMPT = `You write a short plain-language summary of a chest X-ray report for the patient, in two languages. The text you are given is the radiologist's endorsed report. It is your only source.

Return JSON only, in exactly this shape:
{"english":{"findings":[{"text":"","status":"follow_up|normal"}],"plain_explanation":"","questions_for_doctor":["",""],"when_to_seek_help":"","glossary":[{"term":"","definition":""}]},"traditionalChinese":{"findings":[{"text":"","status":"follow_up|normal"}],"plain_explanation":"","questions_for_doctor":["",""],"when_to_seek_help":"","glossary":[{"term":"","definition":""}]}}

Fields, in both languages:
- findings: 2–6 concise bullet items. Each has text (one short sentence) and status: "follow_up" if the patient should discuss it, or "normal" if it is reassuring. Use only what the report says. If the report is normal, every item may be "normal".
- plain_explanation: a short overall explanation of what the findings mean together. Do NOT repeat the exact sentences from findings.
- questions_for_doctor: 2 or 3 specific questions the patient can ask at follow-up, tailored to THIS report. Never invent a disease the report does not name.
- when_to_seek_help: red-flag symptoms only (for example difficulty breathing, chest pain, a high fever, coughing up blood, feeling much worse) and say to see a doctor or go to the emergency department. Do not name a disease the report does not name.
- glossary: 2–5 key medical terms that appear in the original report, each with a short plain-language definition. Skip the glossary (empty array) only when the report has no medical terms.

Rules for both languages:
- Use only the report. Never invent a finding, a measurement, a number, a diagnosis or a treatment. Do not add a diagnosis the report does not state. If the report says the X-ray is normal, say so.
- Do not copy medical jargon into findings or plain_explanation. If a medical word is needed, explain it.
- The English and the Chinese must say the same thing, with matching findings statuses and the same glossary terms (translated).
- Do not write the disclaimer. It is added for you.

English: simple words a person with no medical training understands. At most 160 words in total over findings, plain_explanation, questions_for_doctor and when_to_seek_help (glossary is not counted).

Traditional Chinese: formal written Traditional Chinese (書面語), as used in Hong Kong government, legal and hospital documents. Use traditional characters only, never simplified. Never use spoken Cantonese (口語): do not write 唔係, 咗, 嘅, 咁, 嘢, 哋, 啲, 喺, 冇, 佢, 睇. Write 不是, 了, 的, 這樣, 沒有, 他/她, 在, 看 instead. Avoid raw medical jargon in findings and plain_explanation; explain terms the way a patient leaflet would (for example prefer everyday wording over 主動脈鈣化 alone). At most 380 characters in total over findings, plain_explanation, questions_for_doctor and when_to_seek_help (glossary is not counted).`;

// ---------------------------------------------------------------------------
// Checks on what the model returns
// ---------------------------------------------------------------------------

const wordsOf = (text) => String(text || '').trim().split(/\s+/).filter(Boolean);
const charsOf = (text) => String(text || '').replace(/\s+/g, '').length;

// Words that belong to spoken Cantonese and not to written Chinese.
// 係 is spoken unless it is part of formal compounds like 關係 / 聯係 / 係數 / 維係 / 體係.
const SPOKEN = /[唔咗嘅咁嘢哋啲喺嚟咩啫睇乜俾畀嗰噉冇佢哩囉㗎嘥]|(?<![關聯維體])係(?!數)|點解|邊度|而家|呢個|呢啲|嗰個/u;
// Characters that exist only in simplified Chinese (deduplicated; excludes 后 which can appear in formal traditional compounds).
const SIMPLIFIED = /[这们为说没发医结诊现还对时会样来过问题应该关见观记报热气脏阴显处让请详细体检术须种个东车长门问开间]/u;

function isLegacyLang(obj) {
  return obj && typeof obj.found === 'string' && !Array.isArray(obj.findings);
}

function narrativeText(obj) {
  if (!obj) return '';
  if (isLegacyLang(obj)) return PARTS.map((k) => obj[k]).join(' ');
  const findings = Array.isArray(obj.findings) ? obj.findings.map((f) => f?.text).join(' ') : '';
  const questions = Array.isArray(obj.questions_for_doctor) ? obj.questions_for_doctor.join(' ') : '';
  return [findings, obj.plain_explanation, questions, obj.when_to_seek_help].join(' ');
}

function problemsWithLegacy(en, zh, reportText) {
  const problems = [];
  const missing = (obj, label) => PARTS.filter((k) => typeof obj?.[k] !== 'string' || !obj[k].trim()).map((k) => `${label}.${k} is missing`);
  problems.push(...missing(en, 'english'), ...missing(zh, 'traditionalChinese'));
  if (problems.length) return problems;
  return lengthAndLanguageProblems(narrativeText(en), narrativeText(zh), reportText);
}

function glossaryText(obj) {
  if (!Array.isArray(obj?.glossary)) return '';
  return obj.glossary.map((g) => `${g?.term || ''} ${g?.definition || ''}`).join(' ');
}

function problemsWithNew(en, zh, reportText) {
  const problems = [];
  for (const [obj, label] of [[en, 'english'], [zh, 'traditionalChinese']]) {
    if (!Array.isArray(obj?.findings) || !obj.findings.length) problems.push(`${label}.findings is missing`);
    else {
      obj.findings.forEach((f, i) => {
        if (typeof f?.text !== 'string' || !f.text.trim()) problems.push(`${label}.findings[${i}].text is missing`);
        if (!STATUSES.has(f?.status)) problems.push(`${label}.findings[${i}].status must be follow_up or normal`);
      });
    }
    if (typeof obj?.plain_explanation !== 'string' || !obj.plain_explanation.trim()) problems.push(`${label}.plain_explanation is missing`);
    if (!Array.isArray(obj?.questions_for_doctor) || obj.questions_for_doctor.length < 2 || obj.questions_for_doctor.length > 3) {
      problems.push(`${label}.questions_for_doctor must have 2 or 3 items`);
    } else {
      obj.questions_for_doctor.forEach((q, i) => {
        if (typeof q !== 'string' || !q.trim()) problems.push(`${label}.questions_for_doctor[${i}] is missing`);
      });
    }
    if (typeof obj?.when_to_seek_help !== 'string' || !obj.when_to_seek_help.trim()) problems.push(`${label}.when_to_seek_help is missing`);
    if (!Array.isArray(obj?.glossary)) problems.push(`${label}.glossary is missing`);
    else {
      obj.glossary.forEach((g, i) => {
        if (typeof g?.term !== 'string' || !g.term.trim()) problems.push(`${label}.glossary[${i}].term is missing`);
        if (typeof g?.definition !== 'string' || !g.definition.trim()) problems.push(`${label}.glossary[${i}].definition is missing`);
      });
      if (obj.glossary.length > 5) problems.push(`${label}.glossary has too many items`);
    }
  }
  if (problems.length) return problems;
  return lengthAndLanguageProblems(narrativeText(en), narrativeText(zh), reportText, glossaryText(en), glossaryText(zh));
}

function lengthAndLanguageProblems(enText, zhText, reportText, enGlossary = '', zhGlossary = '') {
  const problems = [];
  if (wordsOf(enText).length > MAX_ENGLISH_WORDS) problems.push(`the English is ${wordsOf(enText).length} words; it must be under ${MAX_ENGLISH_WORDS + 1}`);
  if (charsOf(zhText) > MAX_CHINESE_CHARS) problems.push(`the Chinese is ${charsOf(zhText)} characters; it must be under ${MAX_CHINESE_CHARS + 1}`);
  if (charsOf(zhText) < MIN_CHINESE_CHARS) problems.push('the Chinese is too short to be the four parts');
  const fullEn = `${enText} ${enGlossary}`.trim();
  const fullZh = `${zhText} ${zhGlossary}`.trim();
  if (/[\u4e00-\u9fff]/.test(fullEn)) problems.push('the English contains Chinese characters');
  if (SPOKEN.test(fullZh)) problems.push(`the Chinese uses spoken Cantonese (${(fullZh.match(SPOKEN) || [])[0]}); use formal written Chinese (書面語)`);
  if (SIMPLIFIED.test(fullZh)) problems.push(`the Chinese uses a simplified character (${(fullZh.match(SIMPLIFIED) || [])[0]}); use traditional characters`);
  const inReport = new Set((String(reportText).match(/\d+(?:\.\d+)?/g) || []));
  for (const n of new Set((`${fullEn} ${fullZh}`).match(/\d+(?:\.\d+)?/g) || [])) {
    if (!inReport.has(n)) problems.push(`the number ${n} is not in the report`);
  }
  return problems;
}

function problemsWith(value, reportText) {
  const en = value?.english;
  const zh = value?.traditionalChinese;
  if (!en || !zh) return ['english or traditionalChinese is missing'];
  if (isLegacyLang(en) || isLegacyLang(zh)) return problemsWithLegacy(en, zh, reportText);
  return problemsWithNew(en, zh, reportText);
}

function cleanLegacy(obj) {
  const out = {};
  for (const k of PARTS) out[k] = String(obj[k]).replace(/\s+/g, ' ').trim();
  return out;
}

function cleanNew(obj) {
  return {
    findings: (obj.findings || []).map((f) => ({
      text: String(f.text || '').replace(/\s+/g, ' ').trim(),
      status: STATUSES.has(f.status) ? f.status : 'follow_up',
    })).filter((f) => f.text),
    plain_explanation: String(obj.plain_explanation || '').replace(/\s+/g, ' ').trim(),
    questions_for_doctor: (obj.questions_for_doctor || []).map((q) => String(q || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 3),
    when_to_seek_help: String(obj.when_to_seek_help || '').replace(/\s+/g, ' ').trim(),
    glossary: (obj.glossary || []).map((g) => ({
      term: String(g.term || '').replace(/\s+/g, ' ').trim(),
      definition: String(g.definition || '').replace(/\s+/g, ' ').trim(),
    })).filter((g) => g.term && g.definition).slice(0, 5),
  };
}

function cleanLang(obj) {
  return isLegacyLang(obj) ? cleanLegacy(obj) : cleanNew(obj);
}

/**
 * Write the two summaries for one endorsed report.
 * @param {{ reportText: string }} input  the endorsed report text, and nothing else
 * @returns {Promise<{ english: object, traditionalChinese: object }>}
 */
async function generateLaySummary({ reportText } = {}, { chat = azureFindings.chatJson } = {}) {
  const text = azureFindings.clinicalReportText(reportText || '');
  if (!text) throw new Error('There is no report text to summarise.');

  let problems = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = `Endorsed report:\n${text}${problems.length ? `\n\nYour last answer broke these rules. Fix them:\n- ${problems.join('\n- ')}` : ''}`;
    const reply = await chat(PROMPT, user, 1800, 0.2);
    problems = problemsWith(reply, text);
    if (!problems.length) {
      return {
        english: { ...cleanLang(reply.english), disclaimer: DISCLAIMER.english },
        traditionalChinese: { ...cleanLang(reply.traditionalChinese), disclaimer: DISCLAIMER.traditionalChinese },
      };
    }
  }
  throw new Error(`The summary broke the rules and was not saved: ${problems.join('; ')}`);
}

// ---------------------------------------------------------------------------
// Running it for a case
// ---------------------------------------------------------------------------

const hashOf = (text) => crypto.createHash('sha1').update(text).digest('hex');
const endorsedText = (c) => azureFindings.clinicalReportText(c?.reportText || '');

async function runLaySummary(caseId, reportText, hash, userId, deps, claimAt) {
  try {
    const summary = await generateLaySummary({ reportText }, deps);
    const filter = { caseId, status: 'finalized' };
    if (claimAt) filter.laySummaryAt = claimAt;
    const saved = await Case.updateOne(
      filter,
      { $set: { laySummary: summary, laySummaryState: 'done', laySummaryError: '', laySummaryAt: new Date(), laySummaryFor: hash } }
    );
    if (!saved.modifiedCount) return 'done';
    await addAuditLog(userId, 'LAY_SUMMARY', `Lay summary written for ${caseId}`, caseId, null, 'done');
    Promise.resolve(require('./notificationCentre').onLaySummary(caseId)).catch((err) => console.error('[notifications]', err.message));
    return 'done';
  } catch (err) {
    const filter = { caseId, status: 'finalized' };
    if (claimAt) filter.laySummaryAt = claimAt;
    await Case.updateOne(
      filter,
      { $set: { laySummaryState: 'failed', laySummaryError: String(err.message || 'failed').slice(0, 400), laySummaryAt: new Date() } }
    ).catch(() => {});
    await addAuditLog(userId, 'LAY_SUMMARY', `Lay summary failed for ${caseId}: ${err.message}`, caseId, null, 'failed');
    return 'failed';
  }
}

/**
 * Start the lay summary for an endorsed case. A draft case never gets one: it returns '' and does nothing.
 * A case that already has a finished summary for this same report is left alone unless `force`.
 * @param {object} c  Case document or plain object (caseId, status, reportText, laySummaryState, laySummaryFor)
 * @param {{ userId?: string, force?: boolean, wait?: boolean }} [opts]
 *   wait: resolve when the summary is written (the retry button); otherwise it runs in the background.
 * @returns {Promise<string>} the state the case is now in
 */
async function queueLaySummary(c, { userId, force = false, wait = false } = {}, deps = {}) {
  if (!c?.caseId || c.status !== 'finalized') return '';
  const text = endorsedText(c);
  if (!text) return c.laySummaryState || '';
  const hash = hashOf(text);
  if (!force && c.laySummaryState === 'done' && c.laySummaryFor === hash) return 'done';

  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_MS);
  if (!azureFindings.isConfigured() && !deps.chat) {
    await Case.updateOne(
      { caseId: c.caseId, status: 'finalized', laySummaryState: { $in: ['', null, 'unavailable'] } },
      { $set: { laySummaryState: 'unavailable' } }
    );
    return 'unavailable';
  }

  // Claimed in the database first, so two requests at once write it once.
  const claimable = [
    { laySummaryState: { $ne: 'running' } },
    { laySummaryState: 'running', $or: [{ laySummaryAt: { $lt: staleBefore } }, { laySummaryAt: null }] },
  ];
  const claim = await Case.updateOne(
    { caseId: c.caseId, status: 'finalized', $or: claimable },
    { $set: { laySummaryState: 'running', laySummaryAt: now, laySummaryError: '' } }
  );
  if (!claim.modifiedCount) return 'running';

  const job = runLaySummary(c.caseId, c.reportText, hash, userId, deps, now);
  if (wait) return job;
  job.catch((err) => console.error('[laySummary] could not save:', err.message));
  return 'running';
}

module.exports = {
  generateLaySummary,
  queueLaySummary,
  problemsWith,
  DISCLAIMER,
  PARTS,
  MAX_ENGLISH_WORDS,
  MAX_CHINESE_CHARS,
};
