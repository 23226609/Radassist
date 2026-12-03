// utils/aiService.js
// Forward uploaded X-ray to the FastAPI middleware (middleware.py)
// which handles: scratch-file write -> mlx_vlm server -> report text.
// We pass the file bytes back to the middleware so it can re-stream them to the
// AI server — this keeps the Node backend thin and avoids duplicating logic.

const fs = require('fs');
const path = require('path');

const AI_BASE_URL = process.env.AI_BASE_URL || 'http://localhost:8001';

/**
 * Run CURV with the official system text, the user line, and the film.
 * Chart fields are still posted so the call shape stays stable; CURV does not use them.
 * @param {{ imagePath: string, patientId?: string, age?: string, sex?: string, history?: string }} opts
 * @returns {Promise<{report: string, findings: Array<object>}>}
 */
async function analyzeXray({ imagePath, patientId, age, sex, history }) {
  let fileBuffer;
  try {
    fileBuffer = await fs.promises.readFile(imagePath);
  } catch {
    throw new Error(`AI service: image not found at ${imagePath}`);
  }

  const filename = path.basename(imagePath) || 'xray.jpg';
  const ext = path.extname(filename).toLowerCase();
  const mime = ext === '.png'
    ? 'image/png'
    : ext === '.webp'
      ? 'image/webp'
      : ext === '.dcm'
        ? 'application/dicom'
        : 'image/jpeg';

  const blob = new Blob([fileBuffer], { type: mime });
  const form = new FormData();
  form.append('file', blob, filename);
  form.append('patientId', patientId || '');
  form.append('age', age || '');
  form.append('sex', sex || '');
  form.append('history', history || '');

  const headers = {};
  const secret = String(process.env.MIDDLEWARE_SECRET || '').trim();
  if (secret) headers['X-Middleware-Secret'] = secret;

  const res = await fetch(`${AI_BASE_URL}/analyze`, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(180_000),
  });

  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail || ''; } catch (_) { /* ignore */ }
    throw new Error(`AI middleware ${res.status} ${res.statusText}${detail ? ': ' + detail : ''}`);
  }

  const data = await res.json();
  // Middleware returns { report, findings, ... } — pull both pieces out.
  const report = data?.report || data?.report_text || data?.choices?.[0]?.message?.content || '';
  const findings = Array.isArray(data?.findings) ? data.findings : [];
  if (!report.trim()) {
    throw new Error('AI middleware returned an empty report.');
  }
  return { report: report.trim(), findings };
}

module.exports = { analyzeXray };
