#!/usr/bin/env node
// scripts/group-mimic-history.js
//
// Reassign existing finalized MIMIC-CXR cases so that:
//   1. Each non-MIMIC demo/hospital patient receives 2-3 finalized MIMIC cases
//      as past history (skipping automated E2E/LIVETEST records).
//   2. The remaining MIMIC cases are consolidated into PT-MIMIC-* patients so
//      every kept PT-MIMIC-* patient has 2-3 finalized MIMIC cases.
//   3. Assigned MIMIC cases get staggered past finalizedAt / createdAt / examinedAt
//      dates so priorReportsText() and the patient chart show a clear timeline.
//   4. Emptied PT-MIMIC-* patient records (0 cases) are removed when --prune is set.
//
// Usage:
//   node backend/scripts/group-mimic-history.js            # dry run
//   node backend/scripts/group-mimic-history.js --apply --prune

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const connectDB = require('../config/db');
const Case = require('../models/Case');
const Patient = require('../models/Patient');

const TEST_PATIENT_RE = /^(ZZ-LIVETEST-|PT-E2E-)/i;

// Deterministic past dates staggered across 2024-2026 so priorReportsText()
// (which sorts by finalizedAt desc, up to 3 reports) displays distinct dates.
function staggeredDate(slotIndex, totalSlots, patientSeed) {
  // Base anchor: 2026-09-01 UTC; older slots step back ~5-7 months each.
  const anchorMs = Date.UTC(2026, 8, 1, 9, 0, 0);
  const stepDays = 165;
  const jitterDays = (patientSeed * 17 + slotIndex * 11) % 35;
  const daysBack = (totalSlots - 1 - slotIndex) * stepDays + jitterDays + 45;
  return new Date(anchorMs - daysBack * 24 * 60 * 60 * 1000);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');
  const prune = args.has('--prune');

  await connectDB();

  const allPatients = await Patient.find({}).lean();
  const allCases = await Case.find(Case.OWNED).select('caseId patientId status createdAt finalizedAt examinedAt').lean();

  const nonMimicTargets = allPatients
    .filter((p) => !/^PT-MIMIC-/.test(p.patientId) && !TEST_PATIENT_RE.test(p.patientId))
    .sort((a, b) => a.patientId.localeCompare(b.patientId));

  // Identify PT-MIMIC-* patients that already have any non-MIMIC case (must be kept).
  const mimicWithNonMimicCase = new Set(
    allCases
      .filter((c) => /^PT-MIMIC-/.test(c.patientId) && !/^CASE-MIMIC-/.test(c.caseId))
      .map((c) => c.patientId),
  );

  const mimicCases = allCases
    .filter((c) => /^CASE-MIMIC-/.test(c.caseId))
    .sort((a, b) => a.caseId.localeCompare(b.caseId));

  const mimicPatientsById = new Map(
    allPatients
      .filter((p) => /^PT-MIMIC-/.test(p.patientId))
      .map((p) => [p.patientId, p]),
  );

  // Separate MIMIC cases belonging to must-keep PT-MIMIC-* patients so they stay put.
  const lockedMimicCases = [];
  const poolCases = [];
  for (const c of mimicCases) {
    if (mimicWithNonMimicCase.has(c.patientId)) lockedMimicCases.push(c);
    else poolCases.push(c);
  }

  // Plan: assign 2-3 MIMIC cases to each non-MIMIC demo patient.
  const assignments = new Map(); // targetPatientId -> { patient, cases: [] }
  for (const p of nonMimicTargets) {
    assignments.set(p.patientId, { patient: p, cases: [] });
  }

  let cursor = 0;
  for (let i = 0; i < nonMimicTargets.length; i += 1) {
    const target = nonMimicTargets[i];
    const want = i % 2 === 0 ? 3 : 2; // alternating 3 and 2
    for (let k = 0; k < want && cursor < poolCases.length; k += 1) {
      assignments.get(target.patientId).cases.push(poolCases[cursor]);
      cursor += 1;
    }
  }

  // Remaining pool cases + locked cases -> group into PT-MIMIC-* patients (2-3 each).
  const remaining = poolCases.slice(cursor);

  // First, seed kept PT-MIMIC-* patients that have locked cases.
  const keptMimicOrder = [];
  for (const pid of [...mimicWithNonMimicCase].sort()) {
    const p = mimicPatientsById.get(pid);
    if (!p) continue;
    const own = lockedMimicCases.filter((c) => c.patientId === pid);
    assignments.set(pid, { patient: p, cases: [...own] });
    keptMimicOrder.push(pid);
  }

  // Top up those locked PT-MIMIC-* patients to 3 MIMIC cases.
  let rIdx = 0;
  for (const pid of keptMimicOrder) {
    const entry = assignments.get(pid);
    while (entry.cases.length < 3 && rIdx < remaining.length) {
      entry.cases.push(remaining[rIdx]);
      rIdx += 1;
    }
  }

  // Now group the rest of `remaining` into kept PT-MIMIC-* patients of 2-3 cases each.
  const leftover = remaining.slice(rIdx);
  // Choose group sizes of 2 or 3 that sum exactly to leftover.length.
  const groupSizes = [];
  let rem = leftover.length;
  let toggle = 0;
  while (rem > 0) {
    if (rem === 4) {
      groupSizes.push(2, 2);
      rem = 0;
    } else if (rem === 2 || rem === 3) {
      groupSizes.push(rem);
      rem = 0;
    } else if (rem === 1) {
      // Should not happen with the 4-guard above, fallback: add to last group.
      if (groupSizes.length) groupSizes[groupSizes.length - 1] += 1;
      rem = 0;
    } else {
      const sz = toggle % 2 === 0 ? 3 : 2;
      toggle += 1;
      groupSizes.push(sz);
      rem -= sz;
    }
  }

  let lIdx = 0;
  for (const sz of groupSizes) {
    const slice = leftover.slice(lIdx, lIdx + sz);
    lIdx += sz;
    if (!slice.length) continue;
    // Use the first case's original PT-MIMIC-* patient as the host so at least 1 case stays with its original patient.
    const hostId = slice[0].patientId;
    const hostPatient = mimicPatientsById.get(hostId) || {
      patientId: hostId,
      firstName: '',
      middleName: '',
      lastName: '',
      name: '',
      age: '',
      sex: '',
    };
    if (!assignments.has(hostId)) {
      assignments.set(hostId, { patient: hostPatient, cases: [] });
    }
    assignments.get(hostId).cases.push(...slice);
  }

  // Compute updates and emptied PT-MIMIC-* patients.
  const keptPatientIds = new Set(assignments.keys());
  const emptiedMimicPatients = [...mimicPatientsById.keys()].filter(
    (pid) => !keptPatientIds.has(pid) && !mimicWithNonMimicCase.has(pid),
  );

  const demoCount = nonMimicTargets.length;
  const demoAssigned = nonMimicTargets.reduce((sum, p) => sum + assignments.get(p.patientId).cases.length, 0);
  const keptMimicCount = [...assignments.keys()].filter((pid) => /^PT-MIMIC-/.test(pid)).length;
  const mimicAssigned = [...assignments.entries()]
    .filter(([pid]) => /^PT-MIMIC-/.test(pid))
    .reduce((sum, [, v]) => sum + v.cases.length, 0);

  console.log(`${apply ? 'APPLY' : 'DRY RUN'} summary:`);
  console.log(`  Demo/hospital patients updated: ${demoCount} (receiving ${demoAssigned} MIMIC cases, 2-3 each)`);
  console.log(`  Kept PT-MIMIC-* patients:       ${keptMimicCount} (holding ${mimicAssigned} MIMIC cases, 2-3 each)`);
  console.log(`  Total MIMIC cases accounted:    ${demoAssigned + mimicAssigned} / ${mimicCases.length}`);
  console.log(`  Emptied PT-MIMIC-* patients:    ${emptiedMimicPatients.length}${prune ? ' (will be deleted)' : ' (kept; pass --prune to delete)'}`);

  if (!apply) {
    console.log('\nNothing was modified. Re-run with --apply (and optionally --prune) to commit.');
    await connectDB.disconnectDB();
    return;
  }

  let updatedCases = 0;
  let patientSeed = 0;
  for (const [targetId, { patient, cases }] of assignments.entries()) {
    patientSeed += 1;
    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      const when = staggeredDate(i, cases.length, patientSeed);
      const $set = {
        patientId: targetId,
        firstName: patient.firstName || '',
        middleName: patient.middleName || '',
        lastName: patient.lastName || '',
        patientName: patient.name || '',
        status: 'finalized',
        finalizedAt: when,
        createdAt: when,
        examinedAt: when,
      };
      if (patient.age) $set.age = patient.age;
      if (patient.sex) $set.sex = patient.sex;

      // Use the raw collection so Mongoose timestamps don't overwrite createdAt.
      await Case.collection.updateOne({ caseId: c.caseId }, { $set });
      updatedCases += 1;
    }
  }

  let deletedPatients = 0;
  if (prune && emptiedMimicPatients.length) {
    // Double-check each candidate truly has 0 cases before deleting.
    const stillUsed = new Set(
      await Case.distinct('patientId', { patientId: { $in: emptiedMimicPatients } }),
    );
    const safeToDelete = emptiedMimicPatients.filter((pid) => !stillUsed.has(pid));
    if (safeToDelete.length) {
      const res = await Patient.deleteMany({ patientId: { $in: safeToDelete } });
      deletedPatients = res.deletedCount || 0;
    }
  }

  console.log(`\nDone: updated ${updatedCases} MIMIC cases, deleted ${deletedPatients} empty PT-MIMIC-* patients.`);
  await connectDB.disconnectDB();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
