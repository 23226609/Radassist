// The notification list. The server returns only this user's rows, already grouped.
// Urgent rows stay separate and come first. Patients never receive drafts.

import { el, mount } from "../dom.js";
import { state, setPage, replaceQuery } from "../state.js";
import { api } from "../api.js";
import { roleOf } from "../lib/roles.js";
import { refreshNotificationBell } from "./header.js";

const TONE = {
  draft_ready: "border-blue-500 bg-blue-50",
  endorsed: "border-green-500 bg-green-50",
  case_registered: "border-purple-500 bg-purple-50",
  lay_summary: "border-teal-500 bg-teal-50",
};

function toneOf(item) {
  if (item.urgent || item.eventType === "urgent") return "border-red-600 bg-red-50";
  return TONE[item.eventType] || "border-slate-300 bg-white";
}

function when(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function openNote(item) {
  const role = roleOf(state.user);
  if (!item.caseId) return;
  if (role === "patient") {
    setPage("my-reports", { selectedCaseId: item.caseId, patientBrowse: false });
    return;
  }
  if (role === "technician") {
    setPage("requests");
    return;
  }
  setPage("review", { selectedCaseId: item.caseId });
}

export function renderNotificationsPage({ target }) {
  let rows = [];
  let page = Math.max(1, Number(state.query?.page) || 1);
  let pages = 1;
  let loading = true;
  let error = "";

  async function load(nextPage = page) {
    loading = true;
    error = "";
    paint();
    try {
      const data = await api.listNotifications({ page: nextPage, limit: 20 });
      rows = Array.isArray(data.notifications) ? data.notifications : [];
      page = data.page || nextPage;
      pages = data.pages || 1;
      if (state.page === "notifications") replaceQuery(page > 1 ? { page: String(page), limit: "20" } : {});
      refreshNotificationBell();
    } catch (err) {
      error = err.message || "Could not load notifications.";
      rows = [];
    } finally {
      loading = false;
      paint();
    }
  }

  async function markOne(item) {
    try {
      await api.markNotificationRead(item.id);
      await load(page);
    } catch (err) {
      error = err.message || "Could not mark that as read.";
      paint();
    }
  }

  async function markAll() {
    try {
      await api.markAllNotificationsRead();
      await load(1);
    } catch (err) {
      error = err.message || "Could not mark them as read.";
      paint();
    }
  }

  function paint() {
    const zh = roleOf(state.user) === "patient" && state.patientLang === "traditionalChinese";
    mount(target, el("div", { id: "notifications", class: "mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col gap-3 overflow-y-auto px-3 py-4" },
      el("div", { class: "flex flex-wrap items-center justify-between gap-2" },
        el("h1", { class: "text-xl font-bold text-slate-900" }, zh ? "通知" : "Notifications"),
        el("button", {
          id: "notification-read-all",
          type: "button",
          class: "rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50",
          onClick: markAll,
        }, zh ? "全部標為已讀" : "Mark all as read")
      ),
      loading ? el("p", { class: "text-sm text-slate-500" }, zh ? "載入中…" : "Loading…") : null,
      error ? el("p", { id: "notifications-error", class: "rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" }, error) : null,
      !loading && !error && !rows.length
        ? el("p", { id: "notifications-empty", class: "rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-600" }, zh ? "暫時沒有通知。" : "No notifications.")
        : null,
      el("div", { id: "notification-list", class: "flex flex-col gap-2" },
        ...rows.map((item) => el("article", {
          class: `w-full max-w-full rounded-xl border border-l-4 p-3 ${toneOf(item)}`,
          dataset: { event: item.eventType, urgent: item.urgent ? "1" : "0", count: String(item.count || 1) },
        },
          el("button", {
            type: "button",
            class: "w-full max-w-full text-left",
            onClick: () => openNote(item),
          },
            el("p", { class: `text-sm text-slate-900 ${item.read ? "" : "font-semibold"}` }, item.title),
            el("p", { class: "mt-1 break-words text-sm text-slate-700" }, item.message)
          ),
          el("div", { class: "mt-2 flex flex-wrap items-center justify-between gap-2" },
            el("span", { class: "text-xs text-slate-500" }, when(item.createdAt)),
            item.read
              ? el("span", { class: "text-xs text-slate-400" }, zh ? "已讀" : "Read")
              : el("button", {
                  type: "button",
                  class: "notification-mark rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700",
                  onClick: () => markOne(item),
                }, zh ? "標為已讀" : "Mark as read")
          )
        ))
      ),
      pages > 1
        ? el("div", { class: "flex flex-wrap items-center gap-2 text-xs" },
            el("button", {
              type: "button",
              class: "rounded border border-slate-300 bg-white px-2 py-1 disabled:opacity-40",
              disabled: page <= 1,
              onClick: () => load(page - 1),
            }, zh ? "上一頁" : "Previous"),
            el("span", {}, zh ? `第 ${page} / ${pages} 頁` : `Page ${page} of ${pages}`),
            el("button", {
              type: "button",
              class: "rounded border border-slate-300 bg-white px-2 py-1 disabled:opacity-40",
              disabled: page >= pages,
              onClick: () => load(page + 1),
            }, zh ? "下一頁" : "Next")
          )
        : null
    ));
  }

  load(page);
}
