// Small helpers shared by the app.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 83456 -> "1:23.456"
export function fmtTime(ms) {
  if (ms == null || isNaN(ms)) return "–:––.–––";
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${m}:${String(s).padStart(2, "0")}.${String(r).padStart(3, "0")}`;
}

// signed gap: +0.412 / -1.203
export function fmtGap(ms) {
  if (ms == null) return "";
  if (ms === 0) return "±0.000";
  const sign = ms > 0 ? "+" : "−";
  const a = Math.abs(ms);
  const s = Math.floor(a / 1000), r = a % 1000;
  if (s >= 60) return sign + fmtTime(a);
  return `${sign}${s}.${String(r).padStart(3, "0")}`;
}

export function gapClass(ms) { return ms > 0 ? "gap-pos" : ms < 0 ? "gap-neg" : "gap-zero"; }

// Accepts "1:23.456", "1.23.456", "83.456", "1:23,4", or digits only "123456" (= 1:23.456).
export function parseTime(input) {
  if (!input) return null;
  let s = String(input).trim().replace(/,/g, ".").replace(/\s+/g, "");
  if (/^\d+$/.test(s)) {
    if (s.length < 4) return null;
    const ms = parseInt(s.slice(-3), 10);
    const sec = parseInt(s.slice(-5, -3) || "0", 10);
    const min = parseInt(s.slice(0, -5) || "0", 10);
    if (sec >= 60) return null;
    return min * 60000 + sec * 1000 + ms;
  }
  let m = s.match(/^(\d+)[:.](\d{1,2})\.(\d{1,3})$/);
  if (m) {
    const sec = parseInt(m[2], 10);
    if (sec >= 60) return null;
    return parseInt(m[1], 10) * 60000 + sec * 1000 + parseInt(m[3].padEnd(3, "0"), 10);
  }
  m = s.match(/^(\d+)\.(\d{1,3})$/);
  if (m) return parseInt(m[1], 10) * 1000 + parseInt(m[2].padEnd(3, "0"), 10);
  m = s.match(/^(\d+):(\d{2})$/);
  if (m) return parseInt(m[1], 10) * 60000 + parseInt(m[2], 10) * 1000;
  return null;
}

export const todayStr = (d = new Date()) => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};

export function mondayOf(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (x.getDay() + 6) % 7; // Mon = 0
  x.setDate(x.getDate() - dow);
  return x;
}

export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

export function fmtDate(str) {
  if (!str) return "";
  const [y, m, d] = str.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric", year: (y !== new Date().getFullYear() ? "numeric" : undefined) });
}

// deterministic PRNG so both players see the same weekly combo
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ASSISTS = [
  ["abs", "ABS"],
  ["tc", "Traction control"],
  ["sc", "Stability control"],
  ["line", "Racing line"],
  ["autoShift", "Auto shifting"],
  ["autoClutch", "Auto clutch"],
];

// Pro = no aids (auto clutch ignored), Some = ABS and/or TC only, Full = stability, line or auto shift
export function assistLevel(a = {}) {
  if (a.sc || a.line || a.autoShift) return "Full";
  if (a.abs || a.tc) return "Some";
  return "Pro";
}

export function assistChip(a) {
  const lvl = assistLevel(a);
  return `<span class="chip ${lvl.toLowerCase()}">${lvl}</span>`;
}

export function assistSummary(a = {}) {
  const on = ASSISTS.filter(([k]) => a[k]).map(([, l]) => l);
  return on.length ? on.join(", ") : "No assists";
}

export function toast(msg, err = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast" + (err ? " err" : "");
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2600);
}
