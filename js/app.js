import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc,
  query, where, orderBy, serverTimestamp, Timestamp,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js?v=14";
import {
  esc, fmtTime, fmtGap, gapClass, parseTime, todayStr, mondayOf, addDays, fmtDate, mulberry32,
  ASSISTS, assistLevel, assistChip, assistSummary, toast,
} from "./util.js?v=14";
import { carSvg, trackBadge, CLASS_COLORS } from "./art.js?v=14";

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

const $app = document.getElementById("app");
const CACHE_KEY = "laptimes_cache_v1";
const PREFS_KEY = "laptimes_prefs_v1";

const S = {
  user: null,
  cars: [], carById: {}, classes: [],
  tracks: [], trackById: {},
  players: {},          // uid -> { name }
  laps: new Map(),      // id -> lap
  lastSync: 0,
  syncing: false,
};

// ---------- data ----------
async function loadStatic() {
  const [c, t] = await Promise.all([
    fetch("data/cars.json?v=14").then((r) => r.json()),
    fetch("data/tracks.json?v=14").then((r) => r.json()),
  ]);
  S.cars = c.cars; S.classes = c.classes;
  S.cars.forEach((x) => (S.carById[x.id] = x));
  S.tracks = t.tracks;
  S.tracks.forEach((x) => (S.trackById[x.id] = x));
  // optional extras: photos/maps and real-world references
  try { S.images = await fetch("data/images.json?v=14").then((r) => r.json()); } catch { S.images = { cars: {}, tracks: {} }; }
  try { S.refs = (await fetch("data/references.json?v=14").then((r) => r.json())).references || []; } catch { S.refs = []; }
}

// ---------- art helpers ----------
function carArt(car, { big = false } = {}) {
  const img = S.images?.cars?.[car.id];
  if (!img) return carSvg(car);
  return `<img src="${esc(img.src)}" alt="${esc(car.name)}" loading="lazy" class="photo" onerror="this.replaceWith(document.createRange().createContextualFragment(this.dataset.fb))" data-fb="${esc(carSvg(car))}">`;
}
function trackArt(t) {
  const img = S.images?.tracks?.[t.id];
  if (!img) return trackBadge(t);
  return `<img src="${esc(img.src)}" alt="${esc(t.name)} layout" loading="lazy" class="map">`;
}
function credit(img, what) {
  if (!img) return "";
  return `<div class="credit">${what}: <a href="${esc(img.page)}" target="_blank" rel="noopener">${esc(img.author || "Unknown")}</a> · ${esc(img.license)} · Wikimedia Commons</div>`;
}
function refsFor(trackId) { return (S.refs || []).filter((r) => r.trackId === trackId).sort((a, b) => a.timeMs - b.timeMs); }

function refRow(r, laps) {
  // best player lap to compare: exact car if the reference names one, otherwise same class
  const pool = laps.filter((l) => !l.guest && l.trackId === r.trackId && (r.carId ? l.carId === r.carId : S.carById[l.carId]?.class === r.class));
  const best = pool.sort((a, b) => a.timeMs - b.timeMs)[0];
  const cmp = best ? `<div class="small">${esc(driverName(best))} ${fmtTime(best.timeMs)} <span class="gap-pill ${gapClass(best.timeMs - r.timeMs)}">${fmtGap(best.timeMs - r.timeMs)}</span></div>` : "";
  const carLink = r.carId ? `<a href="#/car/${r.carId}" class="link" style="font-size:12px">In game: ${esc(S.carById[r.carId].name)}</a>` : (r.class ? `<span class="small">Compares to ${esc(r.class)} laps</span>` : "");
  return `<div class="row">
    <div class="pos" style="width:6px"></div>
    <div class="main">
      <div class="title">${esc(r.vehicle)} <span class="chip ref">${esc(r.category)}</span></div>
      <div class="meta">${esc(r.driver || "")}${r.driver ? " · " : ""}${r.year || ""}${r.note ? " · " + esc(r.note) : ""} · <a href="${esc(r.source)}" target="_blank" rel="noopener">source</a></div>
      <div style="margin-top:3px">${carLink}</div>
    </div>
    <div class="right"><div class="time">${fmtTime(r.timeMs)}</div>${cmp}</div>
  </div>`;
}

function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (!c || c.uid !== S.user?.uid) return;
    S.lastSync = c.lastSync || 0;
    S.players = c.players || {};
    (c.laps || []).forEach((l) => S.laps.set(l.id, l));
  } catch { /* ignore */ }
}

function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      uid: S.user?.uid, lastSync: S.lastSync, players: S.players, laps: [...S.laps.values()],
    }));
  } catch { /* storage full or blocked */ }
}

const tsMs = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : typeof v === "number" ? v : 0);

function normLap(id, d) {
  return {
    id,
    driverUid: d.driverUid || null,
    guest: !!d.guest,
    guestName: d.guestName || "",
    trackId: d.trackId,
    carId: d.carId,
    timeMs: d.timeMs,
    assists: d.assists || {},
    date: d.date,
    note: d.note || "",
    addedBy: d.addedBy,
    createdAt: tsMs(d.createdAt) || Date.now(),
    updatedAt: tsMs(d.updatedAt) || Date.now(),
    deleted: !!d.deleted,
  };
}

// Incremental sync: only laps changed since the last sync are read, which keeps reads tiny.
async function sync(showToast = false) {
  if (S.syncing || !S.user) return;
  S.syncing = true;
  document.getElementById("refreshBtn").classList.add("spin");
  try {
    const since = Math.max(0, S.lastSync - 120000);
    const q = query(collection(db, "laps"), where("updatedAt", ">", Timestamp.fromMillis(since)), orderBy("updatedAt"));
    const [snap, psnap] = await Promise.all([getDocs(q), getDocs(collection(db, "players"))]);
    let changed = 0;
    snap.forEach((d) => {
      const lap = normLap(d.id, d.data());
      S.laps.set(d.id, lap);
      if (lap.updatedAt > S.lastSync) S.lastSync = lap.updatedAt;
      changed++;
    });
    psnap.forEach((d) => (S.players[d.id] = { name: d.data().name || "Driver", color: d.data().color || "" }));
    saveCache();
    renderUserBtn();
    if (showToast) toast(changed ? `Updated · ${changed} change${changed > 1 ? "s" : ""}` : "Up to date");
    render();
  } catch (e) {
    console.error(e);
    if (e.code === "permission-denied") toast("No access — this account isn't on the list", true);
    else toast("Couldn't refresh: " + (e.message || e), true);
  } finally {
    S.syncing = false;
    document.getElementById("refreshBtn").classList.remove("spin");
  }
}

const liveLaps = () => [...S.laps.values()].filter((l) => !l.deleted && S.carById[l.carId] && S.trackById[l.trackId]);

function driverKey(l) { return l.guest ? "guest:" + (l.guestName || "Guest").toLowerCase() : l.driverUid; }
const PLAYER_COLORS = ["#4da3ff", "#3ddc84", "#ff9f40", "#c084fc", "#ff5d73", "#ffd23f"];
const GUEST_COLOR = "#9aa4b2";
function playerColor(uid) {
  if (!uid || !S.players[uid]) return GUEST_COLOR;
  if (S.players[uid].color) return S.players[uid].color;
  const i = playerUids().indexOf(uid);            // default: first player blue, second green
  return PLAYER_COLORS[(i < 0 ? 0 : i) % PLAYER_COLORS.length];
}
function lapColor(l) { return l.guest ? GUEST_COLOR : playerColor(l.driverUid); }
function driverName(l) { return l.guest ? (l.guestName || "Guest") : (S.players[l.driverUid]?.name || "Driver"); }
function playerUids() { return Object.keys(S.players).sort((a, b) => (S.players[a].name || "").localeCompare(S.players[b].name || "")); }

// best lap per driver from a list
function bestPerDriver(laps) {
  const m = new Map();
  for (const l of laps) {
    const k = driverKey(l);
    const cur = m.get(k);
    if (!cur || l.timeMs < cur.timeMs) m.set(k, l);
  }
  return [...m.values()].sort((a, b) => a.timeMs - b.timeMs);
}

// ---------- prefs ----------
function prefs() { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}"); } catch { return {}; } }
function setPrefs(p) { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), ...p })); }

// ---------- weekly combo ----------
const EPOCH_MONDAY = new Date(2024, 0, 1); // a Monday
function weekIndex(monday) { return Math.round((monday - EPOCH_MONDAY) / (7 * 864e5)); }

function weeklyCombo(monday = mondayOf()) {
  const idx = weekIndex(monday);
  const rnd = mulberry32(idx * 7919 + 1337);
  const cars = S.cars.filter((c) => c.class !== "Drift");
  const tracks = S.tracks.filter((t) => !t.hillclimb);
  const car = cars[Math.floor(rnd() * cars.length)];
  const track = tracks[Math.floor(rnd() * tracks.length)];
  return { car, track, monday, sunday: addDays(monday, 6) };
}

function weeklyStandings(combo) {
  const from = todayStr(combo.monday), to = todayStr(combo.sunday);
  const laps = liveLaps().filter((l) => !l.guest && l.trackId === combo.track.id && l.carId === combo.car.id && l.date >= from && l.date <= to);
  return bestPerDriver(laps);
}

// ---------- head to head ----------
function headToHead() {
  const byCombo = new Map();
  for (const l of liveLaps()) {
    if (l.guest) continue;
    const k = l.trackId + "|" + l.carId;
    if (!byCombo.has(k)) byCombo.set(k, []);
    byCombo.get(k).push(l);
  }
  const wins = {}; let contested = 0;
  for (const laps of byCombo.values()) {
    const best = bestPerDriver(laps);
    if (best.length < 2) continue;
    contested++;
    wins[best[0].driverUid] = (wins[best[0].driverUid] || 0) + 1;
  }
  return { wins, contested, combos: byCombo.size };
}

// ---------- UI pieces ----------
// Lap lists as a plain table: time near the left so it's visible without scrolling on a phone
function lapTable(laps, { ranked = false, gap = false, showTrack = true, showCar = true, empty = "No laps match." } = {}) {
  if (!laps.length) return `<div class="list"><div class="empty">${empty}</div></div>`;
  const lead = laps[0].timeMs;
  const head = [ranked ? "<th>#</th>" : "", "<th>Driver</th>", '<th class="r">Time</th>', gap ? '<th class="r">Gap</th>' : "",
    showCar ? "<th>Car</th><th>Class</th>" : "", showTrack ? "<th>Track</th>" : "", "<th>Assists</th>", "<th>Date</th>"].join("");
  const body = laps.map((l, i) => {
    const car = S.carById[l.carId], tr = S.trackById[l.trackId], lvl = assistLevel(l.assists), d = l.timeMs - lead;
    return `<tr data-lap="${l.id}" class="${ranked && i === 0 ? "p1" : ""}">
      ${ranked ? `<td class="pos">${i + 1}</td>` : ""}
      <td class="drv" style="color:${lapColor(l)}">${esc(driverName(l))}${l.guest ? ' <span class="muted">(guest)</span>' : ""}</td>
      <td class="r time">${fmtTime(l.timeMs)}</td>
      ${gap ? `<td class="r gap ${i === 0 ? "" : gapClass(d)}">${i === 0 ? "—" : fmtGap(d)}</td>` : ""}
      ${showCar ? `<td>${esc(car.name)}</td><td style="color:${CLASS_COLORS[car.class]}">${esc(car.class)}</td>` : ""}
      ${showTrack ? `<td>${esc(tr.name)}</td>` : ""}
      <td class="lvl-${lvl.toLowerCase()}">${lvl}</td>
      <td class="muted">${fmtDate(l.date)}</td>
    </tr>`;
  }).join("");
  return `<div class="table-wrap"><table class="laps"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function bindLapRows(root = $app) {
  root.querySelectorAll("[data-lap]").forEach((el) => el.addEventListener("click", () => (location.hash = "#/lap/" + el.dataset.lap)));
}

function carOptions(selected, { any = false, by = prefs().carSort || "class" } = {}) {
  let html = any ? `<option value="">All cars</option>` : "";
  const groups = by === "make" ? [...new Set(S.cars.map((c) => c.make))].sort((a, b) => a.localeCompare(b)) : S.classes;
  for (const g of groups) {
    const cars = S.cars.filter((c) => (by === "make" ? c.make : c.class) === g)
      .sort((a, b) => (by === "make" ? a.name.localeCompare(b.name) : 0));
    if (!cars.length) continue;
    html += `<optgroup label="${esc(g)}">` + cars.map((c) => `<option value="${c.id}" ${c.id === selected ? "selected" : ""}>${esc(c.name)}${by === "make" ? ` (${esc(c.class)})` : ""}</option>`).join("") + `</optgroup>`;
  }
  return html;
}

function carSortSeg(id) {
  const by = prefs().carSort || "class";
  return `<div class="seg" id="${id}"><button type="button" data-by="class" class="${by === "class" ? "on" : ""}">By class</button><button type="button" data-by="make" class="${by === "make" ? "on" : ""}">By make</button></div>`;
}

function trackOptions(selected, { any = false } = {}) {
  let html = any ? `<option value="">All tracks</option>` : "";
  const venues = [...new Set(S.tracks.map((t) => t.venue))];
  for (const v of venues) {
    html += `<optgroup label="${esc(v)}">` + S.tracks.filter((t) => t.venue === v)
      .map((t) => `<option value="${t.id}" ${t.id === selected ? "selected" : ""}>${esc(t.name)}</option>`).join("") + `</optgroup>`;
  }
  return html;
}

function classOptions(selected) {
  return `<option value="">All classes</option>` + S.classes.map((c) => `<option ${c === selected ? "selected" : ""}>${esc(c)}</option>`).join("");
}

const PERIODS = [["", "All time"], ["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"], ["365", "Last year"]];
function periodOptions(sel) { return PERIODS.map(([v, l]) => `<option value="${v}" ${v === sel ? "selected" : ""}>${l}</option>`).join(""); }
function inPeriod(l, days) { return !days || l.date >= todayStr(addDays(new Date(), -Number(days))); }

function setActiveTab(name) {
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === name));
}

// ---------- pages ----------
function pageHome() {
  setActiveTab("home");
  const combo = weeklyCombo();
  const standings = weeklyStandings(combo);
  const uids = playerUids();
  const now = new Date();
  const msLeft = addDays(combo.monday, 7) - now;
  const dLeft = Math.floor(msLeft / 864e5), hLeft = Math.floor((msLeft % 864e5) / 36e5);

  const pair = [...uids, "_p1", "_p2"].slice(0, 2);
  const sides = pair.map((uid) => {
    const lap = standings.find((l) => l.driverUid === uid);
    return { uid, name: S.players[uid]?.name || "Waiting for driver", lap };
  });
  const best = standings[0];
  const sideHtml = (s) => `<div class="side ${best && s.lap && s.lap.id === best.id ? "lead" : ""}" style="border-top:3px solid ${playerColor(s.uid)}">
      <div class="name" style="color:${playerColor(s.uid)}">${esc(s.name)}</div>
      <div class="t">${s.lap ? fmtTime(s.lap.timeMs) : "—"}</div>
      ${s.lap && best && s.lap.id !== best.id ? `<span class="gap-pill gap-pos">${fmtGap(s.lap.timeMs - best.timeMs)}</span>` : s.lap ? `<span class="gap-pill gap-neg">Leading</span>` : `<span class="small">No lap yet</span>`}
    </div>`;

  const last = weeklyCombo(addDays(combo.monday, -7));
  const lastSt = weeklyStandings(last);
  const lastWinner = lastSt[0];

  const h2h = headToHead();
  const a = sides[0], b = sides[1];
  const wa = h2h.wins[a.uid] || 0, wb = h2h.wins[b.uid] || 0;

  const laps = liveLaps();
  const recent = [...laps].sort((x, y) => y.createdAt - x.createdAt).slice(0, 10);

  $app.innerHTML = `
    <div class="hero">
      <div class="eyebrow">Weekly combo · ${fmtDate(todayStr(combo.monday))} – ${fmtDate(todayStr(combo.sunday))}</div>
      <h3><a href="#/track/${combo.track.id}">${esc(combo.track.name)}</a></h3>
      <div class="combo-car"><a href="#/car/${combo.car.id}">${esc(combo.car.name)}</a> · <span style="color:${CLASS_COLORS[combo.car.class]}">${esc(combo.car.class)}</span></div>
      <div class="countdown">New combo in ${dLeft}d ${hLeft}h · fastest lap by Sunday night wins</div>
      <div class="duel">${sideHtml(a)}<div class="vs">VS</div>${sideHtml(b)}</div>
      <div class="spacer"></div>
      <a class="btn" style="display:block;text-align:center;position:relative;z-index:1" href="#/add?track=${combo.track.id}&car=${combo.car.id}">Log a weekly lap</a>
    </div>

    <h2>Head to head</h2>
    <div class="card">
      <div class="flex-between"><div><div class="small" style="color:${playerColor(a.uid)};font-weight:700">${esc(a.name)}</div><div class="mono" style="font-size:28px;font-weight:800">${wa}</div></div>
      <div class="small" style="text-align:center">combos owned<br>${h2h.contested} contested</div>
      <div class="right-align"><div class="small" style="color:${playerColor(b.uid)};font-weight:700">${esc(b.name)}</div><div class="mono" style="font-size:28px;font-weight:800">${wb}</div></div></div>
      <div class="h2h-bar"><span style="flex:${wa || 0.0001};background:${playerColor(a.uid)}"></span><span style="flex:${wb || 0.0001};background:${playerColor(b.uid)}"></span></div>
    </div>

    <div class="spacer"></div>
    <div class="stats">
      <div class="stat"><div class="v">${laps.length}</div><div class="l">Laps</div></div>
      <div class="stat"><div class="v">${new Set(laps.map((l) => l.trackId)).size}</div><div class="l">Tracks</div></div>
      <div class="stat"><div class="v">${new Set(laps.map((l) => l.carId)).size}</div><div class="l">Cars</div></div>
    </div>

    <h2>Last week</h2>
    <div class="card">
      <div class="small">${esc(last.track.name)} · ${esc(last.car.name)}</div>
      ${lastWinner ? `<div class="flex-between" style="margin-top:6px"><div style="font-weight:800;font-size:18px">🏆 <span style="color:${lapColor(lastWinner)}">${esc(driverName(lastWinner))}</span></div><div class="time" style="font-size:18px;font-weight:700">${fmtTime(lastWinner.timeMs)}</div></div>`
        : `<div class="sub" style="margin-top:6px">Nobody set a time.</div>`}
    </div>

    <h2>Recent laps</h2>
    ${lapTable(recent, { empty: "No laps yet. Tap <b>Add lap</b> to log your first one." })}
    ${recent.length ? `<div class="spacer"></div><a class="link" href="#/laps">All laps →</a>` : ""}
  `;
  bindLapRows();
}

function pageTracks() {
  setActiveTab("tracks");
  const laps = liveLaps();
  const q = (pageTracks.q || "").toLowerCase();
  const list = S.tracks.filter((t) => !q || t.name.toLowerCase().includes(q) || t.country.toLowerCase().includes(q));
  $app.innerHTML = `
    <h1>Tracks</h1>
    <input class="search" id="q" placeholder="Search tracks" value="${esc(pageTracks.q || "")}">
    <div class="grid grid-2">${list.map((t) => {
      const tl = laps.filter((l) => l.trackId === t.id);
      return `<a class="tile" href="#/track/${t.id}">
        <div class="art art-map">${trackArt(t)}</div>
        <div class="tname">${esc(t.name)}</div>
        <div class="tmeta">${esc(t.country)}${t.lengthKm ? ` · ${t.lengthKm.toFixed(2)} km` : ""}${t.fictional ? " · fictional" : ""}</div>
        <div class="tmeta">${tl.length ? `${tl.length} lap${tl.length > 1 ? "s" : ""}` : "No laps yet"}</div>
      </a>`;
    }).join("")}</div>`;
  const qi = document.getElementById("q");
  qi.addEventListener("input", () => { pageTracks.q = qi.value; const pos = qi.selectionStart; pageTracks(); const n = document.getElementById("q"); n.focus(); n.setSelectionRange(pos, pos); });
}

function filterBar(f, { car = true, cls = true, track = false } = {}) {
  return `<div class="filters">
    ${cls ? `<select data-f="cls">${classOptions(f.cls)}</select>` : ""}
    ${car ? `<select data-f="car">${carOptions(f.car, { any: true })}</select>` : ""}
    ${track ? `<select data-f="track">${trackOptions(f.track, { any: true })}</select>` : ""}
    <select data-f="assist"><option value="">All assists</option>${["Pro", "Some", "Full"].map((x) => `<option ${f.assist === x ? "selected" : ""}>${x}</option>`).join("")}</select>
    <select data-f="period">${periodOptions(f.period || "")}</select>
    <select data-f="guests"><option value="1" ${f.guests !== "0" ? "selected" : ""}>Guests shown</option><option value="0" ${f.guests === "0" ? "selected" : ""}>Guests hidden</option></select>
    <select data-f="mode"><option value="best" ${f.mode !== "all" ? "selected" : ""}>Best per driver</option><option value="all" ${f.mode === "all" ? "selected" : ""}>Every lap</option></select>
  </div>`;
}

function bindFilters(f, rerender) {
  $app.querySelectorAll("[data-f]").forEach((el) => el.addEventListener("change", () => { f[el.dataset.f] = el.value; rerender(); }));
}

function applyFilters(laps, f) {
  return laps.filter((l) =>
    (!f.cls || S.carById[l.carId].class === f.cls) &&
    (!f.car || l.carId === f.car) &&
    (!f.track || l.trackId === f.track) &&
    (!f.assist || assistLevel(l.assists) === f.assist) &&
    inPeriod(l, f.period) &&
    (f.guests === "0" ? !l.guest : true));
}

const trackFilters = {};
function pageTrack(id) {
  setActiveTab("tracks");
  const t = S.trackById[id];
  if (!t) return notFound();
  const f = (trackFilters[id] ||= { guests: "1", mode: "best" });
  let laps = applyFilters(liveLaps().filter((l) => l.trackId === id), f);
  // best per driver per car keeps different cars visible on a track leaderboard
  let rows;
  if (f.mode === "all") rows = laps.sort((a, b) => a.timeMs - b.timeMs);
  else {
    const m = new Map();
    for (const l of laps) { const k = driverKey(l) + "|" + l.carId; const c = m.get(k); if (!c || l.timeMs < c.timeMs) m.set(k, l); }
    rows = [...m.values()].sort((a, b) => a.timeMs - b.timeMs);
  }
  const lead = rows[0]?.timeMs;
  $app.innerHTML = `
    <a class="back" href="#/tracks">← Tracks</a>
    <div class="hero-art art-map">${trackArt(t)}</div>
    <div class="page-head">
      <div><h1 style="margin:0">${esc(t.name)}</h1><div class="sub">${esc(t.country)}${t.lengthKm ? ` · ${t.lengthKm.toFixed(3)} km` : ""}</div></div></div>
    <a class="btn secondary" style="display:block;text-align:center" href="#/add?track=${t.id}">+ Add a lap here</a>
    <h2>Leaderboard</h2>
    ${filterBar(f, { car: true, cls: true })}
    ${lapTable(rows, { ranked: true, gap: true, showTrack: false })}
    <h2>Real-world reference</h2>
    ${(() => { const rs = refsFor(t.id); return rs.length
      ? `<div class="list">${rs.map((r) => refRow(r, liveLaps())).join("")}</div><div class="credit">Real race lap records by class, plus published road-car times. The right column shows your best lap in the same car, or else the same class.</div>`
      : `<div class="card small">No published reference times for this layout yet.</div>`; })()}
    ${credit(S.images?.tracks?.[t.id], "Map")}`;
  bindFilters(f, () => pageTrack(id));
  bindLapRows();
}

function pageCars() {
  setActiveTab("cars");
  const laps = liveLaps();
  const p = pageCars;
  const q = (p.q || "").toLowerCase();
  const cls = p.cls || "";
  const by = prefs().carSort || "class";
  let html = `<h1>Cars</h1>
    <input class="search" id="q" placeholder="Search ${S.cars.length} cars" value="${esc(p.q || "")}">
    <div class="filters">${carSortSeg("carSort")}<select id="cls">${classOptions(cls)}</select>
      <select id="driven"><option value="">All cars</option><option value="1" ${p.driven === "1" ? "selected" : ""}>Driven only</option></select></div>`;
  const groups = by === "make" ? [...new Set(S.cars.map((c) => c.make))].sort((a, b) => a.localeCompare(b)) : S.classes;
  for (const g of groups) {
    let cars = S.cars.filter((x) => (by === "make" ? x.make : x.class) === g && (!cls || x.class === cls) && (!q || x.name.toLowerCase().includes(q)));
    if (p.driven === "1") cars = cars.filter((x) => laps.some((l) => l.carId === x.id));
    if (!cars.length) continue;
    const color = by === "make" ? "var(--text)" : CLASS_COLORS[g];
    html += `<h2 class="class-head"><span style="color:${color}">${esc(g)}</span><span>${cars.length}</span></h2>
      <div class="grid grid-2">${cars.map((car) => {
        const n = laps.filter((l) => l.carId === car.id).length;
        return `<a class="tile" href="#/car/${car.id}"><div class="art">${carArt(car)}</div>
          <div class="tname">${esc(car.name)}</div><div class="tmeta">${by === "make" ? `<span style="color:${CLASS_COLORS[car.class]}">${esc(car.class)}</span> · ` : ""}${n ? `${n} lap${n > 1 ? "s" : ""}` : "Not driven yet"}</div></a>`;
      }).join("")}</div>`;
  }
  $app.innerHTML = html;
  const qi = document.getElementById("q");
  qi.addEventListener("input", () => { p.q = qi.value; const pos = qi.selectionStart; pageCars(); const n = document.getElementById("q"); n.focus(); n.setSelectionRange(pos, pos); });
  document.getElementById("cls").addEventListener("change", (e) => { p.cls = e.target.value; pageCars(); });
  document.getElementById("driven").addEventListener("change", (e) => { p.driven = e.target.value; pageCars(); });
  document.getElementById("carSort").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { setPrefs({ carSort: b.dataset.by }); pageCars(); }));
}

const carFilters = {};
function pageCar(id) {
  setActiveTab("cars");
  const car = S.carById[id];
  if (!car) return notFound();
  const f = (carFilters[id] ||= { guests: "1", mode: "best" });
  const laps = applyFilters(liveLaps().filter((l) => l.carId === id), f);
  const byTrack = new Map();
  for (const l of laps) { if (!byTrack.has(l.trackId)) byTrack.set(l.trackId, []); byTrack.get(l.trackId).push(l); }
  const sections = S.tracks.filter((t) => byTrack.has(t.id)).map((t) => {
    const rows = f.mode === "all" ? byTrack.get(t.id).sort((a, b) => a.timeMs - b.timeMs) : bestPerDriver(byTrack.get(t.id));
    const lead = rows[0].timeMs;
    return `<h2><a href="#/track/${t.id}">${esc(t.name)} →</a></h2>
      ${lapTable(rows, { ranked: true, gap: true, showTrack: false, showCar: false })}`;
  }).join("");
  $app.innerHTML = `
    <a class="back" href="#/cars">← Cars</a>
    <div class="hero-art">${carArt(car)}</div>
    <div class="page-head">
      <div><h1 style="margin:0;font-size:22px">${esc(car.name)}</h1>
      <div class="sub"><span style="color:${CLASS_COLORS[car.class]};font-weight:700">${esc(car.class)}</span> · ${esc(car.make)}</div></div></div>
    <a class="btn secondary" style="display:block;text-align:center" href="#/add?car=${car.id}">+ Add a lap in this car</a>
    <h2>Best times by track</h2>
    ${filterBar(f, { car: false, cls: false, track: true })}
    ${sections || `<div class="list"><div class="empty">No laps in this car yet.</div></div>`}
    ${(() => { const rs = (S.refs || []).filter((r) => r.carId === car.id).sort((a, b) => a.trackId.localeCompare(b.trackId));
      return rs.length ? `<h2>Real-world times for this car</h2><div class="list">${rs.map((r) => refRow({ ...r }, liveLaps()).replace('<div class="title">', `<div class="title"><a href="#/track/${r.trackId}">${esc(S.trackById[r.trackId].name)}</a> · `)).join("")}</div>` : ""; })()}
    ${credit(S.images?.cars?.[car.id], "Photo")}`;
  bindFilters(f, () => pageCar(id));
  bindLapRows();
}

const lapsFilters = { guests: "1", mode: "all" };
function pageLaps() {
  setActiveTab("laps");
  const f = lapsFilters;
  let laps = applyFilters(liveLaps(), f);
  if (f.driver) laps = laps.filter((l) => driverKey(l) === f.driver || (f.driver === "guests" && l.guest));
  laps.sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt - a.createdAt));
  $app.innerHTML = `<h1>All laps</h1>
    <div class="filters">
      <select id="drv"><option value="">All drivers</option>${playerUids().map((u) => `<option value="${u}" ${f.driver === u ? "selected" : ""}>${esc(S.players[u].name)}</option>`).join("")}<option value="guests" ${f.driver === "guests" ? "selected" : ""}>Guests</option></select>
    </div>
    ${filterBar(f, { car: true, cls: true, track: true }).replace(/<select data-f="mode">[\s\S]*?<\/select>/, "")}
    <div class="small" style="margin-bottom:8px">${laps.length} lap${laps.length === 1 ? "" : "s"}</div>
    ${lapTable(laps.slice(0, 300))}`;
  document.getElementById("drv").addEventListener("change", (e) => { f.driver = e.target.value; pageLaps(); });
  bindFilters(f, pageLaps);
  bindLapRows();
}

function pageLap(id) {
  const l = S.laps.get(id);
  if (!l || l.deleted) return notFound();
  const car = S.carById[l.carId], t = S.trackById[l.trackId];
  const mine = l.addedBy === S.user.uid;
  const sameCombo = bestPerDriver(liveLaps().filter((x) => x.trackId === l.trackId && x.carId === l.carId));
  const lead = sameCombo[0]?.timeMs;
  $app.innerHTML = `
    <a class="back" href="#/" id="backLink">← Back</a>
    <div class="card">
      <div class="eyebrow" style="color:${lapColor(l)}">${esc(driverName(l))}${l.guest ? " · guest" : ""}</div>
      <div class="time" style="font-size:40px;font-weight:800;margin:6px 0">${fmtTime(l.timeMs)}</div>
      <div><a href="#/track/${t.id}" class="link">${esc(t.name)}</a></div>
      <div style="margin-top:4px"><a href="#/car/${car.id}">${esc(car.name)}</a> · <span style="color:${CLASS_COLORS[car.class]}">${esc(car.class)}</span></div>
      <div class="spacer"></div>
      <div>${assistChip(l.assists)} <span class="small">${esc(assistSummary(l.assists))}</span></div>
      <div class="small" style="margin-top:8px">${fmtDate(l.date)}</div>
      ${l.note ? `<div style="margin-top:10px;white-space:pre-wrap">${esc(l.note)}</div>` : ""}
    </div>
    ${(() => { const rs = refsFor(l.trackId).filter((r) => r.carId === l.carId || (!r.carId && r.class === car.class));
      return rs.length ? `<h2>Real-world reference</h2><div class="list">${rs.slice(0, 3).map((r) => `<div class="row"><div class="pos" style="width:6px"></div><div class="main"><div class="title">${esc(r.vehicle)} <span class="chip ref">${esc(r.category)}</span></div><div class="meta">${esc(r.driver || "")} ${r.year || ""} · <a href="${esc(r.source)}" target="_blank" rel="noopener">source</a></div></div><div class="right"><div class="time">${fmtTime(r.timeMs)}</div><span class="gap-pill ${gapClass(l.timeMs - r.timeMs)}">${fmtGap(l.timeMs - r.timeMs)}</span></div></div>`).join("")}</div>` : ""; })()}
    <h2>This combo</h2>
    ${lapTable(sameCombo, { ranked: true, gap: true, showTrack: false, showCar: false })}
    ${mine ? `<div class="spacer"></div><div class="btn-row"><a class="btn secondary" style="text-align:center" href="#/add?edit=${l.id}">Edit</a><button class="btn danger" id="del">Delete</button></div>` : ""}`;
  bindLapRows();
  document.getElementById("backLink").addEventListener("click", (e) => {
    if (history.length > 1) { e.preventDefault(); history.back(); }
  });
  if (mine) document.getElementById("del").addEventListener("click", async () => {
    if (!confirm("Delete this lap?")) return;
    try {
      await updateDoc(doc(db, "laps", l.id), { deleted: true, updatedAt: serverTimestamp() });
      S.laps.set(l.id, { ...l, deleted: true });
      saveCache();
      toast("Lap deleted");
      location.hash = "#/laps";
    } catch (e) { toast("Couldn't delete: " + e.message, true); }
  });
}

function pageAdd(params) {
  setActiveTab("add");
  const editing = params.get("edit") ? S.laps.get(params.get("edit")) : null;
  if (params.get("edit") && (!editing || editing.addedBy !== S.user.uid)) return notFound();
  const p = prefs();
  const v = editing || {
    trackId: params.get("track") || p.trackId || S.tracks[0].id,
    carId: params.get("car") || p.carId || S.cars[0].id,
    assists: p.assists || { abs: true, tc: true, autoClutch: true },
    date: todayStr(),
    guest: false, guestName: p.guestName || "", note: "",
  };
  let guest = !!v.guest;
  $app.innerHTML = `
    <h1>${editing ? "Edit lap" : "Add lap"}</h1>
    <form class="form" id="f" autocomplete="off" novalidate>
      <div class="field"><label>Driver</label>
        <div class="driver-pick"><button type="button" data-g="0" class="${guest ? "" : "on"}">${esc(S.players[S.user.uid]?.name || "Me")}</button><button type="button" data-g="1" class="${guest ? "on" : ""}">Guest</button></div>
        <input id="guestName" placeholder="Guest's name" value="${esc(v.guestName)}" style="margin-top:8px;${guest ? "" : "display:none"}">
      </div>
      <div class="field"><label>Track</label><select id="track">${trackOptions(v.trackId)}</select></div>
      <div class="field"><div class="flex-between" style="margin-bottom:6px"><label style="margin:0">Car</label>${carSortSeg("carSort")}</div><select id="car">${carOptions(v.carId)}</select></div>
      <div class="field"><label>Lap time</label>
        <div class="time-wrap"><input id="time" class="time-input" inputmode="numeric" autocomplete="off" value=""><div class="time-ghost" id="timeGhost" aria-hidden="true"></div></div>
        <div class="hint" id="timeHint">Just type the digits: 0058233 becomes 00:58.233</div></div>
      <div class="field"><label>Assists</label><div class="toggles">${ASSISTS.map(([k, label]) =>
        `<label class="toggle"><span>${label}</span><input type="checkbox" data-a="${k}" ${v.assists?.[k] ? "checked" : ""}><span class="sw"></span></label>`).join("")}</div>
        <div class="hint">Level: <span id="lvl"></span></div></div>
      <div class="field"><label>Date</label><input type="date" id="date" value="${v.date}" max="${todayStr()}"></div>
      <div class="field"><label>Notes (optional)</label><textarea id="note" placeholder="Setup changes, tyres, anything worth remembering">${esc(v.note)}</textarea></div>
      <button class="btn" id="save" type="submit">${editing ? "Save changes" : "Save lap"}</button>
    </form>`;

  const $ = (id) => document.getElementById(id);
  $("carSort").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    setPrefs({ carSort: b.dataset.by });
    const cur = $("car").value;
    $("car").innerHTML = carOptions(cur);
    $("carSort").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
  }));
  const assists = () => Object.fromEntries(ASSISTS.map(([k]) => [k, $app.querySelector(`[data-a="${k}"]`).checked]));
  const showLvl = () => { $("lvl").innerHTML = assistChip(assists()); };
  showLvl();
  $app.querySelectorAll("[data-a]").forEach((el) => el.addEventListener("change", showLvl));
  $app.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => {
    guest = b.dataset.g === "1";
    $app.querySelectorAll("[data-g]").forEach((x) => x.classList.toggle("on", x === b));
    $("guestName").style.display = guest ? "" : "none";
    if (guest) $("guestName").focus();
  }));
  // Digits-only time entry: separators fill in automatically as MM:SS.mmm
  let digits = "";
  const HINT = "Just type the digits: 0058233 becomes 00:58.233";
  const fmtDigits = (d) => [...d].map((c, i) => (i === 2 ? ":" : i === 4 ? "." : "") + c).join("");
  const TEMPLATE = "00:00.000";
  const showTime = () => {
    const typed = fmtDigits(digits), rest = TEMPLATE.slice(typed.length);
    const el = $("time");
    el.value = typed + rest;                         // full width keeps the caret lined up with the ghost text
    $("timeGhost").innerHTML = `<span class="typed">${typed}</span><span class="rest">${rest}</span>`;
    if (document.activeElement === el) el.setSelectionRange(typed.length, typed.length);
    if (!digits) return ($("timeHint").textContent = HINT);
    if (digits.length < 7) return ($("timeHint").textContent = `${7 - digits.length} more digit${digits.length === 6 ? "" : "s"}`);
    const sec = parseInt(digits.slice(2, 4), 10);
    $("timeHint").textContent = sec >= 60 ? "Seconds must be under 60" : "✓ " + fmtTime(parseTime($("time").value));
  };
  if (editing) {
    const m = Math.floor(editing.timeMs / 60000), sec = Math.floor((editing.timeMs % 60000) / 1000), ms = editing.timeMs % 1000;
    digits = String(Math.min(m, 99)).padStart(2, "0") + String(sec).padStart(2, "0") + String(ms).padStart(3, "0");
  }
  showTime();
  $("time").addEventListener("beforeinput", (e) => {
    e.preventDefault();
    if (e.inputType && e.inputType.startsWith("delete")) digits = digits.slice(0, -1);
    else if (e.data) digits = (digits + e.data.replace(/\D/g, "")).slice(0, 7);
    showTime();
  });
  $("time").addEventListener("input", showTime);   // fallback: undo anything that slipped past beforeinput
  const caretToEnd = () => setTimeout(() => { const n = fmtDigits(digits).length; $("time").setSelectionRange(n, n); }, 0);
  $("time").addEventListener("focus", caretToEnd);
  $("time").addEventListener("click", caretToEnd);

  $("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const timeMs = digits.length === 7 ? parseTime($("time").value) : null;
    if (!timeMs) return toast("Enter the full time: 7 digits, like 0058233", true);
    if (guest && !$("guestName").value.trim()) return toast("Enter the guest's name", true);
    const data = {
      driverUid: guest ? null : S.user.uid,
      guest,
      guestName: guest ? $("guestName").value.trim().slice(0, 40) : "",
      trackId: $("track").value,
      carId: $("car").value,
      timeMs,
      assists: assists(),
      date: $("date").value || todayStr(),
      note: $("note").value.trim().slice(0, 500),
      addedBy: S.user.uid,
      deleted: false,
      updatedAt: serverTimestamp(),
    };
    $("save").disabled = true;
    try {
      let id;
      if (editing) {
        await updateDoc(doc(db, "laps", editing.id), data);
        id = editing.id;
      } else {
        data.createdAt = serverTimestamp();
        const ref = await addDoc(collection(db, "laps"), data);
        id = ref.id;
      }
      const now = Date.now();
      S.laps.set(id, normLap(id, { ...data, createdAt: editing?.createdAt || now, updatedAt: now }));
      saveCache();
      setPrefs({ trackId: data.trackId, carId: data.carId, assists: data.assists, guestName: guest ? data.guestName : prefs().guestName });
      toast(editing ? "Lap updated" : `Saved ${fmtTime(timeMs)}`);
      if (editing) history.back();            // back to the lap you were editing
      else location.replace("#/lap/" + id);   // replace the form, so Back returns to where you started
    } catch (err) {
      console.error(err);
      toast(err.code === "permission-denied" ? "Not allowed — check the security rules" : "Couldn't save: " + err.message, true);
      $("save").disabled = false;
    }
  });
}

function pageAccount() {
  setActiveTab("");
  const me = S.players[S.user.uid];
  $app.innerHTML = `
    <h1>Account</h1>
    <div class="card">
      <div class="small">Signed in as</div><div style="font-weight:700">${esc(S.user.email)}</div>
      <div class="spacer"></div>
      <div class="field"><label>Name shown on leaderboards</label><input id="nm" value="${esc(me?.name || "")}" maxlength="24"></div>
      <div class="field" style="margin-top:14px"><label>Your color</label>
        <div class="swatches">${PLAYER_COLORS.map((c) => `<button type="button" class="sw-c ${playerColor(S.user.uid) === c ? "on" : ""}" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join("")}</div></div>
      <div class="spacer"></div><button class="btn" id="saveName">Save</button>
    </div>
    <div class="spacer"></div>
    <button class="btn secondary" id="csv">Export all laps (CSV)</button>
    <div class="spacer"></div>
    <button class="btn secondary" id="out">Sign out</button>
    <div class="spacer"></div>
    <a class="btn secondary" style="display:block;text-align:center" href="#/credits">Photo & data credits</a>
    <p class="small" style="margin-top:20px">Tip: in Safari, tap Share → Add to Home Screen for an app icon.</p>`;
  document.getElementById("saveName").addEventListener("click", async () => {
    const name = document.getElementById("nm").value.trim().slice(0, 24);
    const color = $app.querySelector(".sw-c.on")?.dataset.c || playerColor(S.user.uid);
    if (!name) return;
    try {
      await setDoc(doc(db, "players", S.user.uid), { name, color }, { merge: true });
      S.players[S.user.uid] = { name, color };
      saveCache(); renderUserBtn(); toast("Saved");
    } catch (e) { toast("Couldn't save: " + e.message, true); }
  });
  $app.querySelectorAll(".sw-c").forEach((b) => b.addEventListener("click", () => {
    $app.querySelectorAll(".sw-c").forEach((x) => x.classList.toggle("on", x === b));
  }));
  document.getElementById("csv").addEventListener("click", exportCsv);
  document.getElementById("out").addEventListener("click", () => signOut(auth));
}

function exportCsv() {
  const head = ["date", "driver", "guest", "track", "car", "class", "time", "time_ms", "assist_level", ...ASSISTS.map(([k]) => k), "note"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = liveLaps().sort((a, b) => a.date.localeCompare(b.date)).map((l) => {
    const c = S.carById[l.carId], t = S.trackById[l.trackId];
    return [l.date, driverName(l), l.guest ? "yes" : "no", t.name, c.name, c.class, fmtTime(l.timeMs), l.timeMs, assistLevel(l.assists), ...ASSISTS.map(([k]) => (l.assists[k] ? 1 : 0)), l.note].map(q).join(",");
  });
  const blob = new Blob([head.join(",") + "\n" + rows.join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `laptimes-${todayStr()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function pageCredits() {
  setActiveTab("");
  const rows = [];
  for (const c of S.cars) { const i = S.images?.cars?.[c.id]; if (i) rows.push([c.name, i]); }
  for (const t of S.tracks) { const i = S.images?.tracks?.[t.id]; if (i) rows.push([t.name + " (map)", i]); }
  const seen = new Set();
  $app.innerHTML = `<a class="back" href="#/account">← Account</a><h1>Credits</h1>
    <p class="sub">Car photos and track maps come from Wikimedia Commons under the licenses shown. Real-world lap times come from Wikipedia's lap record tables and its list of Nordschleife lap times; each one links to its source. Car silhouettes are generic drawings.</p>
    <div class="list">${rows.filter(([, i]) => !seen.has(i.page) && seen.add(i.page)).map(([n, i]) => `<div class="row"><div class="pos" style="width:6px"></div><div class="main"><div class="title">${esc(n)}</div><div class="meta"><a href="${esc(i.page)}" target="_blank" rel="noopener">${esc(i.author || "Unknown")}</a> · ${esc(i.license)}</div></div><div></div></div>`).join("")}</div>`;
}

function notFound() { $app.innerHTML = `<div class="empty">Not found. <a class="link" href="#/">Go home</a></div>`; }

function pageSignIn(msg) {
  document.querySelector(".tabbar").style.display = "none";
  $app.innerHTML = `<div class="signin"><div class="flag"></div><h1>AC Lap Times</h1>
    <p>Assetto Corsa lap battles. Sign in with Google to continue.</p>
    <button class="btn" id="go">Sign in with Google</button>
    ${msg ? `<p style="color:var(--red);margin-top:16px">${esc(msg)}</p>` : ""}</div>`;
  document.getElementById("go").addEventListener("click", async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch (e) { if (e.code !== "auth/popup-closed-by-user") pageSignIn("Sign-in failed: " + (e.message || e.code)); }
  });
}

// ---------- router ----------
function render() {
  if (!S.user) return;
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  const params = new URLSearchParams(qs || "");
  const parts = path.split("/").filter(Boolean);
  window.scrollTo(0, 0);
  switch (parts[0]) {
    case undefined: return pageHome();
    case "tracks": return pageTracks();
    case "track": return pageTrack(parts[1]);
    case "cars": return pageCars();
    case "car": return pageCar(parts[1]);
    case "laps": return pageLaps();
    case "lap": return pageLap(parts[1]);
    case "add": return pageAdd(params);
    case "account": return pageAccount();
    case "credits": return pageCredits();
    default: return notFound();
  }
}

function renderUserBtn() {
  const b = document.getElementById("userBtn");
  const name = S.players[S.user?.uid]?.name || S.user?.displayName || "";
  b.textContent = name ? name[0].toUpperCase() : "?";
  if (S.user) { b.style.color = "#0d0f12"; b.style.background = playerColor(S.user.uid); b.style.borderColor = "transparent"; }
  b.onclick = () => (location.hash = "#/account");
}

// ---------- auto-update ----------
// GitHub Pages lets phones cache index.html for ~10 minutes. version.json is fetched fresh;
// if it names a newer build than this one, reload once to pick it up.
const APP_VERSION = 14;
async function checkForUpdate() {
  try {
    const v = (await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json()).v;
    if (v > APP_VERSION && sessionStorage.getItem("reloadedFor") !== String(v)) {
      sessionStorage.setItem("reloadedFor", String(v));
      location.replace(location.pathname + "?v=" + v + location.hash);
    }
  } catch { /* offline: ignore */ }
}
checkForUpdate();
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForUpdate(); });

// ---------- boot ----------
window.addEventListener("hashchange", render);
document.getElementById("refreshBtn").addEventListener("click", () => sync(true));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.user) sync(); });

await loadStatic();

onAuthStateChanged(auth, async (user) => {
  S.user = user;
  S.laps = new Map(); S.players = {}; S.lastSync = 0;
  if (!user) return pageSignIn();
  document.querySelector(".tabbar").style.display = "";
  loadCache();
  renderUserBtn();
  render();
  // make sure this player has a name on file
  try {
    const ref = doc(db, "players", user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const name = (user.displayName || user.email || "Driver").split(" ")[0].slice(0, 24);
      await setDoc(ref, { name });
      S.players[user.uid] = { name };
    }
  } catch (e) {
    if (e.code === "permission-denied") {
      await signOut(auth);
      return pageSignIn(`${user.email} isn't allowed to use this site.`);
    }
  }
  renderUserBtn();
  sync();
});
