// The bell and the notifications page. The list data is stubbed; grouping itself is tested on the server.

import assert from "node:assert";
import { parseHTML } from "linkedom";

const { window, document } = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
globalThis.window = window;
globalThis.document = document;
globalThis.Node = window.Node;
globalThis.Event = window.Event;
globalThis.CustomEvent = window.CustomEvent;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const intervals = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  intervals.push(ms);
  const id = realSetInterval(fn, ms, ...rest);
  if (id && id.unref) id.unref();
  return id;
};

const posts = [];
globalThis.fetch = async (url, opts = {}) => {
  if (String(opts.method || "GET").toUpperCase() === "POST") posts.push(String(url));
  return {
    ok: true,
    status: 200,
    headers: { get: () => "" },
    json: async () => ({
      success: true,
      unread: 4,
      page: 1,
      pages: 1,
      total: 2,
      notifications: [
        {
          id: "urgent-1",
          eventType: "urgent",
          caseId: "CASE-U",
          title: "Urgent case",
          message: "Case CASE-U was marked urgent.",
          urgent: true,
          read: false,
          createdAt: "2026-11-29T02:00:00.000Z",
          count: 1,
        },
        {
          id: "new-1",
          eventType: "case_registered",
          caseId: "CASE-3",
          title: "New case",
          message: "3 new cases",
          urgent: false,
          read: false,
          createdAt: "2026-11-29T01:00:00.000Z",
          count: 3,
        },
        {
          id: "draft-1",
          eventType: "draft_ready",
          caseId: "CASE-D",
          title: "Draft ready",
          message: "A draft is ready for review for case CASE-D.",
          urgent: false,
          read: false,
          createdAt: "2026-11-29T00:30:00.000Z",
          count: 1,
        },
        {
          id: "endorsed-1",
          eventType: "endorsed",
          caseId: "CASE-E",
          title: "Report endorsed",
          message: "The report for case CASE-E was endorsed.",
          urgent: false,
          read: true,
          createdAt: "2026-11-28T00:30:00.000Z",
          count: 1,
        },
      ],
    }),
  };
};

const { state, setPage } = await import("../src/state.js");
const { Shell } = await import("../src/components/header.js");
const { renderNotificationsPage } = await import("../src/components/notifications.js");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed++;
  } catch (err) {
    console.log(`  \u2717 ${name}\n      ${err.message}`);
    failed++;
  }
}

function wait() {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

state.user = { role: "radiologist", userId: "u1", name: "Dr Test" };
state.page = "dashboard";

console.log("\n=== notification centre UI ===");

const { root } = Shell({ onLogout() {} });
document.body.appendChild(root);

await wait();

await test("the header bell shows the unread count and opens the notifications page", () => {
  const bell = root.querySelector("#notification-bell");
  assert.ok(bell, "bell missing");
  assert.equal(root.querySelector("#notification-count").textContent, "4");
  assert.ok(intervals.includes(60000), `poll interval was ${intervals.join(",")}`);
  bell.dispatchEvent(new window.Event("click"));
  assert.equal(state.page, "notifications");
});

state.page = "notifications";
const target = document.createElement("div");
document.body.appendChild(target);
renderNotificationsPage({ target });
await wait();

await test("urgent rows are red and first, and 3 new cases is one purple row", () => {
  const box = target.querySelector("#notifications");
  assert.ok(box);
  assert.ok(box.className.includes("w-full"));
  assert.ok(box.className.includes("max-w-3xl"));
  assert.ok(box.className.includes("px-3"));
  assert.equal(box.querySelector("table"), null);
  const rows = [...box.querySelectorAll("article")];
  assert.equal(rows.length, 4);
  assert.equal(rows[0].dataset.urgent, "1");
  assert.ok(rows[0].className.includes("border-red-600"));
  assert.ok(rows[0].className.includes("bg-red-50"));
  const draft = box.querySelector('[data-event="draft_ready"]');
  const endorsed = box.querySelector('[data-event="endorsed"]');
  assert.ok(draft.className.includes("border-blue-500"));
  assert.ok(draft.className.includes("bg-blue-50"));
  assert.ok(endorsed.className.includes("border-green-500"));
  assert.ok(endorsed.className.includes("bg-green-50"));
  assert.equal(rows[1].dataset.event, "case_registered");
  assert.equal(rows[1].dataset.count, "3");
  assert.ok(rows[1].textContent.includes("3 new cases"));
  assert.ok(rows[1].className.includes("border-purple-500"));
  assert.ok(rows[1].className.includes("bg-purple-50"));
  assert.ok(box.querySelector("#notification-read-all"));
  assert.ok(rows[1].querySelector(".notification-mark"));
});

await test("opening a notification goes to that case, and Mark as read calls the server", () => {
  const row = target.querySelector('[data-event="case_registered"]');
  row.querySelector("button").dispatchEvent(new window.Event("click"));
  assert.equal(state.page, "review");
  assert.equal(state.selectedCaseId, "CASE-3");
  const before = posts.length;
  row.querySelector(".notification-mark").dispatchEvent(new window.Event("click"));
  assert.ok(posts.length > before);
});

await test("a patient notification opens their own report", async () => {
  state.user = { role: "patient", userId: "p1", name: "Mei Chen" };
  setPage("notifications");
  const patientTarget = document.createElement("div");
  renderNotificationsPage({ target: patientTarget });
  return wait().then(() => {
    const row = patientTarget.querySelector('[data-event="case_registered"]');
    row.querySelector("button").dispatchEvent(new window.Event("click"));
    assert.equal(state.page, "my-reports");
    assert.equal(state.selectedCaseId, "CASE-3");
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
