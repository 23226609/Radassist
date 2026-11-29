#!/usr/bin/env node
// scripts/download-test-dcm.js
//
// Download N fresh, unseen MIMIC-CXR 2.1.0 DICOM (.dcm) files from PhysioNet
// for local testing, skipping any DICOMs or subjects already downloaded/imported.
//
// Uses your ~/.netrc PhysioNet credentials (same session-cookie flow as
// backend/scripts/fetch-mimic-films.js) and saves into a gitignored folder.
//
// Usage:
//   node backend/scripts/download-test-dcm.js                 # 30 files -> data/test-dcm-30
//   node backend/scripts/download-test-dcm.js --count 30 --out data/test-dcm-30

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CXR_BASE = 'https://physionet.org/files/mimic-cxr/2.1.0/';
const COOKIE_FILE = '/tmp/pn-cookie-header';
const WORKERS = 3;

function parseArgs(argv) {
  const out = { count: 30, outDir: path.join(ROOT, 'data', 'test-dcm-30') };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--count' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n > 0) out.count = Math.floor(n);
      i += 1;
    } else if (a === '--out' && argv[i + 1]) {
      out.outDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return out;
}

function isDicomFile(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < 100_000) return false;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(132);
    const n = fs.readSync(fd, buf, 0, 132, 0);
    fs.closeSync(fd);
    return n >= 132 && buf.slice(128, 132).toString('ascii') === 'DICM';
  } catch {
    return false;
  }
}

function netrcLogin() {
  const netrcPath = process.env.NETRC || path.join(os.homedir(), '.netrc');
  if (!fs.existsSync(netrcPath)) {
    throw new Error(`No ${netrcPath} found. Add:\n  machine physionet.org login YOUR_USER password YOUR_PASSWORD`);
  }
  const text = fs.readFileSync(netrcPath, 'utf8');
  // Supports both single-line and multi-line .netrc entries.
  const single = text.match(/machine\s+physionet\.org[^\n]*login\s+(\S+)\s+password\s+(\S+)/);
  if (single) return { login: single[1], password: single[2] };
  const block = text.match(/machine\s+physionet\.org([\s\S]*?)(?:\nmachine\s|$)/);
  if (block) {
    const login = (block[1].match(/\blogin\s+(\S+)/) || [])[1];
    const password = (block[1].match(/\bpassword\s+(\S+)/) || [])[1];
    if (login && password) return { login, password };
  }
  throw new Error(`No physionet.org credentials found in ${netrcPath}`);
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => resolve({ status, out, err }));
  });
}

let refreshing = null;
async function refreshCookie() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const { login, password } = netrcLogin();
    const jar = '/tmp/pn-cj.txt';
    const htmlPath = '/tmp/pn-login.html';
    const hdr = '/tmp/pn-login-hdr.txt';
    await run('/usr/bin/curl', ['-sS', '-c', jar, '-b', jar, '-A', 'Mozilla/5.0', '-o', htmlPath, 'https://physionet.org/login/']);
    const html = fs.readFileSync(htmlPath, 'utf8');
    const csrf = (html.match(/name="csrfmiddlewaretoken" value="([^"]+)"/) || [])[1];
    if (!csrf) throw new Error('PhysioNet login page had no CSRF token');
    const cfg = path.join(os.tmpdir(), `pn-login-${process.pid}.cfg`);
    fs.writeFileSync(cfg, [
      'silent',
      'show-error',
      `cookie = ${jar}`,
      `cookie-jar = ${jar}`,
      'user-agent = Mozilla/5.0',
      'referer = https://physionet.org/login/',
      `dump-header = ${hdr}`,
      'output = /dev/null',
      `data-urlencode = "csrfmiddlewaretoken=${csrf}"`,
      `data-urlencode = "username=${login}"`,
      `data-urlencode = "password=${password}"`,
      'data-urlencode = "next=/content/mimic-cxr/2.1.0/"',
      'data-urlencode = "remember=on"',
      'url = "https://physionet.org/login/"',
    ].join('\n'), { mode: 0o600 });
    try {
      await run('/usr/bin/curl', ['-sS', '-K', cfg]);
    } finally {
      fs.rmSync(cfg, { force: true });
    }
    const headers = fs.readFileSync(hdr, 'utf8');
    const sid = (headers.match(/sessionid=([^;\s]+)/) || [])[1];
    const token = (headers.match(/csrftoken=([^;\s]+)/) || [])[1] || '';
    if (!sid) throw new Error('PhysioNet login did not return a session (check ~/.netrc credentials)');
    fs.writeFileSync(COOKIE_FILE, `sessionid=${sid}; csrftoken=${token}`, { mode: 0o600 });
    console.log('Signed in to PhysioNet.');
  })().finally(() => { refreshing = null; });
  return refreshing;
}

function cookieHeader() {
  if (!fs.existsSync(COOKIE_FILE)) return '';
  return fs.readFileSync(COOKIE_FILE, 'utf8').replace(/\s+/g, '');
}

function curlDownload(url, dest) {
  return new Promise((resolve) => {
    const args = [
      '-L', '--retry', '4', '--retry-delay', '3', '-C', '-',
      '-H', `Cookie: ${cookieHeader()}`,
      '-A', 'Mozilla/5.0',
      '--output', dest,
      '-w', '%{http_code}',
      url,
    ];
    const child = spawn('/usr/bin/curl', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let code = '';
    child.stdout.on('data', (d) => { code += d; });
    child.on('close', (status) => resolve({ status, code: code.trim() }));
  });
}

async function ensureCookie() {
  if (!cookieHeader()) await refreshCookie();
}

async function ensureRecordList() {
  const candidates = [
    path.join(ROOT, 'data', 'mimic', 'metadata', 'cxr-record-list.csv.gz'),
    path.join(ROOT, 'data', 'mimic (1)', 'metadata', 'cxr-record-list.csv.gz'),
    '/tmp/mimic-cxr-record-list.csv.gz',
  ];
  for (const file of candidates) {
    try {
      if (fs.statSync(file).size > 100_000) return file;
    } catch { /* try next */ }
  }

  await ensureCookie();
  const dest = '/tmp/mimic-cxr-record-list.csv.gz';
  const part = `${dest}.part`;
  console.log('Downloading cxr-record-list.csv.gz from PhysioNet...');
  let res = await curlDownload(`${CXR_BASE}cxr-record-list.csv.gz`, part);
  if (res.code === '403' || res.code === '401') {
    await refreshCookie();
    fs.rmSync(part, { force: true });
    res = await curlDownload(`${CXR_BASE}cxr-record-list.csv.gz`, part);
  }
  if (res.code !== '200' && res.code !== '206') {
    fs.rmSync(part, { force: true });
    throw new Error(`Could not download cxr-record-list.csv.gz (HTTP ${res.code || res.status})`);
  }
  fs.renameSync(part, dest);
  return dest;
}

function collectExistingIds(outDir) {
  const seenDicoms = new Set();
  const seenSubjects = new Set();

  const dicomDirs = [
    path.join(ROOT, 'data', 'mimic', 'dicom'),
    path.join(ROOT, 'data', 'mimic (1)', 'dicom'),
    outDir,
  ];
  for (const dir of dicomDirs) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith('.dcm')) seenDicoms.add(name.slice(0, -4));
      }
    } catch { /* dir may not exist */ }
  }

  const selectionPaths = [
    path.join(ROOT, 'data', 'mimic', 'plan', 'selection.json'),
    path.join(ROOT, 'data', 'mimic (1)', 'plan', 'selection.json'),
  ];
  for (const file of selectionPaths) {
    try {
      const { selection } = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const s of selection || []) {
        if (s.subjectId) seenSubjects.add(String(s.subjectId));
        if (s.dicomId) seenDicoms.add(String(s.dicomId));
      }
    } catch { /* optional */ }
  }

  return { seenDicoms, seenSubjects };
}

async function pickUnseenCandidates(recordFile, { seenDicoms, seenSubjects, want }) {
  const raw = fs.createReadStream(recordFile);
  const input = /\.gz$/i.test(recordFile) ? raw.pipe(zlib.createGunzip()) : raw;
  const lines = readline.createInterface({ input, crlfDelay: Infinity });

  let header = null;
  const picked = [];
  const usedSubjects = new Set(seenSubjects);

  for await (const line of lines) {
    if (!line.trim()) continue;
    const cols = line.split(',');
    if (!header) {
      header = cols.map((c) => c.trim());
      continue;
    }
    const row = {};
    header.forEach((h, i) => { row[h] = (cols[i] || '').trim(); });
    const subjectId = row.subject_id;
    const studyId = row.study_id;
    const dicomId = row.dicom_id;
    const relPath = row.path;
    if (!subjectId || !studyId || !dicomId || !relPath) continue;
    if (usedSubjects.has(subjectId) || seenDicoms.has(dicomId)) continue;

    usedSubjects.add(subjectId);
    picked.push({ subjectId, studyId, dicomId, relPath });
    if (picked.length >= want) break;
  }
  return picked;
}

async function downloadOne(entry, outDir) {
  const dest = path.join(outDir, `${entry.dicomId}.dcm`);
  if (isDicomFile(dest)) return dest;

  const part = `${dest}.part`;
  if (fs.existsSync(part) && !isDicomFile(part)) {
    const head = fs.readFileSync(part).slice(0, 32).toString('utf8');
    if (head.includes('<') || /dont have access/i.test(head)) fs.rmSync(part, { force: true });
  }

  let res = await curlDownload(`${CXR_BASE}${entry.relPath}`, part);
  if (res.code === '403' || res.code === '401') {
    await refreshCookie();
    fs.rmSync(part, { force: true });
    res = await curlDownload(`${CXR_BASE}${entry.relPath}`, part);
  }
  if (!isDicomFile(part)) {
    fs.rmSync(part, { force: true });
    throw new Error(`HTTP ${res.code || res.status} for ${entry.dicomId}.dcm`);
  }
  fs.renameSync(part, dest);
  return dest;
}

async function main() {
  const { count, outDir } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outDir, { recursive: true });

  const { seenDicoms, seenSubjects } = collectExistingIds(outDir);
  console.log(`Skipping ${seenDicoms.size} existing DICOMs and ${seenSubjects.size} existing subjects.`);

  const recordFile = await ensureRecordList();
  // Pick a few extra spares in case a download fails.
  const candidates = await pickUnseenCandidates(recordFile, {
    seenDicoms,
    seenSubjects,
    want: count + 10,
  });

  if (candidates.length < count) {
    throw new Error(`Only found ${candidates.length} unseen candidates in ${recordFile}`);
  }

  await ensureCookie();
  console.log(`Downloading ${count} fresh DICOM files to ${path.relative(ROOT, outDir)}/ (${WORKERS} workers)...`);

  let cursor = 0;
  const downloaded = [];
  let failed = 0;

  async function worker() {
    while (downloaded.length < count && cursor < candidates.length) {
      const entry = candidates[cursor];
      cursor += 1;
      try {
        const file = await downloadOne(entry, outDir);
        if (downloaded.length < count) {
          downloaded.push({
            ...entry,
            filename: path.basename(file),
            sizeBytes: fs.statSync(file).size,
          });
          console.log(`[${downloaded.length}/${count}] ${path.basename(file)} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
        } else {
          fs.rmSync(file, { force: true });
        }
      } catch (err) {
        failed += 1;
        console.warn(`  skip ${entry.dicomId}: ${err.message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: WORKERS }, () => worker()));

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify({ downloadedAt: new Date().toISOString(), count: downloaded.length, files: downloaded }, null, 2)}\n`);
  console.log(`\nDone: ${downloaded.length} DICOM files saved in ${outDir} (${failed} failed).`);
  console.log(`Manifest: ${manifestPath}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
