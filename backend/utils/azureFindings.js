// utils/azureFindings.js
//
// Turns a free-text radiology report (and, when we have it, the X-ray itself)
// into a short list of structured findings using Azure OpenAI, so the review
// page list shows a few clean cards with boxes over the right anatomy.
//
// Configuration (backend/.env) — see docs/azure-findings.md for setup:
//   AZURE_OPENAI_ENDPOINT    https://<resource>.openai.azure.com
//   AZURE_OPENAI_KEY         resource key
//   AZURE_OPENAI_DEPLOYMENT  deployment name, e.g. gpt-4.1-mini
//
// When these are unset the feature stays switched off and the app keeps using
// the local parser, so the project still runs with no Azure account at all.

const { scoreConfidence } = require('./confidence');

const API_VERSION = process.env.AZURE_OPENAI_API_VERSION || '2024-10-21';
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const PATTERNS = ['Nodular', 'Diffuse', 'Linear', 'Ground-glass', 'Consolidation', 'Other'];

// Fallback anatomical regions for a standard adult PA/AP chest X-ray, as
// [left%, top%, width%, height%]. Used only when Azure did not return a
// usable box — most often because there was no image to send.
const ZONES = {
  right_upper_lung: [8, 6, 34, 18],
  left_upper_lung: [58, 6, 34, 18],
  right_mid_lung: [8, 24, 34, 18],
  left_mid_lung: [58, 24, 34, 18],
  right_lower_lung: [8, 42, 34, 22],
  left_lower_lung: [58, 42, 34, 22],
  both_lungs: [6, 12, 88, 60],
  heart: [30, 46, 38, 32],
  mediastinum: [36, 10, 28, 60],
  hila: [26, 34, 46, 18],
  trachea: [42, 3, 16, 18],
  right_diaphragm: [8, 66, 34, 14],
  left_diaphragm: [58, 66, 34, 14],
  both_diaphragms: [8, 66, 84, 14],
  spine: [42, 6, 16, 78],
  right_chest_wall: [2, 8, 18, 78],
  left_chest_wall: [80, 8, 18, 78],
  pulmonary_vessels: [14, 20, 72, 48],
  whole_chest: [4, 4, 92, 90],
};
const ZONE_KEYS = Object.keys(ZONES);

const SYSTEM_PROMPT = `You summarise a chest X-ray report for a radiologist's review screen.

Return ONLY a JSON object of the form:
{"diagnosis":"...","findings":[{"label":"...","detail":"...","location":"...","size":"...","pattern":"...","imageSupport":0.0,"severity":"normal|minor|significant","zone":"...","bbox":[left,top,width,height]}]}

Rules:
- "diagnosis" is a short worklist label: 3–8 words, at most 50 characters.
  Use a noun phrase such as "Mild cardiomegaly" or "Right lower-lobe consolidation".
  Never write a sentence. Never start with "The chest X-ray". Never truncate mid-word.
  Use a normal/negative label only when the report itself says the study is
  normal or has no acute finding. Never replace a named abnormality with a
  stock normal phrase.
- Read the Findings section and the Impression or Conclusion section as one report.
  A sentence that appears only under Impression is still a finding and still needs a box.
  Also read a "Clinician-added findings" section when it is present.
  Ignore Thinking, reasoning, and Radiologist remarks.
- Return one finding for every distinct positive observation in those sections,
  up to 12, most important first. A sentence that only says something is
  absent ("no pleural effusion", "without edema", "no pneumothorax") is not
  its own finding and is not given a box.
- Two sentences may share one finding only when they describe the same
  observation in the same place. Do not hide a separate positive observation
  inside another finding's detail, and do not drop one because it was added later.
- Never emit two findings with the same label.
- A unilateral white-out / opaque hemithorax is ONE finding. Do not add a
  second card that only says the opposite lung is clear; put that in "detail".
- "label" is a short clinical phrase under 60 characters, e.g. "Clear lung fields" or "Cardiomegaly".
- "detail" is one sentence quoting what the report says.
- "location" is the anatomy in the report's own words, or "" if it does not say.
- "size" is a measurement only if the report states one, otherwise "".
- "pattern" is exactly one of: ${PATTERNS.join(', ')}.
- "imageSupport" is 0 to 1 for how clearly the ATTACHED X-ray shows this
  finding. Use this rubric, not a polite 1.0:
    0.25 region poorly seen or the finding is not visible on the film
    0.45 possible / subtle / only faintly suggested
    0.65 visible and consistent with the report
    0.80 clearly visible
    0.90 reserved for an unmistakable sign (large pneumothorax, obvious
         device, large effusion). Never use ≥ 0.90 for a routine "normal".
  If no image is attached, omit imageSupport.
- "severity" is "normal" when the sentence says the anatomy is clear, normal,
  or absent, including "no pleural effusion" and "without edema". A positive
  abnormality, device, fracture, or measurement is never "normal": use
  "minor" or "significant".
- "zone" is exactly one of: ${ZONE_KEYS.join(', ')}.
  Pick the zone using the PATIENT's right/left as stated in the report, not
  the viewer's right/left. Use "both_lungs" for bilateral lung findings,
  "heart" for cardiac silhouette / cardiomegaly, "pulmonary_vessels" for
  vascular/edema findings, and "whole_chest" only when nothing more specific
  applies.
- "bbox" is [left, top, width, height] as percentages of the radiograph
  (0-100), origin at the top-left of the film. On a standard PA/AP chest
  X-ray the patient's RIGHT is on the VIEWER'S LEFT.
  If an image is attached, LOOK AT THE IMAGE and draw each box over the
  actual anatomy that finding refers to (heart over the heart shadow, lungs
  over the lung fields, diaphragm over the hemidiaphragms). Do not stack
  identical small boxes in a corner. A bilateral finding may be one box
  spanning both sides. Minimum box size 8% in each direction.
- Only use information present in the report. Never invent a finding.
- If the report describes an entirely normal study, return a single finding
  summarising that, with a box over the whole thorax.
- Do not copy example phrases. The diagnosis and labels must come from the
  report in front of you.`;

function isConfigured() {
  return Boolean(
    process.env.AZURE_OPENAI_ENDPOINT &&
    process.env.AZURE_OPENAI_KEY &&
    process.env.AZURE_OPENAI_DEPLOYMENT
  );
}


// Accepts [left, top, width, height] in percent (or 0-1 fractions) and
// returns a box that fits on the film. Returns null if the input is unusable
// so the caller can fall back to an anatomical zone.
function clampBbox(raw) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  let [x, y, w, h] = raw.map(Number);
  if (![x, y, w, h].every(Number.isFinite)) return null;

  // A few models return 0-1 fractions even when asked for percentages.
  if ([x, y, w, h].every((v) => v >= 0 && v <= 1.5)) {
    x *= 100;
    y *= 100;
    w *= 100;
    h *= 100;
  }

  // Some models return [x1, y1, x2, y2]. Convert corners only when both look
  // like coordinates past (x, y) and treating them as width/height overflows.
  if ((x + w > 105 || y + h > 105) && w > x && h > y) {
    if (x + w > 105) w = w - x;
    if (y + h > 105) h = h - y;
  }

  x = Math.min(92, Math.max(0, x));
  y = Math.min(92, Math.max(0, y));
  w = Math.min(100 - x, Math.max(8, w));
  h = Math.min(100 - y, Math.max(8, h));
  return [Number(x.toFixed(1)), Number(y.toFixed(1)), Number(w.toFixed(1)), Number(h.toFixed(1))];
}

function jitteredBox(zoneKey, occurrence) {
  const [left, top, width, height] = ZONES[zoneKey] || ZONES.whole_chest;
  if (occurrence === 0) return [left, top, width, height];
  const dx = (occurrence % 3) * 4;
  const dy = Math.floor(occurrence / 3) * 4;
  return [
    Math.min(left + dx, 100 - width),
    Math.min(top + dy, 100 - height),
    width,
    height,
  ];
}

function namesAbnormality(text) {
  return /\b(effusion|pneumothorax|consolidat|opacit|atelecta|fracture|nodule|mass|edema|oedema|cardiomegaly|tube|device|white-?out|pneumonia|infiltrat|thickening|hernia|low lung volumes|volume loss|collapse|fibrosis)\b/i.test(String(text || ''));
}

function isDenial(text) {
  const sentences = String(text || '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  if (!sentences.length) return false;
  const hedgedExclusion = /\b(?:cannot\s+be\s+excluded|not\s+excluded|cannot\s+exclude|cannot\s+rule\s+out|not\s+ruled\s+out)\b/i;
  const denial = /\b(no|not|without|negative for|absence of|free of|no evidence of|no sign of|unremarkable|within normal limits|absent|cleared|resolved)\b/i;
  const postDenial = /^(?:resolved|cleared|absent|not\s+(?:seen|present|identified|detected)|negative)\b/i;
  return sentences.every((sentence) => {
    if (hedgedExclusion.test(sentence) && namesAbnormality(sentence)) return false;
    const clauses = sentence.split(/\s*(?:;|,|\b(?:but|however|although|while|without)\b)\s*/i).map((c) => c.trim()).filter(Boolean);
    // Re-check "without ..." explicitly: anything BEFORE "without" is not denied by "without".
    if (/\bwithout\b/i.test(sentence)) {
      const beforeWithout = sentence.split(/\bwithout\b/i)[0];
      if (namesAbnormality(beforeWithout) && !denial.test(beforeWithout)) return false;
    }
    return clauses.every((clause) => {
      if (!namesAbnormality(clause)) return true;
      const m = denial.exec(clause);
      if (!m) return false;
      const before = clause.slice(0, m.index);
      if (namesAbnormality(before) && !postDenial.test(clause.slice(m.index))) return false;
      return true;
    });
  });
}

function normalise(raw, zoneCounts) {
  const label = String(raw?.label || '').trim();
  if (!label) return null;

  const pattern = PATTERNS.find(
    (p) => p.toLowerCase() === String(raw?.pattern || '').trim().toLowerCase()
  ) || 'Other';

  let severity = ['normal', 'minor', 'significant'].includes(raw?.severity)
    ? raw.severity
    : 'minor';
  const said = `${label} ${raw?.detail || ''} ${raw?.location || ''}`;
  if (isDenial(said)) severity = 'normal';
  else if (severity === 'normal' && namesAbnormality(said)) severity = 'minor';

  const zone = ZONE_KEYS.includes(raw?.zone) ? raw.zone : 'whole_chest';
  const visionBox = clampBbox(raw?.bbox);
  let bbox;
  let bboxSource;
  if (visionBox) {
    bbox = visionBox;
    bboxSource = 'vision';
  } else {
    const occurrence = zoneCounts.get(zone) || 0;
    zoneCounts.set(zone, occurrence + 1);
    bbox = jitteredBox(zone, occurrence);
    bboxSource = 'zone';
  }

  const scored = scoreConfidence({
    label,
    detail: String(raw?.detail || '').trim(),
    severity,
    imageSupport: raw?.imageSupport,
    size: raw?.size,
    location: raw?.location,
  });

  return {
    label: label.slice(0, 80),
    confidence: scored.confidence,
    languageScore: scored.languageScore,
    imageSupport: scored.imageSupport,
    confidenceSource: scored.confidenceSource,
    bbox,
    bboxSource,
    location: String(raw?.location || '').trim().slice(0, 80),
    size: String(raw?.size || '').trim().slice(0, 40),
    pattern,
    severity,
    sentence: String(raw?.detail || '').trim().slice(0, 240),
    status: 'pending',
    source: 'Azure',
  };
}

function toDataUrl(image) {
  if (!image?.buffer?.length) return null;
  if (image.buffer.length > MAX_IMAGE_BYTES) return null;
  const mime = image.contentType || 'image/jpeg';
  if (!/^image\/(jpeg|jpg|png|webp|gif)$/i.test(mime)) return null;
  return `data:${mime};base64,${image.buffer.toString('base64')}`;
}

function parseDiagnosis(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  if (!text) return '';
  // Dashboard column — a short clinical label, never a cut-off sentence.
  const first = text.split(/[.\n]/)[0].trim();
  if (looksLikeProse(first)) return '';
  return first.slice(0, LABEL_MAX);
}

const LABEL_MAX = 50;
const GENERIC_NORMAL = /\bno acute cardiopulmonary (findings?|process|abnormalit(?:y|ies))\b/i;

function looksLikeProse(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (t.length > LABEL_MAX) return true;
  if (/^(the |this |there |it |findings\b|impression\b)/i.test(t)) return true;
  if (/\b(demonstrates|shows|reveals|indicates|compatible with|consistent with)\b/i.test(t)) return true;
  if ((t.match(/,/g) || []).length >= 2) return true;
  return false;
}

function isGenericNormal(text) {
  return GENERIC_NORMAL.test(String(text || ''));
}

function impressionFromReport(reportText) {
  const text = String(reportText || '');
  const block = text.match(/\b(?:impression|conclusion)\s*[:.\-]\s*([\s\S]+)/i);
  if (block) return parseDiagnosis(block[1].split(/\n/)[0]);
  // The stored layout ends with "COMMENT" and one "– conclusive line".
  const comment = text.match(/(?:^|\n)[ \t]*COMMENT[ \t]*\n+[ \t]*[–—-]?[ \t]*([^\n]+)/);
  return comment ? parseDiagnosis(comment[1]) : '';
}

function fallbackDiagnosis(reportText) {
  const text = String(reportText || '');
  if (isGenericNormal(text) || /\bnormal (chest|cardiac silhouette|lung volumes)\b/i.test(text)) {
    return 'Normal chest radiograph';
  }
  return '';
}

function whiteoutDiagnosis(reportText) {
  const t = clinicalReportText(reportText);
  const sentences = t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const pattern = /\b(?:white-?out|complete(?:ly)?\s+opacif(?:ied|ication)|total\s+opacification|opaque\s+hemithorax|opacified\s+hemithorax)\b[^.]{0,80}?\b(right|left)\b|\b(right|left)\b[^.]{0,40}?\b(?:hemithorax)\b[^.]{0,40}?\b(?:white-?out|opaque|complete(?:ly)?\s+opacif|opacif(?:ied|ication))|\b(right|left)\b[^.]{0,30}?\blung\b[^.]{0,30}?\b(?:white-?out|complete(?:ly)?\s+opacif)/i;
  const negated = /\b(?:no|without|absence of|no evidence of|free of|negative for)\b/i;
  for (const s of sentences) {
    const m = pattern.exec(s);
    if (!m) continue;
    const prefix = s.slice(Math.max(0, m.index - 32), m.index);
    if (negated.test(prefix)) continue;
    const side = String(m[1] || m[2] || m[3] || '').toLowerCase();
    if (side === 'right') return 'Right hemithorax white-out';
    if (side === 'left') return 'Left hemithorax white-out';
  }
  return '';
}

function pickDiagnosis(azureDiagnosis, findings = [], reportText = '') {
  const whiteout = whiteoutDiagnosis(reportText);
  if (whiteout) return whiteout;
  const azure = parseDiagnosis(azureDiagnosis);
  const impression = impressionFromReport(reportText);
  const labels = (Array.isArray(findings) ? findings : [])
    .map((f) => parseDiagnosis(f?.label || f?.sentence))
    .filter(Boolean);
  const specificImpression = impression && !isGenericNormal(impression) ? impression : '';
  const specificAzure = azure && !isGenericNormal(azure) ? azure : '';
  const specificLabel = labels.find((label) => label && !isGenericNormal(label));
  return specificImpression
    || specificAzure
    || specificLabel
    || azure
    || impression
    || labels[0]
    || fallbackDiagnosis(reportText);
}

function needsAzureDiagnosis(c = {}) {
  if (!String(c.reportText || '').trim()) return false;
  const d = String(c.diagnosis || '').trim();
  if (looksLikeProse(d)) return true;
  const impression = impressionFromReport(c.reportText);
  if (isGenericNormal(d) && impression && !isGenericNormal(impression)) return true;
  if (c.diagnosisSource === 'azure') return false;
  if (c.diagnosisSource === 'local') return true;
  if (!d) return true;
  if (/^(awaiting ai analysis|ai report)$/i.test(d)) return true;
  if (/^chest x[- ]?ray/i.test(d)) return true;
  return d.length > 90;
}

function parseFindingsList(parsed) {
  const list = Array.isArray(parsed) ? parsed : parsed?.findings;
  if (!Array.isArray(list)) throw new Error('Azure OpenAI response had no findings array.');
  const zoneCounts = new Map();
  return list.slice(0, 12).map((f) => normalise(f, zoneCounts)).filter(Boolean);
}

function parseSummary(content) {
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('Azure OpenAI did not return valid JSON.');
  }
  const findings = parseFindingsList(parsed);
  const diagnosis = pickDiagnosis(parsed?.diagnosis, findings, '');
  return { findings, diagnosis };
}

const DIAGNOSIS_PROMPT = `You write the Diagnosis column for a chest X-ray worklist.

Return ONLY JSON of the form: {"diagnosis":"..."}

Rules:
- One short worklist label: 3–8 words, at most 50 characters, a noun phrase.
- If the report names an abnormality, that abnormality IS the diagnosis
  (e.g. "Mild cardiomegaly", "Right lower-lobe pneumonia", "Left rib fracture").
- Use a normal/negative label only when the report itself states the study is
  normal or has no acute finding, e.g. "Normal chest radiograph".
- Do not copy a stock phrase. Do not ignore a named finding.
- Never write a sentence or start with "The chest X-ray". Never truncate mid-word.
- No report headings, no full paragraph, no markdown, no trailing period unless it is an abbreviation.`;

const CHART_PROMPT = `You write the Findings section of a patient's chart from a chest X-ray report that a radiologist has just endorsed.

Return ONLY JSON of the form:
{"findings":[{"label":"...","detail":"...","location":"...","severity":"normal|minor|significant"}]}

Rules:
- Read Findings and Impression. Include an observation that appears only in Impression.
- At most 12 findings, most clinically important first.
- Group two sentences only when they describe the same observation.
- "label" is a short clinical phrase under 60 characters, e.g. "Mild cardiomegaly".
- "detail" is one plain sentence a ward clinician can read, stating what the report says.
- "location" is the anatomy in the report's own words, or "" if it does not say.
- "severity" is "normal" for negative/normal statements, "minor" for incidental
  findings, "significant" for anything needing follow-up.
- Use only what the endorsed report states. Never invent or soften a finding.
- If the report describes a normal study, return a single finding saying so.`;

const THINKING_BLOCK = /(^|\n)([ \t]*#*\s*Thinking\s*:?[ \t]*\n[\s\S]*?)(?=\n[ \t]*#*\s*(?:Findings|Impression|Conclusion|COMMENT|Radiologist remarks|Clinician-added findings)\s*:?[ \t]*\n|$)/gi;
const REMARKS_BLOCK = /(^|\n)[ \t]*#*\s*Radiologist remarks\s*:?[ \t]*\n[\s\S]*$/i;

// Same rule as src/lib/reportExport.js: the model's reasoning is never part
// of the endorsed report.
function withoutThinking(reportText) {
  return String(reportText || '')
    .replace(/\r\n/g, '\n')
    .replace(THINKING_BLOCK, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Findings and Impression are what the radiologist edits. Thinking and
// remarks are not drawn on the film.
function clinicalReportText(reportText) {
  const text = withoutThinking(reportText).replace(REMARKS_BLOCK, '$1').replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

async function chatJson(systemPrompt, userContent, maxTokens, temperature = 0.3) {
  if (!isConfigured()) {
    throw new Error(
      'Azure OpenAI is not configured. Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_KEY ' +
      'and AZURE_OPENAI_DEPLOYMENT in backend/.env.'
    );
  }

  const endpoint = process.env.AZURE_OPENAI_ENDPOINT.replace(/\/+$/, '');
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const url = `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${API_VERSION}`;

  const payload = JSON.stringify({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
    temperature,
    max_tokens: maxTokens,
    response_format: { type: 'json_object' },
  });

  const maxAttempts = process.env.NODE_ENV === 'test' ? 1 : 3;
  let res;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': process.env.AZURE_OPENAI_KEY,
      },
      body: payload,
      signal: AbortSignal.timeout(90_000),
    });
    const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
    if (!retryable || attempt === maxAttempts) break;
    await res.body?.cancel?.().catch(() => {});
    const retryHeader = Number(res.headers?.get?.('retry-after'));
    const waitMs = Number.isFinite(retryHeader) && retryHeader > 0
      ? Math.min(retryHeader * 1000, 20_000)
      : attempt * 8_000;
    await new Promise((r) => setTimeout(r, waitMs));
  }

  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.error?.message || '';
    } catch { /* body was not JSON */ }
    throw new Error(`Azure OpenAI ${res.status} ${res.statusText}${detail ? `: ${detail}` : ''}`);
  }

  const body = await res.json();
  const content = body?.choices?.[0]?.message?.content || '';
  try {
    return JSON.parse(content);
  } catch {
    throw new Error('Azure OpenAI did not return valid JSON.');
  }
}

/**
 * Summarise a report into structured findings, using the X-ray pixels when
 * available so each card can sit over the matching anatomy.
 * @param {string} reportText
 * @param {{ buffer: Buffer, contentType?: string } | null} [image]
 * @returns {Promise<{ findings: Array<object>, diagnosis: string }>}
 */
async function summariseFindings(reportText, image = null) {
  const text = clinicalReportText(reportText);
  if (!text) throw new Error('This case has no report text to summarise.');

  const dataUrl = toDataUrl(image);
  const instruction = `${text}\n\nPlace a box for every distinct observation in Findings and in Impression. The attached image is this case's chest X-ray.`;
  const userContent = dataUrl
    ? [
        { type: 'text', text: instruction },
        { type: 'image_url', image_url: { url: dataUrl } },
      ]
    : instruction;

  const parsed = await chatJson(SYSTEM_PROMPT, userContent, 2000);
  const findings = parseFindingsList(parsed);
  const diagnosis = pickDiagnosis(
    parseDiagnosis(parsed?.diagnosis) || parseDiagnosis(findings[0]?.label),
    findings,
    text
  );
  return { findings, diagnosis };
}

const TAG_PROMPT = `You place boxes on a chest X-ray for a radiologist's review screen.

The user message lists sentences of an already-written report. Each has a "key".
Every listed sentence names an abnormality. Place exactly ONE box for each.

Return ONLY a JSON object of the form:
{"boxes":[{"key":"...","location":"...","size":"...","pattern":"...","imageSupport":0.0,"severity":"minor|significant","zone":"...","bbox":[left,top,width,height]}]}

Rules:
- One entry per listed key, using the key exactly as given. Never add a key
  that was not listed. Never return two boxes for one key.
- "location" is the anatomy in the sentence's own words, or "" if it does not say.
- "size" is a measurement only if the sentence states one, otherwise "".
- "pattern" is exactly one of: ${PATTERNS.join(', ')}.
- "imageSupport" is 0 to 1 for how clearly the ATTACHED X-ray shows this finding
  (0.25 poorly seen, 0.45 possible, 0.65 visible, 0.80 clear, 0.90 unmistakable).
  If no image is attached, omit imageSupport.
- "severity" is "minor" or "significant".
- "zone" is exactly one of: ${ZONE_KEYS.join(', ')}. Use the PATIENT's right/left
  as the sentence states it.
- "bbox" is [left, top, width, height] as percentages of the radiograph (0-100),
  origin at the top-left. On a standard PA/AP chest X-ray the patient's RIGHT is
  on the VIEWER'S LEFT. If an image is attached, LOOK AT IT and draw the box over
  the anatomy the sentence refers to. Minimum box size 8% in each direction.
- Never invent a finding and never rewrite a sentence.`;

// Abnormal sentences that still need a box from the vision pass. The
// cardiothoracic ratio sentence is boxed by the heart-size tool, a tag whose
// box the radiologist removed stays without one, and a normal sentence never
// gets one.
function tagsNeedingBoxes(tags) {
  return (Array.isArray(tags) ? tags : []).filter((t) => t
    && t.key
    && t.abnormal
    && !t.boxDeclined
    && t.kind !== 'ctr'
    && String(t.text || '').trim());
}

function parseTagBoxes(parsed, tags) {
  const list = Array.isArray(parsed) ? parsed : parsed?.boxes;
  if (!Array.isArray(list)) throw new Error('Azure OpenAI response had no boxes array.');
  const wanted = new Map(tagsNeedingBoxes(tags).map((t) => [t.key, t]));
  const seen = new Set();
  const zoneCounts = new Map();
  const out = [];
  for (const raw of list) {
    const key = String(raw?.key || '');
    const tag = wanted.get(key);
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    const row = normalise({ ...raw, label: tag.text.slice(0, 80), detail: tag.text }, zoneCounts);
    if (!row) continue;
    row.tagKey = key;
    row.label = tag.text.slice(0, 80);
    row.sentence = tag.text.slice(0, 240);
    out.push(row);
  }
  // A key Azure skipped still gets one anatomical box, so the abnormal
  // sentence is not left unmarked. The box is labelled as a zone estimate.
  for (const [key, tag] of wanted) {
    if (out.some((row) => row.tagKey === key)) continue;
    const row = normalise({ label: tag.text.slice(0, 80), detail: tag.text }, zoneCounts);
    if (!row) continue;
    row.tagKey = key;
    row.label = tag.text.slice(0, 80);
    row.sentence = tag.text.slice(0, 240);
    out.push(row);
  }
  return out;
}

/**
 * One film box for each abnormal sentence that needs one.
 * @param {Array<{key: string, text: string, abnormal: boolean}>} tags
 * @param {{ buffer: Buffer, contentType?: string } | null} [image]
 * @returns {Promise<{ boxes: Array<object> }>}
 */
async function placeTagBoxes(tags, image = null, options = {}) {
  const wanted = tagsNeedingBoxes(tags);
  if (!wanted.length) return { boxes: [] };
  const lines = JSON.stringify(wanted.map((t) => ({ key: t.key, sentence: t.text })), null, 1);
  const view = String(options.view || '').trim();
  const projection = view === 'Lateral'
    ? 'The attached image is a lateral chest X-ray. Draw each box on the anatomy visible on this lateral film. Do not assume a frontal PA layout.'
    : view
      ? `The attached image is a ${view} chest X-ray. On a frontal film the patient's right is on the viewer's left.`
      : "The attached image is this case's chest X-ray.";
  const instruction = `Place one box for each of these sentences:\n${lines}\n\n${projection}`;
  const dataUrl = toDataUrl(image);
  const userContent = dataUrl
    ? [{ type: 'text', text: instruction }, { type: 'image_url', image_url: { url: dataUrl } }]
    : instruction;
  const maxTokens = Math.min(3500, 500 + wanted.length * 250);
  const parsed = await chatJson(TAG_PROMPT, userContent, maxTokens, 0);
  return { boxes: parseTagBoxes(parsed, tags) };
}

/**
 * Short dashboard Diagnosis label from the report text only.
 * @param {string} reportText
 * @returns {Promise<string>}
 */
async function summariseDiagnosis(reportText) {
  const text = clinicalReportText(reportText);
  if (!text) throw new Error('This case has no report text to summarise.');
  const parsed = await chatJson(DIAGNOSIS_PROMPT, text, 200);
  const diagnosis = pickDiagnosis(parsed?.diagnosis, [], text);
  if (!diagnosis) throw new Error('Azure OpenAI did not return a diagnosis.');
  return diagnosis;
}

/**
 * Patient-chart findings from an endorsed report. Text only: the report is
 * signed, so the chart repeats what the radiologist wrote.
 * @param {string} reportText
 * @returns {Promise<Array<{label: string, detail: string, location: string, severity: string}>>}
 */
async function summariseChartFindings(reportText) {
  const text = clinicalReportText(reportText);
  if (!text) throw new Error('This case has no report text to summarise.');
  const parsed = await chatJson(CHART_PROMPT, text, 700);
  const list = Array.isArray(parsed?.findings) ? parsed.findings : [];
  const seen = new Set();
  const findings = [];
  for (const raw of list) {
    const label = String(raw?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    findings.push({
      label,
      detail: String(raw?.detail || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      location: String(raw?.location || '').trim().slice(0, 80),
      severity: ['normal', 'minor', 'significant'].includes(raw?.severity) ? raw.severity : 'minor',
    });
    if (findings.length === 12) break;
  }
  if (!findings.length) throw new Error('Azure AI did not return any findings for this report.');
  return findings;
}

// Labels whole sentences. A denial stays a denial even if the model marks it
// abnormal: "No pleural effusion or pneumothorax is present." is not a disease.
const SENTENCE_LABEL_PROMPT = `You label chest X-ray report sentences as normal or abnormal.
Return ONLY JSON: {"labels":[{"n":1,"abnormal":false}]}
Label every sentence, in the same order. n starts at 1.
abnormal is true only when the sentence says a finding is present. A hedge still counts (possible, cannot exclude), and so do a device, calcification, and degenerative change.
abnormal is false when the sentence only says a finding is absent, or says the appearance is normal, clear, unchanged, stable, or within normal limits.
"No pleural effusion or pneumothorax is present." is abnormal false.
Do not rewrite, split, or drop a sentence.`;

function applySentenceLabels(sentences, parsed, isNormal = () => false) {
  const list = (Array.isArray(sentences) ? sentences : [])
    .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const labels = Array.isArray(parsed?.labels) ? parsed.labels : [];
  const byN = new Map();
  for (const row of labels) {
    const n = Number(row?.n);
    if (Number.isFinite(n)) byN.set(n, row?.abnormal === true);
  }
  return list.map((text, i) => {
    const fromAzure = byN.has(i + 1);
    let abnormal = fromAzure ? byN.get(i + 1) : !isNormal(text);
    let source = fromAzure ? 'azure' : 'local';
    if (abnormal && isNormal(text)) {
      abnormal = false;
      source = fromAzure ? 'azure-denial' : source;
    }
    return { text, abnormal, source };
  });
}

/**
 * Azure labels each complete sentence normal or abnormal.
 * isNormal is the local denial check. A sentence it calls normal is not
 * flipped to abnormal. When Azure omits a sentence, that local check is used.
 * @param {string[]} sentences
 * @param {(text: string) => boolean} [isNormal]
 */
async function classifySentences(sentences, isNormal = () => false) {
  const list = (Array.isArray(sentences) ? sentences : [])
    .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!list.length) return [];
  const numbered = list.map((s, i) => `${i + 1}. ${s}`).join('\n');
  const parsed = await chatJson(SENTENCE_LABEL_PROMPT, numbered, Math.min(2000, 180 + list.length * 30), 0);
  return applySentenceLabels(list, parsed, isNormal);
}

module.exports = {
  summariseFindings,
  summariseDiagnosis,
  summariseChartFindings,
  classifySentences,
  applySentenceLabels,
  placeTagBoxes,
  parseTagBoxes,
  tagsNeedingBoxes,
  withoutThinking,
  clinicalReportText,
  isConfigured,
  chatJson,
  toDataUrl,
  API_VERSION,
  clampBbox,
  parseDiagnosis,
  pickDiagnosis,
  needsAzureDiagnosis,
  ZONES,
};
