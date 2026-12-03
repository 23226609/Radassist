// src/components/xrayBookingModal.js
// Calendar + time-slot modal for booking a chest X-ray from the patient chart.

import { el } from "../dom.js";
import { patientDisplayName } from "../lib/tags.js";
import { EXAMINATION, BODY_PART, RADIOGRAPHER, preparationFor } from "../../shared/radiologyRequest.js";

export const DAY_STYLE = {
  open: ["border-emerald-300 bg-emerald-50 hover:bg-emerald-100", "text-emerald-800"],
  few: ["border-amber-300 bg-amber-50 hover:bg-amber-100", "text-amber-800"],
  full: ["cursor-not-allowed border-red-200 bg-red-50", "text-red-700"],
  closed: ["cursor-not-allowed border-gray-200 bg-gray-100", "text-gray-500"],
  past: ["cursor-not-allowed border-gray-100 bg-gray-50 text-gray-400", "text-gray-400"],
};

export function dayKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function monthCells(date) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = new Date(year, month, 1).getDay();
  const count = new Date(year, month + 1, 0).getDate();
  const cells = Array.from({ length: first }, () => null);
  for (let day = 1; day <= count; day += 1) cells.push(new Date(year, month, day));
  return cells;
}

export function longDay(key) {
  return new Date(`${key}T00:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function dayLabel(info) {
  if (!info) return "";
  if (info.status === "closed") return "Closed";
  if (info.status === "past") return "";
  if (info.status === "full") return "Full";
  return `${info.left} left`;
}

export function renderXrayBookingModal({
  patient,
  busy,
  bookCursor,
  slotDays,
  slotQuota,
  slotsLoading,
  slotsError,
  bookedDay,
  bookedTime,
  reasonDraft,
  urgencyChoice,
  dayCanTakeBooking,
  timeCanTakeBooking,
  onClose,
  onMoveMonth,
  onPickDay,
  onPickTime,
  onReasonInput,
  onSetUrgency,
  onConfirm,
}) {
  const chosenDay = slotDays[bookedDay];
  const legend = (cls, label) => el("span", { class: "inline-flex items-center gap-1" },
    el("span", { class: `inline-block h-3 w-3 rounded-sm border ${cls}` }), label);
  return el("section", { id: "book-xray", class: "max-h-[92vh] w-full max-w-2xl overflow-auto rounded border border-gray-300 bg-white p-4 shadow-2xl" },
    el("div", { class: "sticky top-0 z-10 flex items-center justify-between gap-2 bg-white pb-2" },
      el("h2", { class: "text-sm font-bold" }, "Book chest X-ray"),
      el("button", {
        type: "button",
        id: "close-booking",
        class: "rounded border border-gray-400 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50",
        "aria-label": "Close",
        disabled: busy,
        onClick: onClose,
      }, "Close")
    ),
    el("div", { class: "flex items-center justify-end gap-2 text-xs" },
      el("button", { type: "button", class: "rounded border border-gray-300 px-2 py-1", disabled: slotsLoading, onClick: () => onMoveMonth(-1) }, "Prev"),
      el("span", { class: "min-w-28 text-center font-semibold" }, bookCursor.toLocaleString(undefined, { month: "long", year: "numeric" })),
      el("button", { type: "button", class: "rounded border border-gray-300 px-2 py-1", disabled: slotsLoading, onClick: () => onMoveMonth(1) }, "Next")
    ),
    el("p", { class: "mt-2 text-xs text-slate-600" },
      "Drag the exam onto a day, or click the day, then choose a time.",
      slotQuota ? ` Quota: ${slotQuota.daily} X-rays a day, ${slotQuota.perSlot} per ${slotQuota.minutes}-minute slot.` : "",
      urgencyChoice ? " Marked urgent, so a full day can still take the booking." : ""
    ),
    el("div", { class: "mt-2 flex flex-wrap items-center justify-between gap-2" },
      el("div", {
        draggable: "true",
        class: "inline-block cursor-grab rounded bg-ha-blue px-3 py-1 text-xs font-bold text-white",
        onDragstart: (e) => {
          e.dataTransfer?.setData("text/plain", "chest-xray");
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        },
      }, "Chest X-ray"),
      el("div", { id: "book-legend", class: "flex flex-wrap gap-3 text-[11px] text-slate-600" },
        legend("border-emerald-300 bg-emerald-50", "Available"),
        legend("border-amber-300 bg-amber-50", "Few left"),
        legend("border-red-200 bg-red-50", "Full"),
        legend("border-gray-200 bg-gray-100", "Closed")
      )
    ),
    slotsError && el("p", { class: "mt-2 rounded bg-red-50 px-2 py-1 text-xs text-red-800" }, slotsError),
    el("div", { class: "mt-3 grid grid-cols-7 gap-1 text-center text-[11px] text-slate-500" },
      ...["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => el("div", { class: "font-semibold" }, name))
    ),
    el("div", { class: "mt-1 grid grid-cols-7 gap-1", "aria-busy": slotsLoading ? "true" : "false" },
      ...monthCells(bookCursor).map((day) => {
        if (!day) return el("div", {});
        const key = dayKey(day);
        const info = slotDays[key];
        const chosen = key === bookedDay;
        const bookable = dayCanTakeBooking(info);
        let [cellCls, labelCls] = info ? DAY_STYLE[info.status] : ["border-gray-200 bg-white", "text-slate-400"];
        if (bookable && info?.status === "full") cellCls = cellCls.replace("cursor-not-allowed", "hover:bg-red-100");
        return el("button", {
          type: "button",
          "data-day": key,
          "data-status": info?.status || "loading",
          class: `min-h-14 rounded border p-1 text-left text-xs ${chosen ? "border-ha-blue bg-blue-50 ring-2 ring-ha-blue" : cellCls}`,
          disabled: !bookable,
          title: info ? `${info.booked} of ${info.quota} booked` : "",
          onClick: () => onPickDay(key),
          onDragover: (e) => { if (bookable) e.preventDefault(); },
          onDrop: (e) => { e.preventDefault(); onPickDay(key); },
        },
          el("div", { class: "font-semibold text-slate-700" }, String(day.getDate())),
          chosen
            ? el("div", { class: "mt-1 truncate rounded bg-ha-blue px-1 text-[10px] font-bold text-white" }, bookedTime || "Chest X-ray")
            : el("div", { class: `mt-1 text-[10px] font-semibold ${labelCls}` }, slotsLoading && !info ? "…" : dayLabel(info))
        );
      })
    ),
    chosenDay && el("div", { id: "book-times", class: "mt-3 rounded border border-gray-200 bg-slate-50 p-2" },
      el("div", { class: "flex flex-wrap items-baseline justify-between gap-2" },
        el("h3", { class: "text-xs font-bold text-slate-800" }, `Times on ${longDay(bookedDay)}`),
        el("span", { class: "text-[11px] text-slate-600" }, `${chosenDay.booked} of ${chosenDay.quota} booked · ${chosenDay.left} left`)
      ),
      el("div", { class: "mt-2 grid grid-cols-4 gap-1 sm:grid-cols-7" },
        ...chosenDay.slots.map((slot) => {
          const picked = slot.time === bookedTime;
          const open = timeCanTakeBooking(slot);
          const tone = picked
            ? "border-ha-blue bg-ha-blue text-white"
            : open
              ? (slot.status === "full"
                ? "border-red-300 bg-white text-red-800 hover:bg-red-50"
                : slot.left === 1 ? "border-amber-300 bg-white hover:bg-amber-50" : "border-emerald-300 bg-white hover:bg-emerald-50")
              : "cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400";
          return el("button", {
            type: "button",
            "data-time": slot.time,
            class: `rounded border px-1 py-1 text-center text-xs ${tone}`,
            disabled: !open,
            onClick: () => onPickTime(slot.time),
          },
            el("div", { class: "font-bold" }, slot.time),
            el("div", { class: "text-[10px]" }, open
              ? (slot.status === "full" ? "Urgent" : `${slot.left} of ${slot.capacity} free`)
              : (slot.status === "full" ? "Full" : "Passed"))
          );
        })
      )
    ),
    el("div", { id: "request-fields", class: "mt-3 grid gap-2 rounded border border-gray-200 bg-slate-50 p-2 text-xs" },
      el("p", { class: "font-semibold text-slate-800" },
        patientDisplayName(patient) || "Patient",
        " · ",
        patient?.patientId || "",
        patient?.age ? ` · ${patient.age} years` : "",
        patient?.sex ? ` · ${patient.sex}` : ""
      ),
      el("p", {}, el("span", { class: "font-semibold" }, "Examination: "), EXAMINATION, el("span", { class: "font-semibold" }, " · Body part: "), BODY_PART),
      el("label", { class: "block font-semibold text-slate-800", for: "clinical-reason" }, "Clinical reason"),
      el("textarea", {
        id: "clinical-reason",
        rows: "2",
        class: "w-full rounded border border-gray-300 bg-white px-2 py-1 text-xs",
        value: reasonDraft,
        onInput: (e) => onReasonInput(e.target.value),
      }),
      el("div", { class: "flex flex-wrap items-center gap-2" },
        el("span", { class: "font-semibold" }, "Urgency"),
        el("button", {
          type: "button",
          "data-urgency": "routine",
          class: `rounded border px-2 py-1 ${urgencyChoice ? "border-gray-300 bg-white" : "border-ha-blue bg-ha-blue text-white"}`,
          onClick: () => onSetUrgency(false),
        }, "Routine"),
        el("button", {
          type: "button",
          "data-urgency": "urgent",
          class: `rounded border px-2 py-1 ${urgencyChoice ? "border-red-700 bg-red-700 text-white" : "border-gray-300 bg-white"}`,
          onClick: () => onSetUrgency(true),
        }, "Urgent")
      ),
      el("p", { class: "text-slate-600" },
        "RIS assigns XR-1 or XR-2 and the digital unit for this time. Radiographer on duty: ",
        RADIOGRAPHER,
        ". ",
        preparationFor(urgencyChoice)
      )
    ),
    el("div", { class: "mt-3 flex items-center justify-between gap-2" },
      el("span", { id: "book-summary", class: "text-xs text-slate-600" },
        bookedDay && bookedTime ? `Booking: ${longDay(bookedDay)} at ${bookedTime} · ${urgencyChoice ? "Urgent" : "Routine"}`
          : bookedDay ? "Now choose a time." : "No day chosen yet."),
      el("div", { class: "flex gap-2" },
        el("button", {
          type: "button",
          class: "rounded border border-gray-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50",
          disabled: busy,
          onClick: onClose,
        }, "Cancel"),
        el("button", {
          id: "confirm-booking",
          type: "button",
          class: "rounded bg-ha-blue px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50",
          disabled: busy || !bookedDay || !bookedTime || !reasonDraft.trim(),
          onClick: onConfirm,
        }, busy ? "Booking…" : "Confirm booking")
      )
    )
  );
}
