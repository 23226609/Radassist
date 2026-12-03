// src/components/login.js
// Login & Register screens (switch via state.page).

import { el } from "../dom.js";
import { state, setPage, toast } from "../state.js";
import { api, setSession } from "../api.js";
import { svgIcon } from "./icons.js";
import { defaultPage } from "../lib/roles.js";

const DEMO_USERS = [
  { role: "technician", username: "tech", password: "tech123", label: "Technician · Jamie Lee" },
  { role: "radiologist", username: "priya", password: "priya123", label: "Radiologist · Dr. Priya Nair" },
  { role: "doctor", username: "doctor", password: "doctor123", label: "Doctor · Dr. Alex Wong" },
  { role: "admin", username: "admin", password: "admin123", label: "Admin · System Admin" },
  { role: "patient", username: "patient", password: "patient123", label: "Patient · Mei Chen" },
];

const SHOW_DEMO_CREDENTIALS = typeof import.meta === "undefined" || import.meta.env?.VITE_DEMO_MODE !== "false";

export function renderLoginPage() {
  let emailVal = SHOW_DEMO_CREDENTIALS ? "priya" : "";
  let passVal = SHOW_DEMO_CREDENTIALS ? "priya123" : "";
  let error = "";
  let busy = false;

  async function submit() {
    if (busy) return;
    if (!emailVal.trim() || !passVal.trim()) {
      error = "Enter your email and password.";
      render();
      return;
    }
    busy = true; error = ""; render();
    try {
      const username = emailVal.includes("@") ? emailVal.split("@")[0].toLowerCase() : emailVal.toLowerCase();
      const data = await api.login(username, passVal);
      setSession({ token: data.token, user: data.user });
      busy = false;
      toast(`Welcome back, ${data.user.name}`);
      // setPage triggers setState → subscribe(render) → role's default page mounts
      setPage(defaultPage(data.user), { user: data.user, token: data.token });
    } catch (err) {
      busy = false;
      error = err.message || "Login failed";
      render();
    }
  }

  async function quickLogin(creds) {
    emailVal = creds.username;
    passVal = creds.password;
    render();
    await submit();
  }

  function render() {
    const root = el(
      "main",
      { class: "grid min-h-screen place-items-center bg-ha-paper p-4" },
      el("div", { class: "grid w-full max-w-5xl overflow-hidden rounded-3xl border border-[#d9d3bc] bg-white shadow-[0_30px_90px_rgba(80,70,40,0.12)] md:grid-cols-[1.05fr_0.95fr]" },
        el("section", { class: "relative hidden min-h-[620px] overflow-hidden bg-ha-paper p-10 text-stone-900 md:flex md:flex-col md:justify-between" },
          el("div", { class: "absolute -right-20 -top-20 h-64 w-64 rounded-full border-[36px] border-[#d9d3bc]/80" }),
          el("div", { class: "absolute -bottom-24 -left-16 h-72 w-72 rounded-full bg-[#e4dfcc]" }),
          el("div", { class: "relative" },
            el("div", { class: "mb-12 flex items-center gap-3" },
              el("div", { class: "rounded-2xl border border-[#d9d3bc] bg-white p-3" },
                svgIcon("activity", { size: 28 })
              ),
              el("div", {},
                el("p", { class: "text-lg font-bold tracking-wide" }, "RadAssist AI"),
                el("p", { class: "text-xs text-stone-600" }, "HKBU CS · FYP")
              )
            ),
            el("p", { class: "mb-3 text-xs font-semibold uppercase tracking-[0.22em] text-stone-500" }, "Digital Front Door"),
            el("p", { class: "max-w-md text-sm leading-6 text-stone-700" },
              "Enter the radiology workspace to upload films, run AI, review findings, and read finalized reports."
            )
          ),
          el("div", { class: "relative grid gap-3 text-xs text-stone-700" },
            el("div", { class: "flex items-center gap-3 rounded-xl border border-[#d9d3bc] bg-white/70 p-3" },
              "Classroom-only access with synthetic patient records"
            ),
            el("div", { class: "flex items-center gap-3 rounded-xl border border-[#d9d3bc] bg-white/70 p-3" },
              "Technician upload, radiologist sign-off, doctor read of finalized reports"
            )
          )
        ),
        el("section", { class: "flex min-h-[620px] flex-col justify-center p-7 sm:p-12" },
          el("p", { class: "mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-ha-blue" }, "Secure workspace"),
          el("h2", { class: "mb-8 text-3xl font-semibold text-slate-900" }, "RadAssist AI"),
          el("form", {
            class: "space-y-4",
            onSubmit: (e) => { e.preventDefault(); submit(); },
          },
            el("label", { class: "block" },
              el("span", { class: "mb-1.5 block text-xs font-semibold text-slate-700" }, "Email or username"),
              el("input", {
                type: "text",
                class: "w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-cyan-700 focus:ring-4 focus:ring-blue-100",
                placeholder: "priya",
                value: emailVal,
                onInput: (e) => (emailVal = e.target.value),
              })
            ),
            el("label", { class: "block" },
              el("span", { class: "mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700" },
                "Password",
                SHOW_DEMO_CREDENTIALS ? el("span", { class: "font-normal text-slate-400" }, "Demo account") : null
              ),
              el("input", {
                id: "login-password",
                type: "password",
                autocomplete: "current-password",
                class: "w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-cyan-700 focus:ring-4 focus:ring-blue-100",
                placeholder: "••••••••",
                value: passVal,
                onInput: (e) => (passVal = e.target.value),
              })
            ),
            error ? el("p", { role: "alert", class: "rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700" }, error) : null,
            el("button", {
              type: "submit",
              class: "flex w-full items-center justify-center gap-2 rounded-xl bg-ha-blue px-4 py-3 text-sm font-bold text-white shadow-lg shadow-blue-950/15 transition hover:bg-[#074f85] focus:outline-none focus:ring-4 focus:ring-blue-200 disabled:opacity-60",
              onClick: (e) => { e.preventDefault(); submit(); },
              disabled: busy,
            }, busy ? "Signing in…" : "Sign in")
          ),
          SHOW_DEMO_CREDENTIALS
            ? el("div", { class: "mt-6 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950" },
                el("p", { class: "font-bold" }, "Classroom demo credentials"),
                el("p", { class: "mt-1 leading-5 text-amber-800" }, "Click an account to sign in. Simulated authentication only."),
                el("div", { class: "mt-3 space-y-2" },
                  ...DEMO_USERS.map((u) =>
                    el("button", {
                      type: "button",
                      class: "quick-login",
                      onClick: () => quickLogin(u),
                      disabled: busy,
                    },
                      el("span", { class: "mt-0.5 inline-block rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-ha-blue" }, u.role),
                      el("span", { class: "flex-1" },
                        el("span", { class: "block font-semibold text-slate-800" }, u.label),
                        el("span", { class: "block font-mono text-slate-500" }, `${u.username} / ${u.password}`)
                      )
                    )
                  )
                )
              )
            : null
        )
      )
    );
    const target = document.getElementById("app");
    target.innerHTML = "";
    target.appendChild(root);
  }
  render();
}

export function renderRegisterPage() {
  let f = { name: "", email: "", username: "", password: "", department: "Radiology" };
  let error = "";
  let busy = false;

  async function submit() {
    if (!f.name || !f.email || !f.password || !f.username) {
      error = "All fields are required."; return render();
    }
    busy = true; error = ""; render();
    try {
      const data = await api.register({
        username: f.username,
        email: f.email,
        password: f.password,
        name: f.name,
        department: f.department,
      });
      setSession({ token: data.token, user: data.user });
      busy = false;
      toast(`Account created — welcome, ${data.user.name}!`);
      setPage(defaultPage(data.user), { user: data.user, token: data.token });
      return;
    } catch (err) {
      busy = false;
      // The server now lets only an administrator create accounts.
      error = err.status === 401 || err.status === 403
        ? "Self-registration is closed. Ask an administrator to create your account."
        : err.message || "Registration failed";
      render();
    }
  }

  function field(label, key, type = "text") {
    return el("label", { class: "block" },
      el("span", { class: "mb-1 block text-sm font-semibold text-slate-700" }, label),
      el("input", {
        type,
        class: "input",
        value: f[key],
        onInput: (e) => (f[key] = e.target.value),
      })
    );
  }

  function render() {
    const root = el(
      "main",
      { class: "min-h-screen bg-ha-bg flex items-center justify-center p-7" },
      el("div", { class: "card w-full max-w-md" },
        el("h2", { class: "text-3xl font-bold text-slate-900" }, "Create an account"),
        el("p", { class: "mt-2 text-slate-500 text-sm" },
          "New accounts default to the technician role. Radiologists, doctors, and administrators are seeded for the demo."
        ),
        el("form", {
          class: "mt-8 space-y-4",
          onSubmit: (e) => { e.preventDefault(); submit(); },
        },
          field("Name", "name"),
          field("Username", "username"),
          field("Email", "email", "email"),
          field("Password (min. 6 chars)", "password", "password"),
          field("Department", "department"),
          error ? el("p", { role: "alert", class: "rounded-lg bg-red-50 p-3 text-sm text-red-700" }, error) : null,
          el("button", {
            type: "submit",
            class: "btn w-full bg-ha-blue text-white hover:bg-[#074f85]",
            onClick: (e) => { e.preventDefault(); submit(); },
            disabled: busy,
          }, svgIcon("user-plus", { size: 18 }), busy ? "Creating…" : "Create account")
        ),
        el("p", { class: "mt-5 text-center text-sm text-slate-600" },
          "Already have an account? ",
          el("button", { class: "font-bold text-ha-blue hover:underline", onClick: () => setPage("login") }, "Sign in")
        )
      )
    );
    const target = document.getElementById("app");
    target.innerHTML = "";
    target.appendChild(root);
  }
  render();
}
