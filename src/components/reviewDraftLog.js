// src/components/reviewDraftLog.js
// Collapsible AI vs. manual attribution draft log rendered on the radiologist review page.

import { el } from "../dom.js";

export function draftLogCard({ editLog = [], showLog, openLogKey, onToggleShow, onToggleEntry }) {
  if (!editLog.length) return null;
  return el("div", { class: "card shrink-0 !p-0" },
    el("button", {
      id: "toggle-log",
      type: "button",
      class: "flex w-full items-center justify-between gap-2 px-3 py-2 text-left",
      "aria-expanded": showLog ? "true" : "false",
      onClick: onToggleShow,
    },
      el("span", { class: "text-sm font-bold text-slate-900" },
        `Draft log (AI vs manual) · ${editLog.length}`),
      el("span", { class: "text-xs font-semibold text-ha-blue" }, showLog ? "Hide" : "Show")
    ),
    showLog && el("div", { class: "max-h-48 overflow-y-auto border-t border-slate-200 px-3 pb-2" },
      el("p", { class: "mt-2 text-xs text-slate-500" },
        "Shown while editing. The signed report the doctor sees has no source tags."
      ),
      el("ul", { class: "mt-2 space-y-2 text-sm" },
        ...editLog.slice(-12).reverse().map((row, index) => {
          const key = String(row._id || row.at || index);
          const open = openLogKey === key;
          const changes = Array.isArray(row.changes) ? row.changes : [];
          return el("li", { class: "border-b border-slate-100 pb-2 last:border-0" },
            el("button", {
              type: "button",
              class: "flex w-full gap-2 text-left",
              onClick: () => onToggleEntry(open ? "" : key),
            },
              el("b", {
                class: row.kind === "ai"
                  ? "rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-ha-blue"
                  : "rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-slate-700",
              }, row.kind === "ai" ? "AI" : "Manual"),
              el("span", { class: "min-w-0 text-slate-700" },
                row.summary || "",
                el("span", { class: "mt-0.5 block text-xs text-slate-400" },
                  [row.userName, row.at && new Date(row.at).toLocaleString(), open ? "Hide detail" : "Show what changed"].filter(Boolean).join(" · ")
                )
              )
            ),
            open && el("div", { class: "mt-2 space-y-1 pl-2 text-xs" },
              changes.length
                ? changes.map((change) => {
                    const title = change.action === "added" ? "Added" : change.action === "removed" ? "Removed" : "Edited";
                    const tone = change.action === "added"
                      ? "text-green-800"
                      : change.action === "removed"
                        ? "text-red-800"
                        : "text-slate-800";
                    const body = change.action === "edited"
                      ? `${change.before || "—"} → ${change.after || "—"}`
                      : (change.after || change.before || "");
                    return el("p", { class: tone },
                      el("b", {}, `${title}${change.label ? ` · ${change.label}` : ""}: `),
                      body
                    );
                  })
                : el("p", { class: "text-slate-500" }, "This entry has no line-by-line detail.")
            )
          );
        })
      )
    )
  );
}
