// Role helpers. `nurse` is treated as technician for leftover demo accounts.

export function roleOf(user) {
  const r = typeof user === "string" ? user : user?.role;
  if (r === "nurse") return "technician";
  return r || "";
}

export function isAdmin(user) {
  return roleOf(user) === "admin";
}

export function isTechnician(user) {
  return roleOf(user) === "technician";
}

export function isReferringDoctor(user) {
  return roleOf(user) === "doctor";
}

export function isPatient(user) {
  return roleOf(user) === "patient";
}

// A patient can open their appointments, their reports, and their own notifications. Any other page asks for My reports instead.
export const PATIENT_PAGES = ["my-appointments", "my-reports", "notifications"];
export function allowedPage(user, page) {
  return isPatient(user) && !PATIENT_PAGES.includes(page) ? "my-reports" : page;
}

// Each role lands on the screen it starts its workflow from.
export function defaultPage(user) {
  const r = roleOf(user);
  if (r === "patient") return "my-reports";
  if (r === "technician") return "requests";
  if (r === "doctor") return "patients";
  return "dashboard";
}

export function canRequestExam(user) {
  const r = roleOf(user);
  return r === "doctor" || r === "admin";
}

export function canUpload(user) {
  const r = roleOf(user);
  return r === "technician" || r === "admin";
}

export function canArrangeLab(user) {
  const r = roleOf(user);
  return r === "doctor" || r === "technician" || r === "radiologist" || r === "admin";
}

export function canEditPatient(user) {
  const r = roleOf(user);
  return r === "technician" || r === "radiologist" || r === "admin";
}

export function canEditReport(user) {
  const r = roleOf(user);
  return r === "radiologist" || r === "admin";
}

export function canRunAi(user) {
  return canEditReport(user);
}

export function canSeeAudit(user) {
  return isAdmin(user);
}

export function canSeeDrafts(user) {
  return !isReferringDoctor(user);
}

export function canExport(user) {
  return canEditReport(user) || isReferringDoctor(user);
}
