// The patient's view of one endorsed case: the plain-language summary and the endorsed report.
// Used by the patient's own page (myReports.js) and by the "Patient view" preview on Review.
// Supports the new findings/glossary shape and the older found/meaning/next/help summaries.

import { el } from "../dom.js";
import { toast } from "../state.js";
import { reportDate } from "./patientReportNav.js";
import { svgIcon } from "./icons.js";

const UI = {
  english: {
    cardTitle: "Patient Summary",
    reportTitle: "Your report",
    found: "What we found",
    meaning: "What it means in plain words",
    next: "What happens next",
    help: "When to seek help sooner",
    findings: "What we found",
    plain_explanation: "What it means in plain words",
    questions_for_doctor: "Questions you can ask your doctor",
    when_to_seek_help: "When to seek help sooner",
    glossary: "Words used in your report",
    follow_up: "Needs follow-up",
    normal: "Normal",
    summaryTab: "Summary",
    glossaryTab: "Words used in your report",
    readAloud: "Read aloud",
    stopAloud: "Stop",
    pending: "The plain-language summary is being prepared. Please check again in a minute.",
    checkAgain: "Check again",
    missing: "A plain-language summary is not available for this report yet.",
    writeNow: "Write it now",
    writing: "Writing…",
  },
  traditionalChinese: {
    cardTitle: "報告重點摘要",
    reportTitle: "您的報告",
    found: "檢查發現",
    meaning: "這代表甚麼",
    next: "接下來會怎樣",
    help: "何時應及早求醫",
    findings: "檢查發現",
    plain_explanation: "這代表甚麼",
    questions_for_doctor: "可以向醫生詢問的問題",
    when_to_seek_help: "何時應及早求醫",
    glossary: "報告中的詞語",
    follow_up: "需跟進",
    normal: "正常",
    summaryTab: "重點摘要",
    glossaryTab: "報告中的詞語",
    readAloud: "朗讀",
    stopAloud: "停止",
    pending: "白話摘要正在準備中，請稍後再查看。",
    checkAgain: "再查看",
    missing: "此報告尚未有白話摘要。",
    writeNow: "立即撰寫",
    writing: "撰寫中…",
  },
};
const LEGACY_PARTS = ["found", "meaning", "next", "help"];

let speaking = false;
let speakingAs = "";
let speakUtterance = null;
let speakRunId = 0;
let speakTimer = null;
let speakOnFinish = null;
let speakVoicesCleanup = null;
let summaryTab = "summary";
let summaryTabCaseId = "";

// Warm up Chrome's asynchronous voice list early so Google Putonghua / UK voices are ready on first click.
try { window.speechSynthesis?.getVoices?.(); } catch { /* linkedom */ }

export function stopReadAloud() {
  stopSpeaking();
}

function stopSpeaking() {
  speakRunId += 1;
  if (speakTimer) {
    clearTimeout(speakTimer);
    speakTimer = null;
  }
  if (speakVoicesCleanup) {
    try { speakVoicesCleanup(); } catch { /* ignore */ }
    speakVoicesCleanup = null;
  }
  try { window.speechSynthesis?.cancel(); } catch { /* linkedom */ }
  speaking = false;
  speakingAs = "";
  speakUtterance = null;
  speakOnFinish = null;
}

function voiceLang(voice) {
  return String(voice?.lang || "").replace(/_/g, "-");
}

function isLang(voice, prefix) {
  return voiceLang(voice).toLowerCase().startsWith(prefix.toLowerCase());
}

function isNoveltyVoice(voice) {
  return /eloquence|\beddy\b|\bflo\b|grandma|grandpa|\breed\b|rocko|sandy|shelley|albert|bahh|bells|boing|bubbles|cellos|jester|organ|superstar|trinoids|whisper|wobble|zarvox|good news|bad news/i
    .test(`${voice?.name || ""} ${voice?.voiceURI || ""}`);
}

function isCantoneseVoice(voice) {
  return /zh-HK|yue|cantonese|sin-?ji|善怡|粵|粤|廣東話|广东话/i.test(`${voiceLang(voice)} ${voice?.name || ""} ${voice?.voiceURI || ""}`);
}

function britishVoice(voices) {
  const list = (voices || []).filter((v) => !isNoveltyVoice(v) && isLang(v, "en-GB"));
  return list.find((v) => /google uk english female/i.test(v.name || ""))
    || list.find((v) => /google uk english male/i.test(v.name || ""))
    || list.find((v) => /google uk english/i.test(v.name || ""))
    || list.find((v) => /premium|enhanced/i.test(`${v.name} ${v.voiceURI || ""}`))
    || list.find((v) => /\bdaniel\b/i.test(v.name || ""))
    || list.find((v) => /\bkate\b/i.test(v.name || ""))
    || list.find((v) => /\bserena\b/i.test(v.name || ""))
    || list[0]
    || null;
}

// Prefer Chrome's Google Putonghua voice first on macOS (local AVSpeech voices can fall back to
// Sinji/Cantonese when reading Traditional Chinese on a zh-HK system), then Tingting, then zh-CN/TW.
function mandarinVoice(voices) {
  const list = (voices || []).filter((v) => !isNoveltyVoice(v) && !isCantoneseVoice(v));
  return list.find((v) => /google.*(普通话|普通話|mandarin)/i.test(v.name || ""))
    || list.find((v) => isLang(v, "zh-CN") && /google/i.test(v.name || ""))
    || list.find((v) => /ting-?ting|婷婷/i.test(v.name || ""))
    || list.find((v) => isLang(v, "zh-CN") && /普通话|普通話|國語|国语|mandarin/i.test(v.name || ""))
    || list.find((v) => isLang(v, "zh-CN"))
    || list.find((v) => /google.*(國語|国语|臺灣|台湾)/i.test(v.name || ""))
    || list.find((v) => /mei-?jia|美佳/i.test(v.name || ""))
    || list.find((v) => isLang(v, "zh-TW"))
    || null;
}

function voiceFor(kind, voices) {
  if (kind === "mandarin") {
    const v = mandarinVoice(voices);
    return { code: v ? voiceLang(v) : "zh-CN", voice: v };
  }
  if (kind === "cantonese") {
    const list = (voices || []).filter((v) => !isNoveltyVoice(v));
    const prefer = list.find((v) => /google.*(粵|粤|cantonese|廣東話|广东话)/i.test(v.name || ""))
      || list.find((v) => isCantoneseVoice(v))
      || list.find((v) => isLang(v, "zh-HK"));
    return { code: "zh-HK", voice: prefer || null };
  }
  const gb = britishVoice(voices);
  return { code: gb ? voiceLang(gb) : "en-GB", voice: gb };
}

function cleanSpokenSegment(raw, isChinese) {
  let s = String(raw || "")
    .replace(/[「」『』“”‘’（）()【】《》〈〉[\]{}<>]/g, " ")
    .replace(/[_*#@&\\/|`^=+]/g, " ")
    .replace(/[·・~～]/g, " ")
    .replace(/[…—–]+/g, isChinese ? "，" : ", ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  if (isChinese) {
    s = s
      .replace(/\s*([，、；：。！？])\s*/g, "$1")
      .replace(/[,;:]+/g, "，")
      .replace(/(\d)\.(\d)/g, "$1\u0000$2")
      .replace(/[.]+/g, "。")
      .replace(/\u0000/g, ".")
      .replace(/[?!]+/g, (m) => (m.includes("?") ? "？" : "！"))
      .replace(/[，。！？]{2,}/g, (m) => m[m.length - 1]);
    if (!/[。！？]$/.test(s)) s += "。";
  } else {
    s = s
      .replace(/[、；：，]/g, ", ")
      .replace(/[。！？]/g, ". ")
      .replace(/\s+([,.;:!?])/g, "$1")
      .trim();
    if (!/[.!?]$/.test(s)) s += ".";
  }
  return s;
}

// Split each section into individual sentences so the browser TTS engine pauses cleanly
// at every real sentence boundary instead of running two sentences together.
function speechChunks(version, legacy, kind) {
  if (!version) return [];
  const isChinese = kind !== "english";
  const sections = legacy
    ? LEGACY_PARTS.map((k) => version[k])
    : [
      ...(version.findings || []).map((f) => f.text),
      version.plain_explanation,
      version.when_to_seek_help,
    ];
  const chunks = [];
  for (const raw of sections) {
    const cleaned = cleanSpokenSegment(raw, isChinese);
    if (!cleaned) continue;
    const sentences = isChinese
      ? cleaned.split(/(?<=[。！？])/).map((s) => s.trim()).filter(Boolean)
      : cleaned.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    sentences.forEach((sentence, idx) => {
      chunks.push({ text: sentence, endOfSection: idx === sentences.length - 1 });
    });
  }
  return chunks;
}

function startQueue(chunks, kind, afterCancel, runId, onFinish) {
  const synth = window.speechSynthesis;
  const picked = voiceFor(kind, synth.getVoices?.() || []);
  let idx = 0;

  const finish = () => {
    if (runId !== speakRunId) return;
    speaking = false;
    speakingAs = "";
    speakUtterance = null;
    const cb = speakOnFinish;
    speakOnFinish = null;
    cb?.();
  };

  const speakNext = () => {
    if (runId !== speakRunId) return;
    if (idx >= chunks.length) {
      finish();
      return;
    }
    const item = chunks[idx];
    idx += 1;
    const utter = new window.SpeechSynthesisUtterance(item.text);
    utter.lang = picked.code;
    if (picked.voice) utter.voice = picked.voice;
    utter.rate = kind === "english" ? 0.92 : 0.94;
    utter.onend = () => {
      if (runId !== speakRunId) return;
      if (idx >= chunks.length) {
        finish();
        return;
      }
      const pauseMs = item.endOfSection ? 260 : 140;
      speakTimer = setTimeout(speakNext, pauseMs);
    };
    utter.onerror = () => finish();
    speakUtterance = utter;
    try { synth.resume?.(); } catch { /* linkedom */ }
    synth.speak(utter);
  };

  speaking = true;
  speakingAs = kind;
  speakOnFinish = onFinish || null;
  // Chrome drops the chosen voice if speak() follows cancel() in the same turn, falling back to Sinji.
  // A timer of 0 leaves that turn without making the next sentence miss a short click.
  if (afterCancel) speakTimer = setTimeout(speakNext, 0);
  else speakNext();
}

function speakSummary(version, legacy, kind, onFinish) {
  const chunks = speechChunks(version, legacy, kind);
  if (!chunks.length || typeof window === "undefined" || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return false;
  const synth = window.speechSynthesis;
  const interrupted = speaking || Boolean(synth.speaking) || Boolean(synth.pending);
  if (interrupted) stopSpeaking();
  const runId = ++speakRunId;
  const launch = () => {
    if (runId !== speakRunId) return;
    startQueue(chunks, kind, interrupted, runId, onFinish);
  };
  const list = synth.getVoices?.() || [];
  const ready = kind === "mandarin"
    ? mandarinVoice(list)
    : kind === "cantonese"
      ? list.some((v) => isCantoneseVoice(v) || isLang(v, "zh-HK"))
      : britishVoice(list);
  if (ready || !synth.addEventListener) {
    launch();
    return true;
  }
  let started = false;
  const startOnce = () => {
    if (started || runId !== speakRunId) return;
    started = true;
    synth.removeEventListener("voiceschanged", onVoices);
    launch();
  };
  const onVoices = () => {
    const voices = synth.getVoices?.() || [];
    const ok = kind === "mandarin"
      ? mandarinVoice(voices)
      : kind === "cantonese"
        ? voices.some((v) => isCantoneseVoice(v) || isLang(v, "zh-HK"))
        : britishVoice(voices);
    if (ok) startOnce();
  };
  synth.addEventListener("voiceschanged", onVoices);
  speakVoicesCleanup = () => synth.removeEventListener("voiceschanged", onVoices);
  synth.getVoices?.();
  speakTimer = setTimeout(startOnce, 600);
  return true;
}

function isLegacy(version) {
  return version && typeof version.found === "string" && !Array.isArray(version.findings);
}

function isReady(version) {
  if (!version) return false;
  if (Array.isArray(version.findings) && version.findings.length) {
    return Boolean(String(version.plain_explanation || "").trim() && String(version.when_to_seek_help || "").trim());
  }
  return LEGACY_PARTS.every((k) => String(version[k] || "").trim());
}

// Trim MIMIC de-identification blanks for display without changing stored text.
export function formatReportForDisplay(raw) {
  const cleaned = String(raw || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line
      .replace(/\b_{2,}[A-Za-z]?\b/g, "…")
      .replace(/_{2,}/g, "…")
      .trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned || "The report text is not available.";
}

let fontScale = "base"; // "base" | "lg"

function bodyTextClass() {
  return fontScale === "lg" ? "text-[17px] leading-8" : "text-[15px] leading-7";
}

function statusBadge(status, labels) {
  const follow = status === "follow_up";
  return el("span", {
    class: `inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
      follow ? "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200/80" : "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200/80"
    }`,
  },
    el("span", { class: `h-2 w-2 rounded-full ${follow ? "bg-amber-500" : "bg-emerald-500"}`, "aria-hidden": "true" }),
    follow ? labels.follow_up : labels.normal
  );
}

function findingsBlock(version, labels) {
  return el("div", { class: "space-y-2.5", dataset: { layPart: "findings" } },
    el("h3", { class: "text-xs font-bold uppercase tracking-wider text-ha-blue" }, labels.findings),
    el("ul", { class: "space-y-2.5" },
      ...(version.findings || []).map((item) =>
        el("li", { class: "flex items-start gap-2.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5" },
          statusBadge(item.status, labels),
          el("span", { class: "min-w-0 flex-1 text-slate-800" }, String(item.text || ""))
        )
      )
    )
  );
}

function questionsBlock(version, labels) {
  const items = Array.isArray(version.questions_for_doctor) ? version.questions_for_doctor.filter(Boolean) : [];
  if (!items.length) return null;
  return el("div", { class: "space-y-2", dataset: { layPart: "questions_for_doctor" } },
    el("h3", { class: "text-xs font-bold uppercase tracking-wider text-ha-blue" }, labels.questions_for_doctor),
    el("ol", { class: "list-decimal space-y-2 pl-5 text-slate-800" },
      ...items.map((q) => el("li", {}, String(q)))
    )
  );
}

function glossaryBlock(version, labels) {
  const items = Array.isArray(version.glossary) ? version.glossary.filter((g) => g?.term && g?.definition) : [];
  if (!items.length) return null;
  return el("div", { class: "space-y-2", dataset: { layPart: "glossary" } },
    el("h3", { class: "text-xs font-bold uppercase tracking-wider text-ha-blue" }, labels.glossary),
    el("dl", { class: "space-y-2" },
      ...items.map((g) => el("div", { class: "rounded-lg border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5" },
        el("dt", { class: "font-semibold text-slate-900" }, String(g.term)),
        el("dd", { class: "mt-0.5 text-slate-600" }, String(g.definition))
      ))
    )
  );
}

function modernBody(version, labels, zh) {
  return el("div", { id: "lay-summary-body", lang: zh ? "zh-Hant" : "en", class: `mt-4 min-h-0 flex-1 space-y-5 overflow-y-auto pb-2 ${bodyTextClass()} text-slate-800` },
    findingsBlock(version, labels),
    el("div", { class: "space-y-1.5", dataset: { layPart: "plain_explanation" } },
      el("h3", { class: "text-xs font-bold uppercase tracking-wider text-ha-blue" }, labels.plain_explanation),
      el("p", { class: "text-slate-800" }, String(version.plain_explanation || ""))
    ),
    el("div", { class: "rounded-lg border-l-4 border-amber-500 bg-amber-50/40 px-4 py-3", dataset: { layPart: "when_to_seek_help" } },
      el("h3", { class: "text-xs font-bold uppercase tracking-wider text-amber-900" }, labels.when_to_seek_help),
      el("p", { class: "mt-1 text-slate-800" }, String(version.when_to_seek_help || ""))
    ),
    el("p", { id: "lay-summary-disclaimer", class: "border-t border-gray-200 pt-3 text-xs leading-relaxed text-slate-500" }, String(version.disclaimer || ""))
  );
}

function glossaryTabBody(version, labels, zh) {
  return el("div", { id: "lay-summary-body", lang: zh ? "zh-Hant" : "en", class: `mt-4 min-h-0 flex-1 space-y-5 overflow-y-auto pb-2 ${bodyTextClass()} text-slate-800` },
    glossaryBlock(version, labels),
    el("p", { id: "lay-summary-disclaimer", class: "border-t border-gray-200 pt-3 text-xs leading-relaxed text-slate-500" }, String(version.disclaimer || ""))
  );
}

function legacyBody(version, labels, zh) {
  return el("div", { id: "lay-summary-body", lang: zh ? "zh-Hant" : "en", class: `mt-4 min-h-0 flex-1 space-y-5 overflow-y-auto pb-2 ${bodyTextClass()} text-slate-800` },
    ...LEGACY_PARTS.map((k) => {
      const isHelp = k === "help";
      if (isHelp) {
        return el("div", { class: "rounded-lg border-l-4 border-amber-500 bg-amber-50/40 px-4 py-3", dataset: { layPart: k } },
          el("h3", { class: "text-xs font-bold uppercase tracking-wider text-amber-900" }, labels[k]),
          el("p", { class: "mt-1 text-slate-800" }, String(version[k]))
        );
      }
      return el("div", { class: "space-y-1.5", dataset: { layPart: k } },
        el("h3", { class: "text-xs font-bold uppercase tracking-wider text-ha-blue" }, labels[k]),
        el("p", { class: "text-slate-800" }, String(version[k]))
      );
    }),
    el("p", { id: "lay-summary-disclaimer", class: "border-t border-gray-200 pt-3 text-xs leading-relaxed text-slate-500" }, String(version.disclaimer || ""))
  );
}

/** The plain-language summary card. `lang` is "english" or "traditionalChinese". */
export function laySummaryCard({ caseData, lang, onLang, onRefresh, onRewrite, rewriting = false, showLangToggle = true }) {
  const summary = caseData?.laySummary;
  const version = summary?.[lang];
  const ready = isReady(version);
  const legacy = isLegacy(version);
  const zh = lang === "traditionalChinese";
  const labels = UI[lang] || UI.english;
  const cid = String(caseData?.caseId || "");
  if (cid !== summaryTabCaseId) {
    summaryTabCaseId = cid;
    summaryTab = "summary";
  }
  const glossaryCount = !legacy && Array.isArray(version?.glossary)
    ? version.glossary.filter((g) => g?.term && g?.definition).length
    : 0;
  if (summaryTab === "glossary" && glossaryCount === 0) summaryTab = "summary";

  const fontToggle = el("div", { class: "inline-flex items-center rounded-md border border-gray-300 bg-gray-100 p-0.5 text-xs font-semibold", role: "group", "aria-label": zh ? "字體大小" : "Text size" },
    ...[["base", "A", "lay-font-base"], ["lg", "A+", "lay-font-lg"]].map(([key, label, id]) =>
      el("button", {
        id,
        type: "button",
        "aria-pressed": fontScale === key ? "true" : "false",
        class: `rounded px-2 py-1 transition ${
          fontScale === key
            ? "bg-ha-blue text-white shadow-sm"
            : "text-slate-600 hover:text-slate-900"
        }`,
        onClick: () => { fontScale = key; onLang(lang); },
      }, label)
    )
  );

  const toggle = el("div", { class: "inline-flex rounded-md border border-gray-300 bg-gray-100 p-0.5", role: "group", "aria-label": "Language" },
    ...[["english", "English", "lay-lang-en"], ["traditionalChinese", "繁體中文", "lay-lang-zh"]].map(([key, label, id]) =>
      el("button", {
        id,
        type: "button",
        "aria-pressed": lang === key ? "true" : "false",
        class: `rounded px-2.5 py-1 text-xs font-semibold transition ${
          lang === key
            ? "bg-ha-blue text-white shadow-sm"
            : "text-slate-600 hover:text-slate-900"
        }`,
        onClick: () => { stopSpeaking(); onLang(key); },
      }, label)
    )
  );

  const speakButton = (id, kind, label) => {
    const active = speaking && speakingAs === kind;
    return el("button", {
      id,
      type: "button",
      class: `inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
        active
          ? "border-ha-blue bg-ha-blue text-white shadow-sm"
          : "border-gray-300 bg-white text-slate-700 hover:border-ha-blue/60 hover:bg-blue-50/40"
      }`,
      "aria-label": active ? labels.stopAloud : label,
      onClick: () => {
        if (speaking && speakingAs === kind) {
          stopSpeaking();
          onLang(lang);
          return;
        }
        speakSummary(version, legacy, kind, () => onLang(lang));
        onLang(lang);
      },
    }, svgIcon(active ? "volume-off" : "volume", { size: 14 }), active ? labels.stopAloud : label);
  };

  const audioBar = ready
    ? el("div", { class: "mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-slate-50 px-3.5 py-2" },
      el("span", { class: "text-xs font-medium text-slate-600" }, zh ? "語音朗讀摘要" : "Listen to summary"),
      el("div", { class: "flex flex-wrap items-center gap-2" },
        speakButton("lay-summary-speak", zh ? "cantonese" : "english", labels.readAloud),
        zh ? speakButton("lay-speak-putonghua", "mandarin", "普通話") : null
      )
    )
    : null;

  let body;
  if (ready) {
    if (legacy) body = legacyBody(version, labels, zh);
    else body = summaryTab === "glossary" ? glossaryTabBody(version, labels, zh) : modernBody(version, labels, zh);
  } else if (caseData?.laySummaryState === "running") {
    body = el("p", { id: "lay-summary-pending", class: "mt-4 text-sm text-slate-600" },
      labels.pending,
      onRefresh ? el("button", { id: "lay-summary-refresh", type: "button", class: "ml-2 font-semibold text-ha-blue underline", onClick: onRefresh }, labels.checkAgain) : null);
  } else {
    body = el("p", { id: "lay-summary-missing", class: "mt-4 text-sm text-slate-600" },
      labels.missing,
      onRewrite
        ? el("button", { id: "lay-summary-rewrite", type: "button", disabled: rewriting, class: "ml-2 font-semibold text-ha-blue underline disabled:opacity-50", onClick: onRewrite },
          rewriting ? labels.writing : labels.writeNow)
        : null);
  }

  const hasFollowUp = !legacy && Array.isArray(version?.findings) && version.findings.some((f) => f.status === "follow_up");
  const allNormal = !legacy && Array.isArray(version?.findings) && version.findings.length > 0 && !hasFollowUp;
  const headerBadge = ready && (hasFollowUp || allNormal)
    ? el("span", {
      class: `inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        hasFollowUp
          ? "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200/80"
          : "bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200/80"
      }`,
    },
      el("span", { class: `h-1.5 w-1.5 rounded-full ${hasFollowUp ? "bg-amber-500" : "bg-emerald-500"}`, "aria-hidden": "true" }),
      hasFollowUp ? (zh ? "建議跟進" : labels.follow_up) : labels.normal
    )
    : null;

  const tabBar = ready && !legacy && glossaryCount > 0
    ? el("div", { class: "mt-3 flex shrink-0 gap-1.5 border-b border-gray-200 pb-2", role: "tablist" },
      ...[
        ["summary", labels.summaryTab, "lay-tab-summary"],
        ["glossary", `${labels.glossaryTab} (${glossaryCount})`, "lay-tab-glossary"],
      ].map(([key, label, id]) =>
        el("button", {
          id,
          type: "button",
          role: "tab",
          "aria-selected": summaryTab === key ? "true" : "false",
          class: `rounded-md px-3 py-1.5 text-xs font-semibold transition ${
            summaryTab === key
              ? "bg-ha-blue text-white shadow-sm"
              : "bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900"
          }`,
          onClick: () => { summaryTab = key; onLang(lang); },
        }, label)
      )
    )
    : null;

  return el("section", { id: "lay-summary", class: "flex min-h-0 flex-col rounded-lg border border-gray-300 bg-white p-6 shadow-sm" },
    el("div", { class: "flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3" },
      el("div", { class: "flex flex-wrap items-center gap-2" },
        el("h2", { class: "text-lg font-bold text-ha-blue" }, labels.cardTitle),
        headerBadge
      ),
      el("div", { class: "flex flex-wrap items-center gap-2" }, fontToggle, showLangToggle ? toggle : null)
    ),
    tabBar,
    summaryTab === "summary" ? audioBar : null,
    body
  );
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightGlossaryNodes(text, glossary) {
  const terms = (Array.isArray(glossary) ? glossary : [])
    .filter((g) => g?.term && g?.definition)
    .map((g) => ({ term: String(g.term).trim(), definition: String(g.definition).trim() }))
    .filter((g) => g.term.length >= 2)
    .sort((a, b) => b.term.length - a.term.length);
  if (!terms.length) return [text];

  const toMatcher = (term) => (/^[A-Za-z0-9]/.test(term) && /[A-Za-z0-9]$/.test(term)
    ? `\\b${escapeRegExp(term)}\\b`
    : escapeRegExp(term));
  const pattern = new RegExp(`(${terms.map((t) => toMatcher(t.term)).join("|")})`, "gi");
  const parts = String(text || "").split(pattern);
  const lookup = new Map(terms.map((t) => [t.term.toLowerCase(), t]));
  return parts.map((part) => {
    const hit = lookup.get(part.toLowerCase());
    if (!hit) return part;
    const showDefinition = (e) => {
      e?.stopPropagation?.();
      toast(`${hit.term}: ${hit.definition}`, 6000);
    };
    return el("span", {
      class: "glossary-term cursor-help border-b border-dotted border-ha-blue/70 text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-300 rounded-sm",
      title: hit.definition,
      tabIndex: 0,
      role: "button",
      "aria-label": `${hit.term}: ${hit.definition}`,
      onClick: showDefinition,
      onKeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          showDefinition(e);
        }
      },
    }, part);
  });
}

// Parse standard radiology sections (EXAMINATION, INDICATION, COMPARISON, FINDINGS, IMPRESSION/COMMENT)
// into structured clinical blocks while preserving every word and falling back cleanly on unstructured text.
const REPORT_SECTION_RE = /^(EXAMINATION|EXAM|TECHNIQUE|INDICATION|CLINICAL HISTORY|HISTORY|COMPARISON|FINDINGS|IMPRESSION|COMMENT)\s*:?\s*(.*)$/i;

function parseStructuredReport(raw) {
  const text = formatReportForDisplay(raw);
  const lines = text.split("\n");
  const meta = [];
  const sections = [];
  let title = "";
  let current = null;

  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    if (!body) { current = null; return; }
    if (["EXAMINATION", "EXAM", "TECHNIQUE", "COMPARISON", "INDICATION", "CLINICAL HISTORY", "HISTORY"].includes(current.key)) {
      meta.push({ label: current.key, text: body.replace(/\n+/g, " ") });
    } else {
      sections.push({ key: current.key, paragraphs: body.split(/\n{2,}/).map((p) => p.replace(/\n+/g, " ").trim()).filter(Boolean) });
    }
    current = null;
  };

  for (const line of lines) {
    if (!line) {
      if (current) current.lines.push("");
      continue;
    }
    if (!current && !meta.length && !sections.length && /^(FINAL REPORT|XRAY CHEST.*|CHEST X-?RAY.*)$/i.test(line)) {
      if (!/^FINAL REPORT$/i.test(line)) title = line;
      continue;
    }
    const m = line.match(REPORT_SECTION_RE);
    if (m) {
      flush();
      const key = m[1].toUpperCase();
      current = { key, lines: m[2] ? [m[2].trim()] : [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      return null;
    }
  }
  flush();

  if (!sections.length && !meta.length) return null;
  return { title, meta, sections };
}

function structuredReportBody(raw, glossary) {
  const parsed = parseStructuredReport(raw);
  if (!parsed) {
    return el("pre", {
      id: "endorsed-report-text",
      class: `mt-4 min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words pb-6 font-sans ${bodyTextClass()} text-slate-800`,
    }, ...highlightGlossaryNodes(formatReportForDisplay(raw), glossary));
  }

  return el("div", {
    id: "endorsed-report-text",
    class: `mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto pb-6 ${bodyTextClass()} text-slate-800`,
  },
    parsed.title
      ? el("div", { class: "text-xs font-bold uppercase tracking-wider text-slate-500" }, parsed.title)
      : null,
    parsed.meta.length
      ? el("div", { class: "grid grid-cols-1 gap-2.5 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 text-xs sm:grid-cols-2" },
        ...parsed.meta.map((item) => {
          const wide = /INDICATION|HISTORY/i.test(item.label);
          return el("div", { class: wide ? "sm:col-span-2" : "" },
            el("div", { class: "text-[10px] font-bold uppercase tracking-wider text-slate-500" }, item.label),
            el("div", { class: "mt-0.5 font-medium leading-relaxed text-slate-900" }, ...highlightGlossaryNodes(item.text, glossary))
          );
        })
      )
      : null,
    ...parsed.sections.map((sec) => {
      const isConclusion = sec.key === "IMPRESSION" || sec.key === "COMMENT";
      if (isConclusion) {
        return el("div", { class: "rounded-lg border border-blue-100 bg-blue-50/45 p-4" },
          el("h3", { class: "text-[11px] font-bold uppercase tracking-wider text-ha-blue" }, sec.key),
          el("div", { class: "mt-1.5 space-y-1.5 font-medium text-slate-900" },
            ...sec.paragraphs.map((p) => el("p", {}, ...highlightGlossaryNodes(p, glossary)))
          )
        );
      }
      return el("div", { class: "space-y-2" },
        el("h3", { class: "text-[11px] font-bold uppercase tracking-wider text-slate-500" }, sec.key),
        ...sec.paragraphs.map((p) => el("p", { class: "text-slate-800" }, ...highlightGlossaryNodes(p, glossary)))
      );
    })
  );
}

/** The endorsed report card. Text only: nothing in it can be edited. Named by its date, not its case ID. */
export function endorsedReportCard(caseData, { lang = "english", labels } = {}) {
  const zh = lang === "traditionalChinese";
  const by = caseData?.finalizedByName
    ? (zh ? `由 ${caseData.finalizedByName} 簽發` : `endorsed by ${caseData.finalizedByName}`)
    : "";
  const line = [reportDate(caseData), by].filter(Boolean).join(" · ");
  const ui = labels || UI[lang] || UI.english;
  const glossary = caseData?.laySummary?.english?.glossary || caseData?.laySummary?.[lang]?.glossary;
  return el("section", { id: "endorsed-report", class: "flex min-h-0 flex-col rounded-lg border border-gray-300 bg-white p-6 shadow-sm" },
    el("div", { class: "border-b border-gray-200 pb-3" },
      el("h2", { class: "text-lg font-bold text-slate-900" }, ui.reportTitle),
      el("p", { id: "endorsed-report-meta", class: "mt-0.5 text-xs text-slate-500" }, line)
    ),
    structuredReportBody(caseData?.reportText, glossary)
  );
}

/** One screen, two columns: the plain-language summary on the left, the report on the right. */
export function patientReportView({ caseData, lang, onLang, onRefresh, onRewrite, rewriting }) {
  return el("div", { id: "patient-report-view", class: "grid flex-none gap-4 md:min-h-0 md:flex-1 md:grid-cols-2 md:grid-rows-1" },
    laySummaryCard({ caseData, lang, onLang, onRefresh, onRewrite, rewriting, showLangToggle: false }),
    endorsedReportCard(caseData, { lang })
  );
}
