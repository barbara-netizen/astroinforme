// ASTROINFORME — interfaz web. Todo el cálculo ocurre en este dispositivo.
import * as E from "./engine.js";
import { CONFIG } from "./config.js";
import * as V from "./visuals.js";
import { parseCoord } from "./coords.js";
import { auditReport } from "./audit.js";
import * as L from "./i18n.js";

const { t, term } = L;
const $ = (s) => document.querySelector(s);
const VS = "︎";
const GLYPH = { SUN: "☉", MOON: "☽", MERCURY: "☿", VENUS: "♀", MARS: "♂", JUPITER: "♃", SATURN: "♄", URANUS: "♅", NEPTUNE: "♆", PLUTO: "♇", CHIRON: "⚷", NORTH_NODE: "☊", ASC: "AC", MC: "MC" };
const SIGN_GLYPH = ["♈", "♉", "♊", "♋", "♌", "♍", "♎", "♏", "♐", "♑", "♒", "♓"];
const ASP_GLYPH = { CONJUNCTION: "☌", OPPOSITION: "☍", SQUARE: "□", TRINE: "△", SEXTILE: "⚹", QUINCUNX: "⚻" };
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
const nm = (id) => term(id);
const g = (s) => s + VS;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const posStr = (b) => `${b.deg} ${term(b.sign)}`;
const LOCALE = { es: "es-AR", de: "de-DE", en: "en-GB" };
// grados con los segundos en un <span> que se oculta en pantallas angostas
const degHTML = (deg) => { const m = /^(.*')(\d\d")$/.exec(deg); return m ? `${m[1]}<span class="sec">${m[2]}</span>` : deg; };

let regionName = null;
function setRegionNames() { try { regionName = new Intl.DisplayNames([L.getLang()], { type: "region" }); } catch (e) { regionName = null; } }
const country = (cc) => { try { return regionName ? regionName.of(cc) : cc; } catch (e) { return cc; } };

// ---------- estado ----------
const state = { place: null, chart: null, payload: null, engineReady: null, engineInfo: null, engineErr: null, last: null, lastReport: null, lastAudit: null, reportLangTouched: false };

// ---------- pantallas: datos → carta → informe (con historial, para que «atrás» del celular vuelva un paso) ----------
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
function setScreen(s, { push = true, top = true } = {}) {
  if (s === "report" && !state.lastReport) s = state.chart ? "chart" : "form";
  if (s === "chart" && !state.chart) s = "form";
  const prev = document.body.dataset.screen;
  document.body.dataset.screen = s;
  if (push && prev && prev !== s) { try { history.pushState({ screen: s }, ""); } catch (e) { } }
  if (top) window.scrollTo({ top: 0, behavior: "auto" });
}
window.addEventListener("popstate", (e) => setScreen((e.state && e.state.screen) || "form", { push: false }));

function setStatus(el, kind, html) { el.className = "note " + kind; el.innerHTML = html; el.hidden = !html; }

// ---------- motor ----------
function showEngineState() {
  const el = $("#engine-state");
  if (state.engineInfo) { el.textContent = t("engine.ok", { engine: state.engineInfo.engine }); el.dataset.ok = "1"; }
  else if (state.engineErr) { el.textContent = t("engine.fail", { code: state.engineErr }); el.dataset.ok = "0"; }
  else { el.textContent = t("engine.loading"); delete el.dataset.ok; }
}
async function ensureEngine() {
  if (!state.engineReady) {
    state.engineReady = E.initEngine({
      wasmPath: new URL("./swisseph.wasm", import.meta.url).href,
      loadBytes: async (f) => {
        // los archivos de efemérides se publican en base64 (.b64.txt) porque el hosting de artifacts no sirve binarios arbitrarios
        const r = await fetch(new URL("./" + f + ".b64.txt", import.meta.url)); if (!r.ok) throw new Error(f);
        const bin = atob((await r.text()).trim()); const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      },
    });
    state.engineReady.then((info) => { state.engineInfo = info; state.engineErr = null; showEngineState(); })
      .catch((e) => { state.engineErr = e.code || e.message; state.engineReady = null; showEngineState(); });
  }
  return state.engineReady;
}

// ---------- ciudades ----------
let cities = null, citiesLoading = null;
const SPECIAL = { "ø": "o", "Ø": "o", "æ": "ae", "Æ": "ae", "ß": "ss", "ł": "l", "Ł": "l", "đ": "d", "Đ": "d", "ı": "i", "œ": "oe", "þ": "th", "ð": "d" };
const fold = (s) => s.replace(/[øØæÆßłŁđĐıœþð]/g, (c) => SPECIAL[c]).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
// nombres usuales en español y alemán → nombre de la lista GeoNames (ya normalizado)
const ALIASES = {
  "ciudad de mexico": "mexico city", "cdmx": "mexico city", "df": "mexico city", "mexiko stadt": "mexico city", "mexiko city": "mexico city",
  "nueva york": "new york city", "new york": "new york city", "londres": "london", "munchen": "munich", "muenchen": "munich", "munich": "munich",
  "colonia": "koln", "cologne": "koln", "koeln": "koln", "francfort": "frankfurt am main", "frankfurt": "frankfurt am main", "hamburgo": "hamburg",
  "viena": "vienna", "wien": "vienna", "roma": "rome", "rom": "rome", "milan": "milan", "mailand": "milan", "florencia": "florence", "florenz": "florence",
  "napoles": "naples", "neapel": "naples", "venecia": "venice", "venedig": "venice", "lisboa": "lisbon", "lissabon": "lisbon",
  "moscu": "moscow", "moskau": "moscow", "atenas": "athens", "athen": "athens", "ginebra": "geneve", "genf": "geneve", "geneva": "geneve",
  "zurich": "zurich", "zuerich": "zurich", "bruselas": "brussels", "brussel": "brussels", "bruessel": "brussels", "estocolmo": "stockholm",
  "copenhague": "copenhagen", "kopenhagen": "copenhagen", "varsovia": "warsaw", "warschau": "warsaw", "praga": "prague", "prag": "prague",
  "pekin": "beijing", "peking": "beijing", "tokio": "tokyo", "el cairo": "cairo", "kairo": "cairo", "la habana": "havana", "havanna": "havana",
  "nueva orleans": "new orleans", "filadelfia": "philadelphia", "san pablo": "sao paulo", "caba": "buenos aires", "capital federal": "buenos aires",
  "nuremberg": "nurnberg", "nuernberg": "nurnberg", "dusseldorf": "dusseldorf", "duesseldorf": "dusseldorf",
};

async function loadCities() {
  if (cities) return cities;
  if (!citiesLoading) citiesLoading = fetch(new URL("./cities.txt", import.meta.url)).then((r) => { if (!r.ok) throw new Error("cities"); return r.text(); }).then((txt) => {
    const lines = txt.split("\n"), zones = lines[0].split("\t").slice(1);
    cities = lines.slice(1).map((l) => { const [n, cc, adm, pop, lat, lon, z] = l.split("\t"); return { n, f: fold(n), cc, adm, pop: +pop, lat: +lat, lon: +lon, zone: zones[+z] }; });
    return cities;
  });
  return citiesLoading;
}
// el filtro de país acepta el código ISO o el nombre en cualquiera de los tres idiomas
const countryNames = {};
function countryMatches(cc, q) {
  if (cc.toLowerCase() === q) return true;
  if (!countryNames[cc]) {
    countryNames[cc] = L.LANGS.map((l) => { try { return fold(new Intl.DisplayNames([l], { type: "region" }).of(cc)); } catch (e) { return ""; } });
  }
  return countryNames[cc].some((n) => n && n.startsWith(q));
}
function searchCities(q) {
  const parts = q.split(",").map(fold);
  let qn = parts[0]; if (!qn) return [];
  if (ALIASES[qn]) qn = ALIASES[qn];
  const ccFilter = parts[1] ? parts[1] : null;
  const exact = [], prefix = [], inner = [];
  for (const c of cities) {
    if (ccFilter && !countryMatches(c.cc, ccFilter)) continue;
    if (c.f === qn) exact.push(c); else if (c.f.startsWith(qn)) prefix.push(c); else if (qn.length > 3 && c.f.includes(qn)) inner.push(c);
    if (exact.length + prefix.length > 400) break;
  }
  return [...exact, ...prefix, ...inner].slice(0, 12);
}

// Provincias argentinas según los códigos admin1 de GeoNames (07 = Ciudad Autónoma de Buenos Aires)
const AR_ADMIN = { "01": "Provincia de Buenos Aires", "02": "Catamarca", "03": "Chaco", "04": "Chubut", "05": "Córdoba", "06": "Corrientes", "07": "CABA", "08": "Entre Ríos", "09": "Formosa", "10": "Jujuy", "11": "La Pampa", "12": "La Rioja", "13": "Mendoza", "14": "Misiones", "15": "Neuquén", "16": "Río Negro", "17": "Salta", "18": "San Juan", "19": "San Luis", "20": "Santa Cruz", "21": "Santa Fe", "22": "Santiago del Estero", "23": "Tierra del Fuego", "24": "Tucumán" };
function placeName(c) {
  if (c.cc === "AR" && c.adm === "07" && c.f === "buenos aires") return { name: t("place.caba"), where: country(c.cc) };
  const prov = c.cc === "AR" ? AR_ADMIN[c.adm] : null;
  return { name: c.n, where: prov && fold(prov) !== c.f ? `${prov}, ${country(c.cc)}` : country(c.cc) };
}
const placeUI = { list: [], active: -1 };
function renderPlaceResults(list) {
  const box = $("#place-results"), q = $("#place-q");
  placeUI.list = list; placeUI.active = list.length ? 0 : -1;
  if (!list.length) { box.innerHTML = `<li class="empty">${esc(t("place.none"))}</li>`; box.hidden = false; q.setAttribute("aria-expanded", "true"); return; }
  box.innerHTML = list.map((c, i) => { const p = placeName(c); return `<li role="option" id="po-${i}"><button type="button" class="place-opt${i === 0 ? " on" : ""}" tabindex="-1" data-i="${i}"><span class="pn">${esc(p.name)}</span> <span class="pm">· ${esc(p.where)}</span></button></li>`; }).join("");
  box.hidden = false; q.setAttribute("aria-expanded", "true");
  box.querySelectorAll(".place-opt").forEach((b) => {
    b.addEventListener("mousedown", (e) => e.preventDefault()); // no quitar el foco del campo antes del clic
    b.addEventListener("click", () => choosePlace(list[+b.dataset.i]));
  });
}
function hidePlaceResults() { $("#place-results").hidden = true; $("#place-q").setAttribute("aria-expanded", "false"); placeUI.active = -1; }
function movePlace(d) {
  const n = placeUI.list.length; if (!n || $("#place-results").hidden) return;
  placeUI.active = (placeUI.active + d + n) % n;
  $("#place-results").querySelectorAll(".place-opt").forEach((b, i) => b.classList.toggle("on", i === placeUI.active));
  $("#place-q").setAttribute("aria-activedescendant", "po-" + placeUI.active);
}

// zona de una ciudad: la calculada con polígonos exactos; si el navegador no la conoce, la aproximada
function cityZone(c) {
  try { new Intl.DateTimeFormat("en", { timeZone: c.zone }); return c.zone; } catch (e) { return E.zoneFor(c.lat, c.lon); }
}
// coordenadas manuales: zona de la ciudad más cercana si hay una a menos de 40 km
function nearestCity(lat, lon) {
  let best = null, min = Infinity;
  const k = Math.cos(lat * Math.PI / 180);
  for (const c of cities) { const dy = c.lat - lat, dx = (((c.lon - lon + 540) % 360) - 180) * k, d = dx * dx + dy * dy; if (d < min) { min = d; best = c; } }
  return best && Math.sqrt(min) * 111.2 <= 40 ? best : null;
}
function choosePlace(c) {
  const zone = cityZone(c), p = placeName(c);
  state.place = { label: `${p.name}, ${p.where}`, lat: c.lat, lon: c.lon, zone, source: "GeoNames (all-the-cities)" };
  hidePlaceResults();
  $("#place-q").value = state.place.label;
  showPlace();
  setStatus($("#form-error"), "", "");
}
function showPlace() {
  const p = state.place, box = $("#place-chosen");
  if (!p) { box.hidden = true; return; }
  box.hidden = false;
  $("#pc-label").textContent = p.label;
  const W = L.getLang() === "es" ? "O" : "W";
  $("#pc-coords").textContent = `${Math.abs(p.lat).toFixed(4)}° ${p.lat >= 0 ? "N" : "S"} · ${Math.abs(p.lon).toFixed(4)}° ${p.lon >= 0 ? "E" : W} · ${p.zone.replace(/_/g, " ")}`;
  $("#tz").value = p.zone;
}

// ---------- cálculo ----------
function setBirthTime(v) { const [hh, mm] = (v || "").split(":"); $("#bhour").value = hh || ""; $("#bmin").value = mm || ""; }
function setTimeDisabled(off) { $("#bhour").disabled = off; $("#bmin").disabled = off; }
class FormError extends Error { constructor(key, params) { super(key); this.key = key; this.params = params; } }
function readForm() {
  const d = $("#bdate").value, prec = $("#no-time").checked ? "UNKNOWN" : $("#prec").value;
  if (!d) throw new FormError("err.date");
  const [y, mo, dd] = d.split("-").map(Number);
  if (y < 1800 || y > 2399) throw new FormError("err.range");
  let h = 12, mi = 0;
  if (prec !== "UNKNOWN") {
    const hh = $("#bhour").value.trim(), mm = $("#bmin").value.trim();
    if (!hh) throw new FormError("err.time");
    if (!mm) throw new FormError("err.minutes");
    h = Number(hh); mi = Number(mm);
    if (!/^\d{1,2}$/.test(hh) || !/^\d{1,2}$/.test(mm) || h > 23 || mi > 59) throw new FormError("err.timeRange");
  }
  if (!state.place) throw new FormError("err.place");
  const zone = $("#tz").value.trim();
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch (e) { throw new FormError("err.tz", { zone }); }
  let manual = null;
  if ($("#use-manual-offset").checked) {
    const v = $("#manual-offset").value.trim().replace(",", ".");
    const m = v.match(/^([+-])?(\d{1,2})(?::(\d{2}))?$/) || v.match(/^([+-])?(\d{1,2}(?:\.\d+)?)$/);
    if (!m) throw new FormError("err.offset");
    const sign = m[1] === "-" ? -1 : 1; const hrs = parseFloat(m[2]); const mins = m[3] ? +m[3] : 0;
    // hasta ±16 h: alcanza para las horas locales históricas, que llegaron a superar ±15 h
    if (mins > 59 || hrs * 60 + mins > 16 * 60) throw new FormError("err.offset");
    manual = sign * Math.round(hrs * 60 + mins);
  }
  return { first: $("#fname").value.trim(), lang: $("#lang").value, gender: $("#gender").value || "UNSPECIFIED", y, mo, d: dd, h, mi, prec, zone, manual };
}

function fmtOffset(min) { const s = min < 0 ? "−" : "+"; const a = Math.abs(min); return `UTC${s}${Math.floor(a / 60)}${a % 60 ? ":" + String(a % 60).padStart(2, "0") : ""}`; }
function fmtUtc(ms) { return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC"; }
const pad = (n) => String(n).padStart(2, "0");

async function calculate(chosenUtc = null) {
  const err = $("#form-error"); setStatus(err, "", "");
  let f;
  try { f = readForm(); } catch (e) { setStatus(err, "bad", esc(t(e.key, e.params))); return; }
  const waitFig = $("#fig-wait");
  let waiting = false;
  const timer = setTimeout(() => { waiting = true; V.show(waitFig, "analysis_neural"); }, 250); // solo si la espera es real
  try { await ensureEngine(); } catch (e) { clearTimeout(timer); V.clear(waitFig); setStatus(err, "bad", esc(t("err.engine"))); return; }
  clearTimeout(timer); if (waiting) V.clear(waitFig);

  const warnings = []; // {code, params}
  let opt, res;
  if (f.prec === "UNKNOWN") {
    res = E.resolveLocalTime({ y: f.y, mo: f.mo, d: f.d, h: 12, mi: 0 }, f.zone, f.manual);
    if (!res.options.length) res = E.resolveLocalTime({ y: f.y, mo: f.mo, d: f.d, h: 13, mi: 0 }, f.zone, f.manual);
    opt = res.options[0];
  } else {
    res = E.resolveLocalTime({ y: f.y, mo: f.mo, d: f.d, h: f.h, mi: f.mi }, f.zone, f.manual);
    if (res.status === "NONEXISTENT") { setStatus(err, "bad", esc(t("time.nonexistent", { time: `${pad(f.h)}:${pad(f.mi)}`, zone: f.zone }))); return; }
    if (res.status === "AMBIGUOUS" && chosenUtc === null) {
      const box = $("#ambig");
      box.innerHTML = `<p>${t("time.ambig", { zone: esc(f.zone) })}</p>` +
        res.options.map((o, i) => `<button type="button" class="btn ghost" data-u="${o.utcMs}">${t(i === 0 ? "time.first" : "time.second")} · ${fmtOffset(o.offsetMin)} · ${fmtUtc(o.utcMs)}</button>`).join("");
      box.hidden = false;
      box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { box.hidden = true; calculate(+b.dataset.u); }));
      return;
    }
    opt = chosenUtc !== null ? res.options.find((o) => o.utcMs === chosenUtc) : res.options[0];
    if (res.status === "AMBIGUOUS") warnings.push({ code: "AMBIGUOUS_LOCAL_TIME", params: { offset: fmtOffset(opt.offsetMin) } });
  }
  if (f.manual === null && f.y < 1970) warnings.push({ code: "PRE_1970_TZ", params: { zone: f.zone, offset: fmtOffset(opt.offsetMin) } });
  if (f.manual !== null) warnings.push({ code: "MANUAL_OFFSET", params: { offset: fmtOffset(f.manual) } });
  if (state.place.source === "MANUAL") warnings.push({ code: "MANUAL_COORDS", params: {} });

  const dayEdge = (last) => E.dayEdgeUtc(f, f.zone, f.manual, last) ?? opt.utcMs;
  let chart;
  try {
    chart = E.buildChart({ utcMs: opt.utcMs, lat: state.place.lat, lon: state.place.lon, precision: f.prec, zoneNoonUtcMs: opt.utcMs, dayStartUtcMs: dayEdge(false), dayEndUtcMs: dayEdge(true) });
  } catch (e) { setStatus(err, "bad", esc(t("err.calc", { code: e.code || e.message }))); return; }
  if (chart.houses && chart.houses.warning) warnings.push({ code: chart.houses.warning, params: {} });
  if (f.prec === "UNKNOWN") warnings.push({ code: "UNKNOWN_TIME", params: {} });
  if (chart.sensitivity.unreliable.length) warnings.push({ code: "TIME_SENSITIVE", params: { n: chart.sensitivity.unreliable.length } });

  state.chart = chart;
  state.payload = buildPayload(f, opt, res.source, chart, warnings);
  state.last = { f, opt, warnings };
  state.lastReport = null; state.lastAudit = null;
  render(true);
  setScreen("chart");
}

// ---------- contrato de datos ----------
function buildPayload(f, opt, source, chart, warnings) {
  const precLabel = { EXACT: "±4 min", PM15: "±15 min", PM30: "±30 min", PM60: "±60 min", UNKNOWN: "unknown" }[f.prec];
  return {
    schema: "astroinforme.chart/v1",
    generated_at: new Date().toISOString(),
    engine: { name: "ASTROINFORME web", version: E.ENGINE_VERSION, ephemeris: chart.ephemeris, aspect_policy: chart.aspect_policy },
    person: { first_name: f.first || null },
    request: { kind: "NATAL_FULL_REPORT", report_language: f.lang, address: f.lang === "de" ? "du" : f.lang === "es" ? "voseo" : "you", address_gender: f.gender, include_myth: true },
    birth: {
      local_date: `${f.y}-${pad(f.mo)}-${pad(f.d)}`,
      local_time: f.prec === "UNKNOWN" ? null : `${pad(f.h)}:${pad(f.mi)}`,
      time_precision: f.prec, time_precision_label: precLabel,
      place: { label: state.place.label, lat: state.place.lat, lon: state.place.lon, source: state.place.source },
      time_zone: f.zone, utc_offset_minutes: opt.offsetMin, offset_source: source, utc: new Date(opt.utcMs).toISOString(),
    },
    chart: {
      jd_ut: chart.jd_ut,
      bodies: chart.bodies.map((b) => ({ id: b.id, longitude: +b.lon.toFixed(6), sign: b.sign, position: b.deg, house: b.house ?? null, speed: +b.speed.toFixed(6), retrograde: b.retrograde, stationary: b.stationary, near_next_cusp: b.near_next_cusp ?? null, reliable: b.reliable })),
      south_node: chart.south_node,
      houses: chart.houses ? { system: chart.houses.system_effective, requested: chart.houses.system_requested, asc: +chart.houses.asc.toFixed(6), mc: +chart.houses.mc.toFixed(6), cusps: chart.houses.cusps.map((c, i) => ({ house: i + 1, longitude: +c.toFixed(6), sign: E.SIGNS[Math.floor(c / 30)], position: E.fmtDeg(c) })) } : null,
      aspects: chart.aspects,
      derived: chart.derived,
      sensitivity: chart.sensitivity,
    },
    // los avisos van con su código; el texto, en el idioma del informe
    warnings: warnings.map((w) => ({ code: w.code, params: w.params, text: textIn(f.lang, "w." + w.code, w.params) })),
  };
}
function textIn(lang, key, params) { const cur = L.getLang(); L.setLang(lang); const s = t(key, params); L.setLang(cur); return s; }

// ---------- render ----------
function render(scroll = false) {
  if (!state.chart || !state.last) return;
  const { f, opt, warnings } = state.last;
  const chart = state.chart;
  const by = Object.fromEntries(chart.bodies.map((b) => [b.id, b]));
  const mark = (ok) => ok === false ? ` <span class="uns" title="${esc(t("r.mark"))}">◇</span>` : "";
  const H = t("r.house");
  const ascTxt = chart.houses ? `${E.fmtDeg(chart.houses.asc)} ${term(E.SIGNS[Math.floor(chart.houses.asc / 30)])}` : t("r.noTime");
  $("#r-title").textContent = f.first || t("r.title");
  $("#r-title").previousElementSibling.hidden = !f.first;
  $("#r-meta").textContent = humanBirth(f);
  $("#review-data").textContent = humanBirth(f);
  // sin hora el informe se puede pedir solo después de aceptar que será más general
  $("#interp-no-time").hidden = f.prec !== "UNKNOWN"; $("#no-time-ok").checked = false; $("#terms-ok").checked = false; $("#terms-box").classList.remove("need"); $("#bank-ok").checked = false;
  const ascSign = chart.houses ? term(E.SIGNS[Math.floor(chart.houses.asc / 30)]) : t("r.noTime");
  $("#r-big3").innerHTML = [
    [term("SUN"), term(by.SUN.sign), chart.houses ? `${H} ${by.SUN.house}` : by.SUN.deg.replace(/\d\d"$/, ""), by.SUN.reliable],
    [term("MOON"), term(by.MOON.sign), chart.houses ? `${H} ${by.MOON.house}` : by.MOON.deg.replace(/\d\d"$/, ""), by.MOON.reliable],
    [term("ASC"), ascSign, chart.houses ? E.fmtDeg(chart.houses.asc).replace(/\d\d"$/, "") : "", !chart.sensitivity.unreliable.some((u) => u.item === "ASC")],
  ].map(([k, v, sub, ok]) => `<div class="b3"><span class="lab">${esc(k)}${mark(ok)}</span><span class="val">${esc(v)}</span><span class="sub">${esc(sub)}</span></div>`).join("");

  $("#r-warn").innerHTML = warnings.map((w) => `<li>${esc(t("w." + w.code, w.params))}</li>`).join("");
  $("#r-warn-box").hidden = !warnings.length;

  $("#wheel").innerHTML = wheelSVG(chart);
  $("#rep-wheel-in").innerHTML = wheelSVG(chart);

  // posiciones: el movimiento va junto al grado (R, est.) para que la tabla entre en el celular
  const motion = (b) => `${b.retrograde ? `<span class="rx" title="${esc(t("r.rx"))}">R</span>` : ""}${b.stationary ? `<span class="rx" title="${esc(t("r.stTitle"))}">${t("r.st")}</span>` : ""}`;
  const shortDeg = (d) => d.replace(/\d\d"$/, "");
  const prow = (glyph, id, sign, house, deg, extra, ok) => `<div class="prow"><span class="gl" aria-hidden="true">${g(glyph)}</span><span>${t("r.in", { body: `<strong>${esc(nm(id))}</strong>`, sign: esc(term(sign)) })}${house ? `<span class="ph">, ${H} ${house}</span>` : ""}${mark(ok)}</span><span class="pd">${shortDeg(deg)}${extra}</span></div>`;
  $("#t-pos").innerHTML = chart.bodies.map((b) => prow(GLYPH[b.id], b.id, b.sign, chart.houses ? b.house : null, b.deg, motion(b), b.reliable)).join("") +
    prow("☋", "SOUTH_NODE", chart.south_node.sign, chart.houses ? chart.south_node.house : null, chart.south_node.deg, "", true) +
    (chart.houses ? prow("", "MC", E.SIGNS[Math.floor(chart.houses.mc / 30)], null, E.fmtDeg(chart.houses.mc), "", !chart.sensitivity.unreliable.some((u) => u.item === "MC")) : "");
  $("#pos-note").textContent = t(chart.houses ? "r.posNote" : "r.posNoteNoTime", { sys: chart.houses ? t(chart.houses.system_effective === "PLACIDUS" ? "houses.placidus" : "houses.porphyry") : "" });

  $("#houses-block").hidden = !chart.houses;
  if (chart.houses) {
    $("#t-houses").innerHTML = `<thead><tr><th>${t("th.house")}</th><th>${t("th.cusp")}</th><th>${t("th.ruler")}</th></tr></thead><tbody>` + chart.houses.cusps.map((c, i) => {
      const r = chart.derived.house_rulers[i];
      return `<tr><td>${ROMAN[i + 1]}${i === 0 ? " · AC" : i === 9 ? " · MC" : ""}</td><td class="num">${degHTML(E.fmtDeg(c))} ${esc(term(E.SIGNS[Math.floor(c / 30)]))}</td><td>${esc(nm(r.ruler))}${r.traditional_coregent ? ` <span class="muted">(${t("trad")} ${esc(nm(r.traditional_coregent))})</span>` : ""}</td></tr>`;
    }).join("") + "</tbody>";
    $("#houses-sys").textContent = t(chart.houses.system_effective === "PLACIDUS" ? "houses.placidus" : "houses.porphyry");
  }

  $("#t-asp").innerHTML = `<thead><tr><th>${t("th.aspect")}</th><th>${t("th.orb")}</th><th></th></tr></thead><tbody>` + chart.aspects.map((a) =>
    `<tr class="${a.orb_class.toLowerCase()}"><td>${esc(nm(a.a))} <span class="gl">${g(ASP_GLYPH[a.aspect])}</span> ${esc(nm(a.b))} <span class="muted small">${esc(term(a.aspect))}</span>${mark(a.reliable)}</td><td class="num">${a.orb.toFixed(2)}°</td><td class="small muted">${a.applying === null ? "" : t(a.applying ? "asp.app" : "asp.sep")}</td></tr>`).join("") + "</tbody>";

  const d = chart.derived;
  const list = (arr) => arr.length ? arr.map(nm).join(", ") : "—";
  const rows = [];
  rows.push([t("s.elements"), Object.entries(d.elements).map(([k, v]) => `${term(k)} ${v.length}`).join(" · "), Object.entries(d.elements).map(([k, v]) => `${term(k)}: ${list(v)}`).join("<br>")]);
  rows.push([t("s.modalities"), Object.entries(d.modalities).map(([k, v]) => `${term(k)} ${v.length}`).join(" · "), Object.entries(d.modalities).map(([k, v]) => `${term(k)}: ${list(v)}`).join("<br>")]);
  if (d.hemispheres) rows.push([t("s.hemispheres"), t("s.hemi", { u: d.hemispheres.UPPER_7_12.length, l: d.hemispheres.LOWER_1_6.length, e: d.hemispheres.EASTERN_10_3.length, w: d.hemispheres.WESTERN_4_9.length }), t("s.hemi.note")]);
  if (d.angular) rows.push([t("s.angular"), d.angular.length ? d.angular.map((x) => `${nm(x.body)} (${x.angle}, ${x.distance.toFixed(1)}°)`).join(", ") : "—", t("s.angular.note")]);
  if (d.angle_rulers) rows.push([t("s.angleRulers"), Object.entries(d.angle_rulers).map(([k, v]) => t("s.angleRuler", { angle: k, ruler: nm(v.ruler), sign: term(v.ruler_sign), house: ROMAN[v.ruler_house] })).join("<br>"), ""]);
  rows.push([t("s.configs"), d.configurations.length ? d.configurations.map((c) => c.type === "T_SQUARE" ? `${term(c.type)}: ${nm(c.opposition[0])}–${nm(c.opposition[1])}, ${t("s.apex")} ${nm(c.apex)}` : c.type === "YOD" ? `${term(c.type)}: ${t("s.base")} ${nm(c.base[0])}–${nm(c.base[1])}, ${t("s.apex")} ${nm(c.apex)}` : `${term(c.type)}: ${c.bodies.map(nm).join(", ")}`).join("<br>") : "—", ""]);
  rows.push([t("s.stelliums"), d.stelliums.length ? d.stelliums.map((s) => `${s.by === "SIGN" ? term(s.where) : H + " " + ROMAN[s.where]}: ${list(s.bodies)}`).join("<br>") : "—", t("s.stelliums.note")]);
  rows.push([t("s.unaspected"), list(d.unaspected), ""]);
  rows.push([t("s.mutual"), d.mutual_receptions.length ? d.mutual_receptions.map((r) => `${nm(r.a)}–${nm(r.b)}`).join(", ") : "—", t("s.mutual.note")]);
  rows.push([t("s.finalDisp"), d.final_dispositor ? nm(d.final_dispositor) : t("s.noFinalDisp"), ""]);
  rows.push([t("s.phase"), `${term(d.sun_moon_phase.phase)} (${d.sun_moon_phase.angle.toFixed(1)}°)`, ""]);
  $("#t-struct").innerHTML = rows.map(([k, v, n]) => `<div class="srow"><dt>${esc(k)}</dt><dd>${v}${n ? `<span class="muted small d-note">${n}</span>` : ""}</dd></div>`).join("");

  const s = chart.sensitivity;
  const win = s.window_min === "FULL_DAY" ? t("sens.fullDay") : t("sens.minutes", { n: s.window_min });
  const noteKey = (n) => /entrar/.test(n) ? "sens.in" : /salir/.test(n) ? "sens.out" : null;
  $("#sens").innerHTML = s.unreliable.length
    ? `<p>${esc(t("sens.changes", { w: win }))}</p><ul>` + s.unreliable.map((u) => `<li>${u.field === "aspect"
      ? u.item.split("|").map((x, i) => i === 2 ? term(x) : nm(x)).join(" · ") + " — " + esc(noteKey(u.note) ? t(noteKey(u.note)) : u.note)
      : nm(u.item) + ": " + (u.field === "sign" ? t("sens.sign") + " " + u.alternatives.map((x) => term(x)).join(" / ") : H + " " + u.alternatives.map((x) => ROMAN[x]).join(" / "))}</li>`).join("") + "</ul>"
    : `<p>${esc(t("sens.none", { w: win }))}</p>`;

  $("#prov").textContent = provText(f, opt, chart);

  if (scroll) renderInterpretation();
}
/** Línea de procedencia del cálculo, en el idioma activo (la usa también la descarga, en el idioma del informe). */
function provText(f, opt, chart) {
  if (f.restored) return "";
  return `${fmtOffset(opt.offsetMin)} · ${fmtUtc(opt.utcMs)} · ${state.place.lat.toFixed(4)}, ${state.place.lon.toFixed(4)}. ` + t("prov", {
    engine: chart.ephemeris.engine, flags: "SEFLG_SWIEPH|SEFLG_SPEED",
    sys: chart.houses ? chart.houses.system_effective : t("prov.noHouses"), pol: chart.aspect_policy, zone: f.zone,
    src: t(state.payload.birth.offset_source === "MANUAL" ? "prov.manual" : "prov.iana"), place: state.place.source, ver: E.ENGINE_VERSION,
  });
}
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
function humanBirth(f) {
  if (f.restored) return ""; // en el pedido no están la fecha, la hora ni el lugar
  let date;
  try { date = new Intl.DateTimeFormat(LOCALE[L.getLang()], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(Date.UTC(f.y, f.mo - 1, f.d)); }
  catch (e) { date = `${f.d} de ${MONTHS[f.mo - 1]} de ${f.y}`; }
  const time = f.prec === "UNKNOWN" ? t("r.unknownTime") : `${pad(f.h)}:${pad(f.mi)}${f.prec === "EXACT" ? "" : " (" + state.payload.birth.time_precision_label + ")"}`;
  return `${date}, ${time} · ${state.place.label}`;
}

// ---------- rueda ----------
function wheelSVG(chart) {
  const S = 360, C = S / 2, R1 = 172, R2 = 146, R3 = 110, R4 = 72;
  const asc = chart.houses ? chart.houses.asc : 0;
  const pt = (lon, r) => { const a = (180 + lon - asc) * Math.PI / 180; return [C + r * Math.cos(a), C - r * Math.sin(a)]; };
  let o = `<svg viewBox="-14 -14 ${S + 28} ${S + 28}" role="img" aria-label="${esc(t("wheel.aria"))}" class="wheel-svg">`;
  o += `<circle cx="${C}" cy="${C}" r="${R1}" class="w-ring"/><circle cx="${C}" cy="${C}" r="${R2}" class="w-ring"/><circle cx="${C}" cy="${C}" r="${R4}" class="w-ring"/>`;
  for (let i = 0; i < 12; i++) {
    const [x1, y1] = pt(i * 30, R2), [x2, y2] = pt(i * 30, R1); o += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="w-tick"/>`;
    const [tx, ty] = pt(i * 30 + 15, (R1 + R2) / 2); o += `<text x="${tx}" y="${ty}" class="w-sign" text-anchor="middle" dominant-baseline="central">${g(SIGN_GLYPH[i])}</text>`;
    for (let k = 5; k < 30; k += 5) { const [a, b] = pt(i * 30 + k, R2), [c, d] = pt(i * 30 + k, R2 + (k === 15 ? 6 : 3)); o += `<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" class="w-tick"/>`; }
  }
  if (chart.houses) {
    chart.houses.cusps.forEach((c, i) => {
      const ang = i === 0 || i === 3 || i === 6 || i === 9;
      const [x1, y1] = pt(c, R4), [x2, y2] = pt(c, ang ? R1 + 6 : R2); o += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${ang ? "w-axis" : "w-cusp"}"/>`;
      const next = chart.houses.cusps[(i + 1) % 12]; const mid = c + (((next - c) % 360 + 360) % 360) / 2;
      const [hx, hy] = pt(mid, R4 - 11); o += `<text x="${hx}" y="${hy}" class="w-house" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`;
    });
    const [ax, ay] = pt(chart.houses.asc, R1 + 2); o += `<text x="${ax - 14}" y="${ay - 6}" class="w-angle">AC</text>`;
    const [mx, my] = pt(chart.houses.mc, R1 + 2); o += `<text x="${mx + 5}" y="${my + 2}" class="w-angle">MC</text>`;
  }
  // aspectos (entre cuerpos, sin conjunciones ni nodo)
  const by = Object.fromEntries(chart.bodies.map((b) => [b.id, b]));
  for (const a of chart.aspects) {
    if (a.aspect === "CONJUNCTION" || !by[a.a] || !by[a.b] || a.a === "NORTH_NODE" || a.b === "NORTH_NODE") continue;
    const [x1, y1] = pt(by[a.a].lon, R4), [x2, y2] = pt(by[a.b].lon, R4);
    const cls = a.aspect === "SQUARE" || a.aspect === "OPPOSITION" ? "w-hard" : a.aspect === "QUINCUNX" ? "w-qx" : "w-soft";
    o += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}" opacity="${a.orb_class === "TIGHT" ? 0.95 : a.orb_class === "MEDIUM" ? 0.6 : 0.32}"/>`;
  }
  // cuerpos con separación mínima de etiquetas
  const items = chart.bodies.map((b) => ({ id: b.id, lon: b.lon, disp: b.lon })).sort((x, y) => x.lon - y.lon);
  const MIN = 9;
  for (let pass = 0; pass < 200; pass++) {
    let moved = false;
    for (let i = 0; i < items.length && items.length > 1; i++) {
      const a = items[i], b = items[(i + 1) % items.length];
      const dlt = ((b.disp - a.disp + 540) % 360) - 180; // separación con signo
      if (dlt < MIN) { const push = (MIN - dlt) / 2 + 0.01; a.disp -= push; b.disp += push; moved = true; }
    }
    if (!moved) break;
  }
  for (const it of items) {
    const [px, py] = pt(it.lon, R2 - 2), [qx, qy] = pt(it.lon, R2 - 8); o += `<line x1="${px}" y1="${py}" x2="${qx}" y2="${qy}" class="w-tick"/>`;
    const [lx, ly] = pt(it.disp, R3 + 14);
    o += `<text x="${lx}" y="${ly}" class="w-body${by[it.id].retrograde ? " r" : ""}" text-anchor="middle" dominant-baseline="central"><title>${esc(nm(it.id))} ${by[it.id].deg} ${esc(term(by[it.id].sign))}</title>${g(GLYPH[it.id])}</text>`;
  }
  return o + "</svg>";
}

// ---------- interpretación (desacoplada) ----------
const serviceUrl = () => (CONFIG.interpreterUrl || "").trim();
const publicAccess = () => CONFIG.requireCode === false;
// estado del servicio (GET /health): si hoy quedan informes disponibles
async function checkService() {
  if (!serviceUrl() || CONFIG.demo) return;
  try { const r = await fetch(new URL("health", serviceUrl()), { cache: "no-store" }); state.health = await r.json(); }
  catch (e) { state.health = null; }
  renderInterpretationChrome();
}
// verificación anti-robots (Cloudflare Turnstile), solo si hay clave de sitio configurada
const ts = { loading: null, widget: null, token: null };
function loadTurnstile() {
  if (!CONFIG.turnstileSiteKey || !serviceUrl() || CONFIG.demo) return;
  if (!ts.loading) ts.loading = new Promise((ok, fail) => {
    const sc = document.createElement("script");
    sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; sc.async = true;
    sc.onload = ok; sc.onerror = fail; document.head.append(sc);
  });
  ts.loading.then(() => {
    if (ts.widget !== null || !window.turnstile) return;
    const box = $("#ts-box"); box.hidden = false;
    ts.widget = window.turnstile.render(box, { sitekey: CONFIG.turnstileSiteKey, language: L.getLang(), callback: (tok) => { ts.token = tok; }, "expired-callback": () => { ts.token = null; }, "error-callback": () => { ts.token = null; } });
  }).catch(() => { });
}
function resetTurnstile() { ts.token = null; try { if (ts.widget !== null && window.turnstile) window.turnstile.reset(ts.widget); } catch (e) { } }
function renderInterpretationChrome() {
  const connected = !!serviceUrl() || !!CONFIG.demo;
  $("#interp-connected").hidden = !connected;
  $("#interp-missing").hidden = connected;
  // copia sin servicio (por ejemplo, la publicada dentro de Claude): el informe se pide en la app pública
  if (!connected) $("#interp-missing").innerHTML = CONFIG.reportUrl ? t("i.elsewhere", { url: esc(CONFIG.reportUrl) }) : t("i.missing");
  $("#demo-note").hidden = !CONFIG.demo;
  $("#demo-which-row").hidden = !CONFIG.demo;
  $("#code-row").hidden = !serviceUrl() || !!CONFIG.demo;
  $("#notify-row").hidden = $("#code-row").hidden;
  $("#code-label").dataset.i18n = publicAccess() ? "f.code.opt" : "f.code"; $("#code-label").textContent = t($("#code-label").dataset.i18n);
  $("#code-hint").dataset.i18n = publicAccess() ? "f.code.hintOpt" : "f.code.hint"; $("#code-hint").textContent = t($("#code-hint").dataset.i18n);
  const unavailable = !!(state.health && state.health.available === false);
  const paused = appMode() === "disabled" && !CONFIG.demo;
  $("#interp-paused").hidden = !paused;
  $("#interp-unavail").hidden = !unavailable || paused;
  if (paused) { $("#code-row").hidden = true; $("#notify-row").hidden = true; }
  renderGiftMode(paused);
  $("#btn-interp").hidden = paused;
  renderBuyBox(paused);
  $("#btn-interp").disabled = paused || (unavailable && !($("#access-code").value || "").trim());
  if (CONFIG.demo) {
    const reports = state.demoReports || CONFIG.demoReports || [];
    const sig = reports.map((r) => r.file).join("|");
    if ($("#demo-which").dataset.sig !== sig) { $("#demo-which").innerHTML = reports.map((r) => `<option value="${esc(r.file)}">${esc(r.label)}</option>`).join(""); $("#demo-which").dataset.sig = sig; }
  }
  $("#btn-interp").textContent = t(CONFIG.demo ? "btn.interpDemo" : "btn.interp");
  $("#btn-back-report").hidden = !state.lastReport;
}
function renderInterpretation() {
  renderInterpretationChrome();
  loadTurnstile();
  $("#payload-view").value = JSON.stringify(state.payload, null, 2);
  $("#interp-status").hidden = true;
}

async function copyText(text, btn) {
  const orig = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = t("copied"); }
  catch (e) { const ta = $("#payload-view"); ta.value = text; ta.closest("details").open = true; ta.focus(); ta.select(); btn.textContent = t("copyManual"); }
  setTimeout(() => (btn.textContent = orig), 2500);
}

const refLabel = (r) => r.type === "aspect" ? `${nm(r.a)} ${term(r.aspect)} ${nm(r.b)}`
  : r.type === "angle" ? `${nm(r.angle)} ${t("a.in")} ${term(r.sign)} ${r.deg}`
  : r.type === "configuration" ? `${term(r.configuration)}: ${[r.apex, ...(r.opposition || r.base || r.bodies || [])].filter(Boolean).map(nm).join(", ")}`
  : r.type === "rulership" ? `${t("a.ruler")} ${typeof r.of === "number" ? t("r.house") + " " + ROMAN[r.of] : nm(r.of)}: ${nm(r.ruler)}`
  : r.type === "stellium" ? `Stellium ${t("a.in")} ${r.by === "HOUSE" ? t("r.house") + " " + ROMAN[r.where] : term(r.where)}`
  : r.type === "distribution" ? `${term(r.key)}${r.count != null ? ": " + r.count : ""}${r.bodies ? " (" + r.bodies.map(nm).join(", ") + ")" : ""}`
  : `${nm(r.body)} ${t("a.in")} ${term(r.sign)} ${r.deg}${r.house != null ? ", " + t("r.house") + " " + ROMAN[r.house] : ""}`;
function problemText(p, ref) {
  const H = t("r.house");
  if (p.kind === "missing") return t("a.missing");
  if (p.field === "sign") return t("a.says", { r: term(p.report), c: term(p.chart) });
  if (p.field === "deg") return t("a.says", { r: p.report, c: p.chart });
  if (p.field === "format") return t("a.badFormat", { r: p.report });
  if (p.field === "configuration") return t("a.noConfig");
  if (p.field === "stellium") return t("a.noStellium");
  if (p.field === "ruler") return t("a.says", { r: nm(p.report), c: p.chart ? nm(p.chart) : "—" });
  if (p.field === "count" || p.field === "group") return t("a.says", { r: p.report, c: p.chart });
  if (p.field === "house") return p.chart == null ? t("a.noHouses") : t("a.says", { r: `${H} ${ROMAN[p.report]}`, c: `${H} ${ROMAN[p.chart]}` });
  if (p.field === "angle") return t("a.noAngles");
  if (p.field === "aspect") return t("a.noAspect", { pol: state.payload.engine.aspect_policy });
  if (p.field === "reliability") return t("a.unreliable");
  return p.note || "";
}

function renderAudit(a) {
  const box = $("#audit-out");
  box.hidden = false;
  box.className = "note " + (a.ok ? "ok" : "warn");
  // el alcance se muestra siempre: la auditoría cubre las referencias declaradas, no todo el texto
  const unchecked = (a.unchecked || []).length, undeclared = a.undeclared_degrees || [];
  box.innerHTML = `<strong>${esc(t("a.head", { v: a.verified, t: a.total }))}${a.ok ? "." : esc(t("a.headBad", { n: a.issues.length }))}</strong>` +
    (a.ok ? "" : `<ul>${a.issues.map((i) => `<li>${esc(refLabel(i.ref))}: ${(i.problems || [i]).map((p) => esc(problemText(p, i.ref))).join("; ")}.</li>`).join("")}</ul>
    <p class="small">${esc(t("a.foot"))}</p>`) +
    (unchecked ? `<p class="small">${esc(t("a.unchecked", { n: unchecked }))}</p>` : "") +
    (undeclared.length ? `<p class="small">${esc(t("a.undeclared", { list: undeclared.map((u) => u.text).join(", ") }))}</p>` : "") +
    `<p class="small">${esc(t("a.scope"))}</p>`;
}

function renderReport(rep) {
  const out = $("#report-out"), list = $("#rep-index-list");
  const f = state.last && state.last.f;
  out.replaceChildren(); list.replaceChildren();
  $("#reading").lang = rep.language || "";
  $("#rep-for").textContent = f && f.first ? t("rep.for", { name: f.first }) : t("rep.forAnon");
  $("#rep-title").textContent = rep.title || t("i.h");
  $("#rep-meta").textContent = f ? humanBirth(f) : "";
  V.show($("#fig-entry"), "entry_crowd");
  rep.sections.forEach((s, n) => {
    const sec = document.createElement("section");
    sec.className = "rep-sec" + (s.id === "dedication" ? " rep-dedication" : s.id === "myth" ? " rep-myth" : "");
    sec.id = "sec-" + n;
    if (V.SECTION_ART[s.id] && s.id !== "dedication") {
      const fig = document.createElement("figure"); fig.className = "art";
      sec.append(fig); V.show(fig, V.SECTION_ART[s.id], { loop: false });
    }
    const h = document.createElement("h2"); h.textContent = s.heading; sec.append(h);
    for (const p of String(s.body_markdown).split(/\n{2,}/)) { const el = document.createElement("p"); el.textContent = p; sec.append(el); }
    out.append(sec);
    if (s.id !== "dedication") {
      const li = document.createElement("li"), a = document.createElement("a");
      a.href = "#sec-" + n; a.textContent = s.heading;
      a.addEventListener("click", (e) => { e.preventDefault(); $("#rep-index").open = false; sec.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" }); });
      li.append(a); list.append(li);
    }
  });
  if (rep.bank_id) { const b = document.createElement("p"); b.className = "small muted rep-bank"; b.textContent = t("bank.num", { id: rep.bank_id }); out.append(b); }
  $("#rep-index-sum").textContent = t("rep.index", { n: list.children.length });
}

// Al servicio solo viaja lo necesario para interpretar. La fecha, la hora, el lugar y el día juliano no se envían como
// campos, pero la carta contiene posiciones exactas de las que pueden deducirse (lo declara privacidad.html).
function servicePayload(p) {
  return {
    schema: p.schema, engine: p.engine, person: { first_name: p.person.first_name },
    // permiso para el archivo de informes: solo si la persona marcó la casilla (desmarcada por defecto)
    request: { ...p.request, bank_consent: !!(document.getElementById("bank-ok") && document.getElementById("bank-ok").checked) },
    birth: { time_precision: p.birth.time_precision, time_precision_label: p.birth.time_precision_label },
    chart: { ...p.chart, jd_ut: undefined },
    warnings: p.warnings.map((w) => ({ code: w.code })),
  };
}
// Identificador del pedido (servicio 1.5): si la respuesta no llega, el reintento con la misma carta y el mismo código
// reutiliza el identificador y el servicio devuelve el informe ya generado sin descontar otro. Se olvida al recibir
// un informe; una carta o un código distintos generan un identificador nuevo. Vale 48 horas, como la copia del servicio.
const PENDING_KEY = "astroinforme.pending", PENDING_MS = 48 * 3600 * 1000;
async function payloadHash(body) {
  try {
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
    return [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch (e) { return null; }
}
function newRequestId() {
  try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) { }
  const a = new Uint8Array(16); crypto.getRandomValues(a); return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function pendingRequestId(code, hash) {
  let p = null; try { p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null"); } catch (e) { }
  if (p && hash && p.code === code && p.hash === hash && Date.now() - p.at < PENDING_MS) return p.id;
  const id = newRequestId();
  try { localStorage.setItem(PENDING_KEY, JSON.stringify({ id, code, hash, at: Date.now() })); } catch (e) { }
  return id;
}
function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch (e) { } const n = document.getElementById("resume-note"); if (n) n.hidden = true; }
// al recargar la página durante la espera: si hay un pedido reciente sin entregar, se explica cómo retomarlo
const RESUME_MS = 60 * 60 * 1000;
function showResumeNote() {
  let p = null; try { p = JSON.parse(localStorage.getItem(PENDING_KEY) || "null"); } catch (e) { }
  const n = document.getElementById("resume-note");
  if (n) n.hidden = !(p && p.id && Date.now() - p.at < RESUME_MS);
}
/** Modo efectivo: "pilot" | "paid" | "disabled". El servicio puede pausar la generación aunque la app diga otra cosa. */
function appMode() {
  // acceso de prueba de la venta: solo con esta dirección especial; al público le sigue valiendo lo que diga config.js
  try { if (new URLSearchParams(location.search).get("venta") === "prueba" || sessionStorage.getItem("astroinforme.venta") === "prueba") { sessionStorage.setItem("astroinforme.venta", "prueba"); return "paid"; } } catch (e) { }
  const m = ["pilot", "paid", "disabled"].includes(CONFIG.mode) ? CONFIG.mode : (CONFIG.pilot === false ? "paid" : "pilot");
  return state.health && state.health.mode === "disabled" ? "disabled" : m;
}
const isPilot = () => appMode() === "pilot";
// ---------- compra (modo "paid"): pedido interno → checkout del proveedor → confirmación por webhook → informe
// La app nunca envía datos natales al proveedor: crea el pedido en el servicio de AsterOrbis con la carta calculada
// (como un pedido con código) y abre el enlace de pago, que solo lleva el identificador opaco del pedido.
const PURCHASE_KEY = "astroinforme.purchase", ORDER_KEY = "astroinforme.order", ORDER_MS = 7 * 24 * 3600 * 1000;
const PROVIDER_LABEL = { mercadopago: "buy.mp", dodo: "buy.dodo", sim: "buy.sim" };
/** Precios a la vista antes de pagar: los toma del servicio (variables de Cloudflare), así no hay dos fuentes. */
function renderPrices(providers, selling, paused) {
  const el = $("#buy-prices"); if (!el) return;
  const pr = (state.health && state.health.prices) || {};
  const loc = { es: "es-AR", de: "de-DE", en: "en-US" }[L.getLang()] || "es-AR";
  const fmt = (v, cur) => { const n = Number(v); if (!(n > 0)) return null;
    const num = n.toLocaleString(loc, { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return cur === "ARS" ? "$ " + num : "US$ " + num; };
  const ars = fmt(pr.ARS, "ARS"), usd = fmt(pr.USD, "USD"), parts = [];
  if (ars) parts.push(t("buy.prices.ar").replace("{p}", ars));
  if (usd) parts.push(t("buy.prices.world").replace("{p}", usd) + (providers.includes("dodo") || !selling ? "" : " " + t("buy.prices.soon")));
  el.hidden = parts.length === 0 || paused || !!CONFIG.demo;
  el.textContent = parts.length ? t("buy.prices.label") + ": " + parts.join(" · ") + (selling ? "" : ". " + t("buy.prices.later")) : "";
}
function renderBuyBox(paused) {
  const box = $("#buy-box"); if (!box) return;
  const providers = (state.health && state.health.payments) || [];
  const show = appMode() === "paid" && !paused && !CONFIG.demo && !!serviceUrl() && providers.length > 0 && !giftCode();
  box.hidden = !show;
  renderPrices(providers, show, paused);
  if (giftCode()) $("#buy-prices").hidden = true;
  // «Regalá un informe»: en la portada y junto al precio, solo con la venta abierta y Mercado Pago disponible
  const giftable = show && providers.includes("mercadopago");
  $("#gift-link-buy").hidden = !giftable;
  $("#gift-link-top").hidden = !giftable;
  $("#regret-link-wrap").hidden = appMode() !== "paid";
  if (!show) return;
  const terms = document.querySelector("#terms-box [data-i18n]"); // en la venta, la aceptación incluye edad, datos y arrepentimiento
  if (terms && terms.dataset.i18n !== "buy.consent") { terms.dataset.i18n = "buy.consent"; terms.textContent = t("buy.consent"); }
  const wrap = $("#buy-buttons"), sig = providers.join("|") + L.getLang();
  if (wrap.dataset.sig !== sig) {
    wrap.innerHTML = ""; wrap.dataset.sig = sig;
    for (const p of providers) {
      const b = document.createElement("button"); b.type = "button"; b.className = "btn big"; b.textContent = t(PROVIDER_LABEL[p] || "buy.generic");
      b.addEventListener("click", () => buyReport(p)); wrap.append(b);
    }
  }
}
function savedOrder() {
  try { const o = JSON.parse(localStorage.getItem(ORDER_KEY) || "null"); return o && Date.now() - o.at < ORDER_MS ? o : null; } catch (e) { return null; }
}
/** Clave del intento de compra: la misma carta, correo y proveedor reusan el pedido durante 2 horas (doble toque, otra pestaña). */
async function purchaseKey(provider, email, payload) {
  const hash = await payloadHash(JSON.stringify([provider, email, payload]));
  let k = null; try { k = JSON.parse(localStorage.getItem(PURCHASE_KEY) || "null"); } catch (e) { }
  if (k && k.hash === hash && Date.now() - k.at < 2 * 3600 * 1000) return k.key;
  const key = newRequestId();
  try { localStorage.setItem(PURCHASE_KEY, JSON.stringify({ hash, key, at: Date.now() })); } catch (e) { }
  return key;
}
const unlockBuy = () => $("#buy-buttons").querySelectorAll("button").forEach((b) => { b.disabled = false; });
async function buyReport(provider) {
  const status = $("#interp-status");
  if (!acceptancesOk(status)) return;
  status.hidden = true;
  const email = ($("#buy-email").value || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { status.hidden = false; status.textContent = t("i.err.email_invalid"); $("#buy-email").focus(); return; }
  const payload = servicePayload(state.payload);
  $("#buy-buttons").querySelectorAll("button").forEach((b) => { b.disabled = true; });
  const body = { provider, product: "informe_completo", payload, email, idempotency_key: await purchaseKey(provider, email, payload),
    consent: { accepted: true, terms_version: CONFIG.termsVersion || "2026-11-05", disclaimer_version: "2026-11-02" } };
  let r, res = null;
  try { r = await fetch(serviceUrl() + "orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); res = await r.json(); }
  catch (e) { unlockBuy(); status.hidden = false; status.textContent = t("i.fail", { msg: t("i.err.upstream") }); return; }
  if (!r.ok || !res || !(res.checkout_url || res.already_paid) || !res.token) { unlockBuy(); const se = serviceError(r.status, res); status.hidden = false; status.textContent = t("i.fail", { msg: t(se.key, se.params) }); return; }
  // se guarda en este navegador para retomar al volver del pago: el pedido, su clave y la carta (sin fecha, hora ni lugar)
  try { localStorage.setItem(ORDER_KEY, JSON.stringify({ id: res.order_id, token: res.token, payload, at: Date.now() })); } catch (e) { }
  // ese pedido ya se pagó: no se cobra otra vez, se espera el informe
  if (res.already_paid) { const o = { id: res.order_id, token: res.token, payload }; unlockBuy(); return callInterpreter(() => pollOrder(o), payload); }
  location.href = res.checkout_url;
}
/** Espera la confirmación del pago y la entrega del informe de un pedido (al volver del checkout). */
async function pollOrder(o) {
  const t0 = Date.now();
  for (;;) {
    let body = null;
    try { const r = await fetch(serviceUrl() + "orders/" + encodeURIComponent(o.id), { headers: { "x-order-token": o.token }, cache: "no-store" }); body = await r.json(); if (r.status === 403 || r.status === 404) throw new ServiceError(o.payload ? "i.err.not_found" : "i.err.report_expired"); }
    catch (e) { if (e instanceof ServiceError) throw e; }
    if (body && body.payment_status) showOrderWait(body.payment_status === "paid", body.generation_started_at);
    if (body && body.report) { restoreFromOrder(body.chart); return { report: body.report }; }
    if (body && body.report_expired) throw new ServiceError("i.err.report_expired");
    if (body && ["failed", "cancelled"].includes(body.payment_status)) throw new ServiceError("i.err.payment_failed");
    if (body && (body.payment_status === "mismatch" || body.payment_status === "refunded" || body.generation_status === "failed")) throw new ServiceError("i.err.order_problem");
    if (Date.now() - t0 > JOB_MAX_MS) throw new ServiceError("i.err.timeout");
    await new Promise((res) => setTimeout(res, JOB_POLL_MS));
  }
}
/** Rearma la carta desde el pedido: al volver del pago o al abrir el enlace del correo en otro aparato no hay carta en memoria. */
function restoreFromOrder(p) {
  if (!p || !p.chart) return;
  const c = p.chart, chart = {
    bodies: c.bodies.map((b) => ({ ...b, lon: b.longitude, deg: b.position })), south_node: c.south_node,
    houses: c.houses ? { ...c.houses, system_effective: c.houses.system, cusps: c.houses.cusps.map((x) => x.longitude) } : null,
    aspects: c.aspects, derived: c.derived, sensitivity: c.sensitivity, ephemeris: { engine: "Swiss Ephemeris" }, aspect_policy: p.engine.aspect_policy,
  };
  state.chart = chart; state.payload = p;
  state.last = { f: { first: p.person.first_name, lang: p.request.report_language, prec: p.birth.time_precision, restored: true }, opt: null, warnings: [] };
  $("#rep-wheel-in").innerHTML = wheelSVG(chart);
  $("#btn-to-chart").hidden = true;
}
/** Correo opcional para recibir el informe completo (solo en el pedido con código; las compras usan el suyo). */
function notifyEmail() {
  const row = $("#notify-row"); if (!row || row.hidden) return "";
  const v = ($("#notify-email").value || "").trim();
  return /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;".]{2,}$/.test(v) ? v : "";
}
// ---------- regalo (servicio 2.7): la tarjeta abre la app con ?regalo=<código>; el código queda cargado en esta pestaña
const GIFT_KEY = "astroinforme.regalo", GIFT_CODE_RE = /^REGALO-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
function giftCode() { try { const c = sessionStorage.getItem(GIFT_KEY); return GIFT_CODE_RE.test(c || "") ? c : null; } catch (e) { return null; } }
/** En modo regalo: el correo es obligatorio (para recibir el PDF) y aparece el campo de agradecimiento. */
function renderGiftMode(paused) {
  const on = !!giftCode() && !paused && !$("#code-row").hidden;
  $("#gift-thanks-row").hidden = !on;
  const label = document.querySelector('#notify-row [data-i18n^="notify.label"]'), hint = document.querySelector('#notify-row [data-i18n^="notify.hint"]');
  if (label) { label.dataset.i18n = on ? "notify.label.gift" : "notify.label"; label.textContent = t(label.dataset.i18n); }
  if (hint) { hint.dataset.i18n = on ? "notify.hint.gift" : "notify.hint"; hint.textContent = t(hint.dataset.i18n); }
  $("#notify-email").required = on;
}
async function giftFromUrl() {
  const raw = new URLSearchParams(location.search).get("regalo");
  if (raw != null) {
    const code = raw.trim().toUpperCase();
    history.replaceState(null, "", location.pathname + location.hash);
    if (GIFT_CODE_RE.test(code)) { try { sessionStorage.setItem(GIFT_KEY, code); } catch (e) { } }
  }
  const code = giftCode(); if (!code) return;
  $("#access-code").value = code;
  renderInterpretationChrome();
  const box = $("#gift-welcome"), h = $("#gift-welcome-h"), txt = $("#gift-welcome-text");
  let g = null;
  try { const r = await fetch(serviceUrl() + "gifts/" + encodeURIComponent(code), { cache: "no-store" }); if (r.ok) g = await r.json(); } catch (e) { }
  if (!g) { h.textContent = t("gift.welcome.h0"); txt.textContent = t("gift.welcome.text"); box.hidden = false; return; }
  h.textContent = g.to ? t("gift.welcome.h").replace("{name}", g.to) : t("gift.welcome.h0");
  txt.textContent = g.revoked ? t("gift.welcome.revoked") : g.expired ? t("gift.welcome.expired") : g.used ? t("gift.welcome.used") : t("gift.welcome.text");
  box.hidden = false;
}

/** Enlace del correo del informe: ?informe=<id>#k=<clave>. La clave va después del «#» y no llega a ningún servidor. */
function resumeLinkFromUrl() {
  const id = new URLSearchParams(location.search).get("informe"); if (!id) return;
  const key = (location.hash.match(/^#k=([0-9a-f]{48})$/) || [])[1];
  history.replaceState(null, "", location.pathname);
  if (!/^[0-9a-f]{16}$/.test(id) || !key) return;
  callInterpreter(async () => {
    let r, body = null;
    try { r = await fetch(serviceUrl() + "links/" + id, { headers: { "x-link-key": key }, cache: "no-store" }); body = await r.json(); }
    catch (e) { throw new ServiceError("i.err.upstream"); }
    if (!r.ok || !body || !body.report) throw new ServiceError("i.err.link_expired");
    restoreFromOrder(body.chart);
    return { report: body.report };
  }, null);
}
function resumeOrderFromUrl() {
  const q = new URLSearchParams(location.search);
  const id = q.get("pedido"); if (!id) return;
  // enlace del correo: la clave viene después del «#», que no se envía a ningún servidor
  const key = (location.hash.match(/^#k=([0-9a-f]{48})$/) || [])[1];
  let o = savedOrder();
  if (key) {
    o = { id, token: key, payload: null, at: Date.now() };
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(o)); } catch (e) { }
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!o || o.id !== id) return;
  callInterpreter(() => pollOrder(o), o.payload);
}
class ServiceError extends Error { constructor(key, params) { super(key); this.key = key; this.params = params; } }
async function obtainReport() {
  if (CONFIG.demo) {
    await new Promise((r) => setTimeout(r, 4000)); // espera simulada
    const which = ($("#demo-which") && $("#demo-which").value) || (state.demoReports || CONFIG.demoReports)[0].file;
    return { report: (await import("./" + which)).DEMO_REPORT };
  }
  const code = ($("#access-code").value || "").trim();
  if (!publicAccess() && !code) throw new ServiceError("i.err.code_required");
  if (giftCode() && code.toUpperCase() === giftCode() && !notifyEmail()) { $("#notify-email").focus(); throw new ServiceError("i.err.gift_email"); }
  if (CONFIG.turnstileSiteKey && !ts.token) throw new ServiceError("i.err.bot_pending");
  try { localStorage.setItem("astroinforme.code", code); } catch (e) { }
  let r;
  const headers = { "content-type": "application/json", ...(code ? { "x-astro-code": code } : {}), ...(ts.token ? { "x-turnstile-token": ts.token } : {}) };
  const chartBody = JSON.stringify(servicePayload(state.payload));
  const request_id = pendingRequestId(code, await payloadHash(chartBody));
  // servicio 1.6: la generación sigue aunque el teléfono se bloquee; la app consulta el estado
  if (state.health && state.health.jobs) return obtainReportJob(headers, chartBody, request_id, code);
  try {
    r = await fetch(serviceUrl(), { method: "POST", headers, body: JSON.stringify({ ...JSON.parse(chartBody), request_id }) });
  } catch (e) { resetTurnstile(); throw new ServiceError("i.err.upstream"); }
  resetTurnstile(); // cada verificación sirve para un solo pedido
  // el servicio responde en flujo: espacios de mantenimiento y, al final, un único JSON
  let body = null; try { body = JSON.parse((await r.text()).trim()); } catch (e) { }
  if (!r.ok || (body && body.error)) {
    const k = body && body.error ? "i.err." + body.error : null;
    throw k && L.t(k) !== k ? new ServiceError(k) : new ServiceError("i.status", { status: r.status });
  }
  if (!body) throw new ServiceError("i.badContract");
  clearPending();
  return { report: body.report || body, remaining: body.remaining, recovered: !!body.recovered };
}

// Generación desacoplada (servicio 1.6): POST /jobs crea el trabajo (o devuelve el estado de uno ya creado con el mismo
// request_id) y después se consulta GET /jobs/<id>. Si el teléfono se bloquea, los temporizadores se pausan y la consulta
// sigue al volver; el servicio no depende de la conexión. Un error de red durante la consulta no corta la espera.
const JOB_POLL_MS = 8000, JOB_MAX_MS = 30 * 60 * 1000;
const serviceError = (status, body) => {
  const k = body && body.error ? "i.err." + body.error : null;
  return k && L.t(k) !== k ? new ServiceError(k) : new ServiceError("i.status", { status });
};
// espera hasta la próxima consulta; al volver a la pantalla consulta enseguida, porque el teléfono pausa los temporizadores
function waitForNextPoll() {
  return new Promise((res) => {
    const done = () => { clearTimeout(timer); document.removeEventListener("visibilitychange", back); res(); };
    const back = () => { if (!document.hidden) done(); };
    const timer = setTimeout(done, JOB_POLL_MS);
    document.addEventListener("visibilitychange", back);
  });
}
async function obtainReportJob(headers, chartBody, request_id, code, retried = false) {
  let r, body = null;
  const notify_email = notifyEmail() || undefined;
  const gift_thanks = giftCode() && code && code.toUpperCase() === giftCode() ? (($("#gift-thanks").value || "").trim().slice(0, 500) || undefined) : undefined;
  try { r = await fetch(serviceUrl() + "jobs", { method: "POST", headers, body: JSON.stringify({ ...JSON.parse(chartBody), request_id, notify_email, gift_thanks }) }); }
  catch (e) { resetTurnstile(); throw new ServiceError("i.err.upstream"); }
  resetTurnstile();
  try { body = await r.json(); } catch (e) { }
  // ese identificador corresponde a un intento anterior que falló (sin descontar cupo): se pide de nuevo con otro
  if (body && body.status === "failed" && body.retry && !retried) {
    clearPending();
    return obtainReportJob(headers, chartBody, pendingRequestId(code, await payloadHash(chartBody)), code, true);
  }
  const t0 = Date.now();
  for (;;) {
    if (body && body.report) { clearPending(); return { report: body.report, remaining: body.remaining, recovered: !!body.recovered, mailed: !!body.mailed }; }
    // un pedido fallido no descontó cupo; el próximo intento usa un identificador nuevo
    if (body && body.status === "failed") { clearPending(); throw serviceError(r.status, body); }
    if (!body || (body.error && !body.status)) {
      // rechazo definitivo (código inválido, cupo agotado, datos inválidos): no queda nada que retomar
      if (r && r.status >= 400 && r.status < 500 && !(body && body.error === "in_progress")) clearPending();
      throw serviceError(r ? r.status : 0, body);
    }
    if (Date.now() - t0 > JOB_MAX_MS) throw new ServiceError("i.err.timeout");
    await waitForNextPoll();
    try {
      r = await fetch(serviceUrl() + "jobs/" + encodeURIComponent(request_id), { headers: code ? { "x-astro-code": code } : {}, cache: "no-store" });
      body = await r.json();
    } catch (e) { body = { status: "pending" }; } // sin conexión por un momento: se vuelve a consultar
  }
}

// ---------- comentario de quien probó el informe (versión piloto) ----------
const FB_MIN = 200;
function initFeedback() {
  const ta = $("#fb-text"), btn = $("#btn-fb"), cnt = $("#fb-count");
  const upd = () => { const n = ta.value.trim().length; btn.disabled = n < FB_MIN; cnt.textContent = t(n < FB_MIN ? "fb.count" : "fb.countOk", { n, min: FB_MIN }); };
  ta.addEventListener("input", upd); upd();
  btn.addEventListener("click", sendFeedback);
}
function showFeedback() {
  if (!isPilot() || !serviceUrl() || CONFIG.demo) return;
  // el servicio recibe comentarios desde la versión 1.3; con una versión anterior el recuadro no se muestra
  const v = String((state.health && state.health.version) || "0").split(".").map(Number);
  if (v[0] < 1 || (v[0] === 1 && (v[1] || 0) < 3)) return;
  $("#feedback-box").hidden = false; $("#fb-status").hidden = true;
  $("#fb-text").dispatchEvent(new Event("input"));
}
async function sendFeedback() {
  const ta = $("#fb-text"), btn = $("#btn-fb"), st = $("#fb-status");
  const text = ta.value.trim(); if (text.length < FB_MIN) return;
  const code = ($("#access-code").value || "").trim();
  btn.disabled = true; st.hidden = false; st.textContent = t("fb.sending");
  try {
    const r = await fetch(serviceUrl() + "feedback", { method: "POST", headers: { "content-type": "application/json", ...(code ? { "x-astro-code": code } : {}) },
      body: JSON.stringify({ text, report_title: (state.lastReport && state.lastReport.title) || "", bank_id: (state.lastReport && state.lastReport.bank_id) || undefined }) });
    const body = await r.json().catch(() => null);
    if (r.ok && body && body.ok) { st.textContent = t("fb.thanks"); ta.value = ""; ta.disabled = true; $("#fb-count").textContent = ""; return; }
    const err = body && body.error;
    st.textContent = err === "feedback_short" ? t("fb.err.feedback_short", { min: FB_MIN }) : err === "feedback_limit" ? t("fb.err.feedback_limit") : (err === "code_invalid" || err === "code_required") ? t("fb.err.code") : t("fb.err.generic");
  } catch (e) { st.textContent = t("fb.err.generic"); }
  btn.disabled = false;
}

// ---------- aviso al terminar: contador, título de la pestaña, sonido, vibración y notificación ----------
const notify = { title: document.title, timer: null, audio: null };
function prepareNotice() {
  // se llama desde el clic: los navegadores solo permiten sonido y permisos tras un gesto de la persona
  try { notify.audio = notify.audio || new (window.AudioContext || window.webkitAudioContext)(); notify.audio.resume(); } catch (e) { }
  try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => { }); } catch (e) { }
}
function startProgress(from) {
  const t0 = Math.min(from || Date.now(), Date.now()), clock = $("#wait-clock");
  const tick = () => {
    const s = Math.round((Date.now() - t0) / 1000), mm = Math.floor(s / 60), ss = String(s % 60).padStart(2, "0");
    clock.textContent = `${mm}:${ss}`;
    document.title = `(${mm}:${ss}) ${notify.title}`;
  };
  tick(); notify.timer = setInterval(tick, 1000);
}
// en una compra, primero se espera el pago y el reloj no corre; cuenta recién desde que empieza la escritura
let orderWriting = null;
function showOrderWait(writing, startedAt) {
  if (writing === orderWriting) return;
  orderWriting = writing;
  const f = state.last && state.last.f, usual = $("#wait-usual");
  clearInterval(notify.timer); notify.timer = null;
  usual.dataset.i18n = writing ? "wait.usual" : "buy.waitPayUsual"; usual.textContent = t(usual.dataset.i18n);
  if (writing) {
    $("#wait-who").textContent = f && f.first ? t("wait.who", { name: f.first }) : t("wait.whoAnon");
    startProgress(Date.parse(startedAt) || Date.now());
  } else {
    $("#wait-who").textContent = t("buy.waitPay");
    $("#wait-clock").textContent = "…";
  }
}
// mientras se escribe el informe, la pantalla no se apaga (donde el navegador lo permite)
const wake = { lock: null, want: false };
async function keepAwake(on) {
  wake.want = on;
  try {
    if (on && "wakeLock" in navigator && !wake.lock) { wake.lock = await navigator.wakeLock.request("screen"); wake.lock.addEventListener("release", () => { wake.lock = null; }); $("#wait-awake").hidden = $("#wait-stay").dataset.i18n === "buy.waitLeave"; }
    if (!on && wake.lock) { await wake.lock.release(); wake.lock = null; }
  } catch (e) { wake.lock = null; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && wake.want) keepAwake(true); });
function openWait() {
  const f = state.last && state.last.f;
  $("#wait-who").textContent = f && f.first ? t("wait.who", { name: f.first }) : t("wait.whoAnon");
  $("#wait-awake").hidden = true;
  // con el servicio 1.6 la generación no depende de la conexión: el aviso cambia
  const job = !!(state.health && state.health.jobs && !CONFIG.demo);
  $("#wait-stay").dataset.i18n = job ? "wait.stayJob" : "wait.stay"; $("#wait-stay").textContent = t($("#wait-stay").dataset.i18n);
  $("#wait-stay-text").dataset.i18n = job ? "wait.stayTextJob" : "wait.stayText"; $("#wait-stay-text").textContent = t($("#wait-stay-text").dataset.i18n);
  $("#wait").scrollTop = 0;
  $("#wait").hidden = false;
  document.documentElement.style.overflow = "hidden";
  V.show($("#fig-reader"), isPilot() ? "pilot_rabbit" : "report_reader");
  keepAwake(true);
  setupWaitAudio();
}
// Texto de espera leído por Bárbara (archivo de audio grabado por ella). Solo aparece si existe el archivo del idioma de
// la interfaz; empieza únicamente al tocar el botón y se detiene al cerrar la espera.
const WAIT_AUDIO = { es: "assets/espera-es.mp3" };
function setupWaitAudio() {
  const btn = $("#wait-listen"), audio = $("#wait-audio"), src = WAIT_AUDIO[L.getLang()];
  audio.pause(); btn.setAttribute("aria-pressed", "false"); $("#wait-listen-label").textContent = t("wait.listen");
  btn.hidden = true;
  if (!src) return;
  if (!audio.src.endsWith(src)) audio.src = src;
  // se muestra solo si el archivo está publicado (HEAD liviano, sin descargar el audio)
  fetch(src, { method: "HEAD" }).then((r) => { btn.hidden = !r.ok; }).catch(() => { btn.hidden = true; });
}
function stopWaitAudio() {
  const audio = $("#wait-audio"); audio.pause(); audio.currentTime = 0;
  $("#wait-listen").setAttribute("aria-pressed", "false"); $("#wait-listen-label").textContent = t("wait.listen");
}
function closeWait() {
  stopWaitAudio();
  $("#wait").hidden = true;
  document.documentElement.style.overflow = "";
  V.clear($("#fig-reader"));
  keepAwake(false);
}
function chime() {
  const ctx = notify.audio; if (!ctx) return;
  try {
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), at = ctx.currentTime + i * 0.22;
      o.frequency.value = f; o.type = "sine";
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.25, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + 0.55);
    });
  } catch (e) { }
}
function finishProgress(ok) {
  clearInterval(notify.timer); notify.timer = null;
  const msg = t(ok ? "i.doneTitle" : "i.failTitle");
  document.title = `${ok ? "✓" : "✗"} ${msg} · ${notify.title}`;
  chime();
  try { navigator.vibrate && navigator.vibrate(ok ? [200, 100, 200] : [400]); } catch (e) { }
  if (document.hidden) {
    try { if ("Notification" in window && Notification.permission === "granted") new Notification("AsterOrbis", { body: msg, tag: "astroinforme" }); } catch (e) { }
  }
  const restore = () => { if (!document.hidden) { setTimeout(() => { document.title = notify.title; }, 8000); document.removeEventListener("visibilitychange", restore); } };
  document.addEventListener("visibilitychange", restore); restore();
}

/** Aceptaciones previas a pedir o comprar un informe: términos y, sin hora, informe más general. */
function acceptancesOk(status) {
  if (state.last && state.last.f && state.last.f.prec === "UNKNOWN" && !$("#no-time-ok").checked) {
    status.hidden = false; status.textContent = t("i.noTime.required"); $("#no-time-ok").focus(); return false;
  }
  if (!$("#terms-ok").checked) {
    status.hidden = false; status.textContent = t("terms.required");
    // la casilla obligatoria se marca en rojo y se lleva a la vista, para que no pase desapercibida en el celular
    const box = $("#terms-box"); box.classList.add("need"); box.scrollIntoView({ behavior: "smooth", block: "center" }); $("#terms-ok").focus({ preventScroll: true });
    return false;
  }
  return true;
}
async function callInterpreter(fetcher = obtainReport, auditPayload = null) {
  const btn = $("#btn-interp"), status = $("#interp-status");
  // al volver de una compra la aceptación ya se dio antes de pagar
  if (fetcher === obtainReport && !acceptancesOk(status)) return;
  // los errores que se detectan antes de enviar se muestran sin abrir la espera
  if (fetcher === obtainReport && !$("#notify-row").hidden && ($("#notify-email").value || "").trim() && !notifyEmail()) {
    status.hidden = false; status.textContent = t("notify.bad"); $("#notify-email").focus(); return;
  }
  if (fetcher === obtainReport && !CONFIG.demo && !publicAccess() && !($("#access-code").value || "").trim()) {
    status.hidden = false; status.textContent = t("i.fail", { msg: t("i.err.code_required") }); $("#access-code").focus(); return;
  }
  btn.disabled = true;
  prepareNotice();
  status.hidden = true;
  openWait();
  const order = fetcher !== obtainReport;
  if (order) {
    for (const [el, key] of [["#wait-stay", "buy.waitLeave"], ["#wait-stay-text", "buy.waitMail"]]) { $(el).dataset.i18n = key; $(el).textContent = t(key); }
    orderWriting = null; showOrderWait(false);
  } else if (CONFIG.demo) $("#wait-clock").textContent = "…"; else startProgress();
  if (!order && fetcher === obtainReport && notifyEmail()) {
    $("#wait-stay").dataset.i18n = "wait.mailTitle"; $("#wait-stay").textContent = t("wait.mailTitle");
    delete $("#wait-stay-text").dataset.i18n; $("#wait-stay-text").textContent = t("wait.mailText", { email: notifyEmail() });
  }
  let ok = false;
  try {
    const { report: rep, remaining, recovered, mailed } = await fetcher();
    if (!rep || rep.schema !== "astroinforme.report/v1" || !Array.isArray(rep.sections)) throw new ServiceError("i.badContract");
    // la auditoría se rehace siempre aquí, aunque el servicio ya la haya hecho
    const audit = auditReport(rep, auditPayload || state.payload);
    state.lastReport = rep; state.lastAudit = audit;
    clearInterval(notify.timer);
    renderReport(rep);
    renderAudit(audit);
    for (const [el, key] of [["#savenow-text", "savenow.text"], ["#save-note", "save.note"]]) { $(el).dataset.i18n = order ? key + "Order" : key; $(el).textContent = t($(el).dataset.i18n); }
    $("#sample-note").hidden = true; $("#save-now").hidden = false; state.sample = false; state.pdfSaved = false;
    V.clear($("#fig-closure"));
    if (audit.ok) V.show($("#fig-closure"), "closure_serendipity");
    const rs = $("#report-status");
    rs.textContent = [recovered ? t("i.recovered") : (remaining != null ? t("i.remaining", { n: remaining }) : ""), mailed ? t("i.mailed") : ""].filter(Boolean).join(" "); rs.hidden = !rs.textContent;
    ok = true;
  } catch (e) {
    clearInterval(notify.timer);
    status.hidden = false;
    status.textContent = t("i.fail", { msg: e instanceof ServiceError ? t(e.key, e.params) : e.message });
    // al abrir un enlace del correo no hay carta en pantalla: el aviso va en el formulario
    if (!state.chart) setStatus($("#form-error"), "bad", esc(e instanceof ServiceError ? t(e.key, e.params) : e.message));
  }
  closeWait();
  if (!CONFIG.demo) finishProgress(ok);
  if (ok) { showFeedback(); setScreen("report"); }
  else { try { status.scrollIntoView({ behavior: "auto", block: "center" }); } catch (e) { } }
  btn.disabled = false;
  renderInterpretationChrome();
  if (serviceUrl() && !CONFIG.demo) checkService();
}

// ---------- guardar: imprimir o descargar ----------
function printSheet() { document.querySelectorAll(".more-tech").forEach((d) => { d.dataset.was = d.open ? "1" : ""; d.open = true; }); window.print(); }

// PDF real del informe, descargado al equipo. La carta sola (sin informe) sigue yendo por impresión, que incluye la rueda.
function pdfData(lang) {
  const { f, opt } = state.last, chart = state.chart, rep = state.lastReport;
  const houses = !!chart.houses;
  return {
    lang, kind: t("pdf.kind"), title: rep.title || (f.first ? t("r.titleNamed", { name: f.first }) : t("r.title")), meta: humanBirth(f),
    sections: rep.sections.filter((s) => s.id !== "dedication").map((s) => ({
      heading: s.heading, paragraphs: String(s.body_markdown).split(/\n{2,}/).filter(Boolean), art: V.SECTION_ART[s.id] ? V.pdfArt(V.SECTION_ART[s.id]) : null,
    })),
    closure: state.lastAudit && state.lastAudit.ok ? V.pdfArt("closure_serendipity") : null,
    author: { h: t("author.h"), body: t("author.body"), mother: t("author.mother"), dedication: t("author.dedication"), art: V.pdfArt("author_work") },
    entry: V.pdfArt("entry_crowd"),
    disclaimer: t("disclaimer"), credit: `${t("footer.credit")} Bárbara Gutiérrez · barbaragutierrez.art`,
    tech: {
      h: t("dl.tech"), aspectsH: t("h.aspects"), prov: provText(f, opt, chart), wheel: $("#rep-wheel-in svg") || $("#wheel svg"), legend: t("wheel.legend"),
      angles: houses ? `${term("ASC")} ${E.fmtDeg(chart.houses.asc)} ${term(E.SIGNS[Math.floor(chart.houses.asc / 30)])} · ${term("MC")} ${E.fmtDeg(chart.houses.mc)} ${term(E.SIGNS[Math.floor(chart.houses.mc / 30)])}` : "",
      posHead: houses ? [t("th.point"), t("th.position"), t("th.house")] : [t("th.point"), t("th.position")],
      posWidths: houses ? ["*", 104, 30] : ["*", 120],
      pos: chart.bodies.map((b) => { const r = [nm(b.id), `${b.deg} ${term(b.sign)}${b.retrograde ? " R" : ""}`]; if (houses) r.push(ROMAN[b.house]); return r; }),
      aspHead: [t("th.aspect"), t("th.orb")], asp: chart.aspects.map((a) => [`${nm(a.a)} ${term(a.aspect)} ${nm(a.b)}`, `${a.orb.toFixed(2)}°`]),
    },
  };
}
async function savePdf(e, booklet = false, bw = false) {
  const rep = state.lastReport;
  if (!rep || !state.chart || !state.last) return printSheet();
  const btn = e.currentTarget, label = btn.querySelector("span") || btn, was = label.textContent;
  btn.disabled = true; label.textContent = t("pdf.busy");
  const ui = L.getLang(), lang = L.LANGS.includes(rep.language) ? rep.language : ui;
  try {
    L.setLang(lang); const data = pdfData(lang); L.setLang(ui);
    const { makePdf, makeBooklet } = await import("./report_pdf.js");
    if (booklet) { data.print = (await import("./print_texts.js")).PRINT_TEXTS[lang]; data.back = V.pdfArt("brand_guardian"); }
    const blob = booklet ? await makeBooklet(data, { bw }) : await makePdf(data);
    const a = document.createElement("a");
    const slug = (state.last.f.first || "informe").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "informe";
    a.href = URL.createObjectURL(blob); a.download = `asterorbis-${slug}${booklet ? (bw ? "-para-imprimir-byn" : "-para-imprimir-color") : ""}.pdf`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    state.pdfSaved = true;
  } catch (err) { L.setLang(ui); console.error(err); printSheet(); }
  finally { btn.disabled = false; label.textContent = was; }
}

// La descarga se arma entera en el idioma del informe (si no hay informe, en el de la interfaz), aunque la interfaz
// esté en otro: así no quedan títulos en un idioma y texto en otro.
function downloadSheet() {
  if (!state.chart || !state.last) return;
  const rep = state.lastReport;
  const ui = L.getLang(), lang = rep && L.LANGS.includes(rep.language) ? rep.language : ui;
  L.setLang(lang);
  try { buildDownload(lang); } finally { L.setLang(ui); }
}
function buildDownload(lang) {
  const { f, opt } = state.last, chart = state.chart, rep = state.lastReport;
  const row = (cells, tag = "td") => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
  const pos = chart.bodies.map((b) => row([esc(nm(b.id)), esc(`${b.deg} ${term(b.sign)}${b.retrograde ? " R" : ""}`), chart.houses ? ROMAN[b.house] : ""]));
  const asp = chart.aspects.map((a) => row([esc(`${nm(a.a)} ${term(a.aspect)} ${nm(a.b)}`), `${a.orb.toFixed(2)}°`]));
  const reportHTML = rep ? rep.sections.map((s) => `<h2>${esc(s.heading)}</h2>` + String(s.body_markdown).split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join("")).join("") : "";
  const audit = state.lastAudit ? `<p class="m">${esc(t("a.head", { v: state.lastAudit.verified, t: state.lastAudit.total }))}${state.lastAudit.ok ? "." : esc(t("a.headBad", { n: state.lastAudit.issues.length }))}</p>` : "";
  const ascLine = chart.houses ? `${term("ASC")} ${E.fmtDeg(chart.houses.asc)} ${term(E.SIGNS[Math.floor(chart.houses.asc / 30)])} · ${term("MC")} ${E.fmtDeg(chart.houses.mc)} ${term(E.SIGNS[Math.floor(chart.houses.mc / 30)])}` : t("r.noTime");
  const title = rep && rep.title ? rep.title : (f.first ? t("r.titleNamed", { name: f.first }) : t("r.title"));
  const doc = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.6 Georgia,serif;color:#1c2230;background:#fff;max-width:44rem;margin:0 auto;padding:24px 16px}h1{font-weight:500;line-height:1.15}h2{font-weight:500;margin-top:1.8em}.m{font:13px/1.5 ui-monospace,Menlo,monospace;color:#5d6573}table{border-collapse:collapse;width:100%;font:13px/1.4 ui-monospace,Menlo,monospace}td,th{border-bottom:1px solid #ccc;padding:4px 8px 4px 0;text-align:left}details{margin:1.5em 0}footer{margin-top:3em;border-top:1px solid #ccc;padding-top:12px;font-size:13px;color:#5d6573}</style></head><body>
<h1>${esc(title)}</h1>
<p class="m">${esc(humanBirth(f))}</p>
<p class="m">${esc(ascLine)}</p>
${reportHTML}
${audit}
<details${rep ? "" : " open"}><summary>${esc(t("dl.tech"))}</summary>
<table>${row([t("th.point"), t("th.position"), chart.houses ? t("th.house") : ""], "th")}${pos.join("")}</table>
<h3>${esc(t("h.aspects"))}</h3><table>${row([t("th.aspect"), t("th.orb")], "th")}${asp.join("")}</table>
<p class="m">${esc(provText(f, opt, chart))}</p></details>
<footer><p>${esc(t("author.body"))}</p><p>${esc(t("author.mother"))}</p><p>${esc(t("author.dedication"))}</p><p>${esc(t("disclaimer"))}</p><p>${esc(t("footer.credit"))} Bárbara Gutiérrez · barbaragutierrez.art</p><p>${esc(t("dl.generated", { date: new Date().toLocaleDateString(LOCALE[lang]) }))} https://asterorbis.com/</p></footer>
</body></html>`;
  const blob = new Blob([doc], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  const slug = (f.first || "carta").normalize("NFD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "carta";
  a.href = URL.createObjectURL(blob); a.download = `asterorbis-${slug}-${state.payload.birth.local_date || "informe"}.html`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- idioma ----------
function applyLanguage(lang, { remember = true } = {}) {
  L.setLang(lang);
  if (remember) L.rememberLang(lang);
  setRegionNames();
  V.setLang(lang);
  L.applyStatic();
  $("#ui-lang").value = lang;
  if (!state.reportLangTouched) $("#lang").value = lang;
  showEngineState();
  renderInterpretationChrome();
  if (state.place) showPlace();
  if (state.chart) render(false);
  if (state.lastReport) renderReport(state.lastReport);
  if (state.lastAudit) renderAudit(state.lastAudit);
  $("#privacy-link").href = "privacidad.html#" + lang;
  for (const id of ["#terms-link", "#terms-link-2"]) $(id).href = "terminos.html#" + lang;
  document.title = t("app.title");
  try { notify.title = document.title; } catch (e) { } // el aviso de fin restaura este título
  renderDonation();
}

// ---------- eventos ----------
function initVisuals() {
  if (isPilot()) { $("#pilot").hidden = false; V.show($("#fig-pilot"), "pilot_rabbit"); }
  // la portada animada se ve de entrada; con movimiento reducido, V.show muestra su fotograma fijo
  V.show($("#fig-hero"), "intro_embroidery");
  V.show($("#fig-offer"), "report_reader");
  // obra para «Quién hace AsterOrbis» (clave author_work en visuals.js; mientras no exista, el recuadro queda sin imagen)
  for (const f of ["#fig-author-1", "#fig-author-2"]) V.show($(f), "author_work");
}

function limitLanguages() {
  // enlace de prueba: con ?idiomas=todos en la dirección se muestran los tres idiomas aunque la configuración pública
  // tenga solo uno (para revisar textos e informes en alemán e inglés antes de abrirlos)
  let test = false; try { test = new URLSearchParams(location.search).get("idiomas") === "todos"; } catch (e) { }
  const allowed = test ? L.LANGS : (CONFIG.languages && CONFIG.languages.length) ? CONFIG.languages.filter((l) => L.LANGS.includes(l)) : L.LANGS;
  for (const sel of [$("#ui-lang"), $("#lang")]) for (const o of [...sel.options]) if (!allowed.includes(o.value)) o.remove();
  $(".langsel").hidden = allowed.length < 2;
  return allowed;
}

function renderDonation() {
  const d = CONFIG.donation || {};
  const links = (d.links || []).filter((x) => x && x.url);
  const box = $("#donation");
  box.hidden = !links.length && !d.alias;
  if (box.hidden) return;
  $("#donation-links").innerHTML = links.map((x) => `<a class="btn ghost" href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.amount || t("don.give"))}</a>`).join("");
  $("#donation-alias").hidden = !d.alias;
  if (d.alias) $("#donation-alias").textContent = t("don.alias", { alias: d.alias });
}

function init() {
  // al imprimir, los datos técnicos plegados se incluyen completos
  window.addEventListener("beforeprint", () => document.querySelectorAll(".more-tech").forEach((d) => { if (d.dataset.was === undefined) d.dataset.was = d.open ? "1" : ""; d.open = true; }));
  window.addEventListener("afterprint", () => document.querySelectorAll(".more-tech").forEach((d) => { d.open = d.dataset.was === "1"; delete d.dataset.was; }));
  // impresión (Guardar PDF) en el idioma del informe: la página cambia de idioma mientras se imprime y después vuelve
  window.addEventListener("beforeprint", () => {
    const rl = state.lastReport && state.lastReport.language;
    if (rl && L.LANGS.includes(rl) && rl !== L.getLang()) { state.printLangRestore = L.getLang(); applyLanguage(rl, { remember: false }); }
  });
  window.addEventListener("afterprint", () => {
    if (state.printLangRestore) { const back = state.printLangRestore; state.printLangRestore = null; applyLanguage(back, { remember: false }); }
  });
  setScreen("form", { push: false, top: false });
  try { history.replaceState({ screen: "form" }, ""); } catch (e) { }
  const allowed = limitLanguages();
  const first = L.initialLang();
  L.setLang(allowed.includes(first) ? first : allowed[0]);
  setRegionNames();
  V.setLang(L.getLang());
  initVisuals();
  initFeedback();
  showResumeNote();
  applyLanguage(L.getLang(), { remember: false });
  try { $("#access-code").value = localStorage.getItem("astroinforme.code") || ""; } catch (e) { }
  $("#ui-lang").addEventListener("change", (e) => applyLanguage(e.target.value));
  $("#lang").addEventListener("change", () => { state.reportLangTouched = true; });
  $("#gender").addEventListener("change", (e) => {
    if (!state.payload) return;
    state.payload.request.address_gender = e.target.value; state.last.f.gender = e.target.value;
    $("#payload-view").value = JSON.stringify(state.payload, null, 2);
  });
  try { const zones = Intl.supportedValuesOf("timeZone"); $("#tz-list").innerHTML = zones.map((z) => `<option value="${z}">`).join(""); } catch (e) { }
  const pq = $("#place-q");
  pq.addEventListener("focus", () => { loadCities().catch(() => { }); ensureEngine().catch(() => { }); }, { once: true });
  let searchTimer = null, searchSeq = 0;
  async function doSearch() {
    const q = pq.value.trim(), box = $("#place-results"), seq = ++searchSeq;
    if (q.length < 2) { hidePlaceResults(); return; }
    if (!cities) { box.hidden = false; box.innerHTML = `<li class="empty">${esc(t("place.loading"))}</li>`; }
    try { await loadCities(); } catch (e) { box.hidden = false; box.innerHTML = `<li class="empty">${esc(t("place.fail"))}</li>`; return; }
    if (seq !== searchSeq) return; // llegó una búsqueda más nueva
    renderPlaceResults(searchCities(q).slice(0, 8));
  }
  pq.addEventListener("input", () => {
    if (state.place) { state.place = null; showPlace(); }
    clearTimeout(searchTimer); searchTimer = setTimeout(doSearch, 120);
  });
  pq.addEventListener("keydown", (e) => {
    const open = !$("#place-results").hidden && placeUI.list.length;
    if (e.key === "ArrowDown" && open) { e.preventDefault(); movePlace(1); }
    else if (e.key === "ArrowUp" && open) { e.preventDefault(); movePlace(-1); }
    else if (e.key === "Enter") { e.preventDefault(); if (open && placeUI.active >= 0) choosePlace(placeUI.list[placeUI.active]); else doSearch(); }
    else if (e.key === "Escape") hidePlaceResults();
  });
  pq.addEventListener("blur", () => setTimeout(hidePlaceResults, 150));
  $("#manual-coords-toggle").addEventListener("change", (e) => { $("#manual-coords").hidden = !e.target.checked; });
  $("#mc-apply").addEventListener("click", async () => {
    const lang = L.getLang(), lat = parseCoord($("#mc-lat").value, "lat", lang), lon = parseCoord($("#mc-lon").value, "lon", lang);
    if (lat === null || lon === null) { setStatus($("#form-error"), "bad", esc(t("err.coords"))); return; }
    let near = null;
    try { await loadCities(); near = nearestCity(lat, lon); } catch (e) { }
    state.place = { label: $("#mc-label").value.trim() || `${lat.toFixed(4)}, ${lon.toFixed(4)}`, lat, lon, zone: near ? cityZone(near) : E.zoneFor(lat, lon), source: "MANUAL" };
    $("#place-q").value = "";
    setStatus($("#form-error"), "", "");
    showPlace();
  });
  $("#tz").addEventListener("change", () => { if (state.place) state.place.zone = $("#tz").value; });
  $("#use-manual-offset").addEventListener("change", (e) => { $("#manual-offset-row").hidden = !e.target.checked; });
  const syncTime = () => { const unk = $("#no-time").checked; setTimeDisabled(unk); };
  $("#terms-ok").addEventListener("change", (e) => { if (e.target.checked) $("#terms-box").classList.remove("need"); });
  $("#wait-listen").addEventListener("click", () => {
    const audio = $("#wait-audio"), btn = $("#wait-listen");
    if (audio.paused) { audio.play().then(() => { btn.setAttribute("aria-pressed", "true"); $("#wait-listen-label").textContent = t("wait.pause"); }).catch(() => { btn.hidden = true; }); }
    else { audio.pause(); btn.setAttribute("aria-pressed", "false"); $("#wait-listen-label").textContent = t("wait.listen"); }
  });
  $("#wait-audio").addEventListener("ended", () => { $("#wait-listen").setAttribute("aria-pressed", "false"); $("#wait-listen-label").textContent = t("wait.listen"); });
  $("#wait-read").addEventListener("click", () => $("#about-report").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
  $("#no-time").addEventListener("change", (e) => { if (e.target.checked) $("#prec").value = "UNKNOWN"; else if ($("#prec").value === "UNKNOWN") $("#prec").value = "EXACT"; syncTime(); });
  $("#prec").addEventListener("change", (e) => { $("#no-time").checked = e.target.value === "UNKNOWN"; syncTime(); });
  $("#birth-form").addEventListener("submit", (e) => { e.preventDefault(); $("#ambig").hidden = true; calculate(); });
  $("#btn-copy-json").addEventListener("click", (e) => copyText(JSON.stringify(state.payload, null, 2), e.currentTarget));
  $("#btn-interp").addEventListener("click", () => callInterpreter());
  $("#btn-print").addEventListener("click", savePdf);
  $("#btn-print-2").addEventListener("click", savePdf);
  $("#btn-print-3").addEventListener("click", savePdf);
  $("#btn-booklet").addEventListener("click", (e) => savePdf(e, true));
  $("#btn-booklet-bw").addEventListener("click", (e) => savePdf(e, true, true));
  $("#btn-print-chart").addEventListener("click", printSheet);
  $("#btn-edit").addEventListener("click", () => setScreen("form"));
  // aviso al salir si hay un informe sin guardar (no aplica a la muestra)
  window.addEventListener("beforeunload", (e) => { if (state.lastReport && !state.sample && !state.pdfSaved) { e.preventDefault(); e.returnValue = ""; } });
  $("#btn-review-edit").addEventListener("click", () => setScreen("form"));
  // hora y minutos: solo dígitos; al completar la hora, el cursor pasa a los minutos
  for (const id of ["#bhour", "#bmin"]) $(id).addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, ""); });
  $("#bhour").addEventListener("input", (e) => { if (e.target.value.length === 2) $("#bmin").focus(); });
  $("#btn-to-chart").addEventListener("click", () => setScreen("chart"));
  $("#btn-back-report").addEventListener("click", () => setScreen("report"));
  $("#brand").addEventListener("click", (e) => { e.preventDefault(); setScreen("form"); });
  $("#btn-download").addEventListener("click", downloadSheet);
  $("#access-code").addEventListener("input", renderInterpretationChrome);
  $("#btn-example").addEventListener("click", loadExample);
}

function loadExample() {
  $("#fname").value = t("f.fname.ph"); $("#bdate").value = "1990-07-14"; setBirthTime("15:20"); $("#prec").value = "PM15"; $("#no-time").checked = false; setTimeDisabled(false);
  loadCities().then(() => { const c = searchCities("Hamburg")[0]; if (c) { choosePlace(c); calculate(); } });
}

init();
ensureEngine().catch(() => { });
checkService();
// demostración con varias cartas de prueba: un selector arriba del formulario
function loadDemoCase(c) {
  $("#fname").value = c.first; $("#bdate").value = c.date; setBirthTime(c.time || ""); $("#prec").value = c.precision;
  setTimeDisabled(c.precision === "UNKNOWN"); $("#no-time").checked = c.precision === "UNKNOWN";
  $("#manual-coords-toggle").checked = true; $("#manual-coords").hidden = false;
  $("#mc-lat").value = c.lat; $("#mc-lon").value = c.lon; $("#mc-label").value = c.placeLabel;
  $("#mc-apply").click();
  state.demoReports = c.reports;
  ensureEngine().then(() => calculate()).catch(() => { });
}
// intro animada del logo: la muestra (o no) un script en línea de page.html antes de que se dibuje la página.
// Con config.intro = false se quita aquí.
if (!CONFIG.intro && !new URLSearchParams(location.search).has("intro")) { const el = document.getElementById("intro"); if (el) el.remove(); }

// «Empezar con tu carta»: baja al formulario sin tocar el historial (el botón atrás del celular sigue funcionando igual)
document.querySelectorAll('.author-go a').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); const h = document.getElementById("form-start"); if (h) h.scrollIntoView({ behavior: "smooth", block: "start" }); }));

// «Quién hace AsterOrbis»: la frase sobre el pago aparece solo cuando el informe se cobra
for (const el of document.querySelectorAll(".author-paid")) el.hidden = appMode() !== "paid";

// informe de muestra («?muestra»): carta ficticia calculada aquí y un informe fijo generado por el servicio
const SAMPLE = CONFIG.sample && CONFIG.sample.file ? CONFIG.sample : null;
// el informe de muestra se ofrece solo en la venta; en el piloto con códigos se oculta (8-nov, decisión de Bárbara)
if (SAMPLE && !isPilot()) $("#sample-link-row").hidden = false;
async function loadSample() {
  const s = SAMPLE;
  $("#fname").value = s.first; $("#bdate").value = s.date; setBirthTime(s.time); $("#prec").value = s.precision;
  setTimeDisabled(false); $("#no-time").checked = false;
  $("#manual-coords-toggle").checked = true; $("#manual-coords").hidden = false;
  $("#mc-lat").value = s.lat; $("#mc-lon").value = s.lon; $("#mc-label").value = s.placeLabel;
  $("#mc-apply").click();
  if (s.gender) $("#gender").value = s.gender;
  await ensureEngine(); await calculate();
  if (!state.payload) return;
  let rep = null;
  try { rep = await fetch(s.file, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)); } catch (e) { }
  if (!rep || rep.schema !== "astroinforme.report/v1") { const st = $("#interp-status"); st.hidden = false; st.textContent = t("sample.missing"); return; }
  const audit = auditReport(rep, state.payload);
  state.lastReport = rep; state.lastAudit = audit; state.sample = true;
  renderReport(rep); renderAudit(audit);
  V.clear($("#fig-closure")); if (audit.ok) V.show($("#fig-closure"), "closure_serendipity");
  $("#sample-note").hidden = false; $("#save-now").hidden = true; $("#report-status").hidden = true;
  setScreen("report");
}
if (SAMPLE && new URLSearchParams(location.search).has("muestra")) loadSample().catch(() => { });
// regreso del checkout (modo "paid"): retoma la espera del pedido guardado en este navegador
if (serviceUrl() && !CONFIG.demo) { resumeOrderFromUrl(); resumeLinkFromUrl(); giftFromUrl().catch(() => { }); }
if (CONFIG.demo && CONFIG.demoCases) {
  const wrap = document.createElement("label"); wrap.className = "f demo-case";
  wrap.innerHTML = `<span>Carta de prueba</span><select id="demo-case">${CONFIG.demoCases.map((c, i) => `<option value="${i}">${esc(c.label)}</option>`).join("")}</select>`;
  $("#birth-form").prepend(wrap);
  $("#demo-case").addEventListener("change", (e) => loadDemoCase(CONFIG.demoCases[+e.target.value]));
  loadDemoCase(CONFIG.demoCases[0]);
} else if (CONFIG.demo && CONFIG.demoBirth) {
  const d = CONFIG.demoBirth;
  $("#fname").value = d.first; $("#bdate").value = d.date; setBirthTime(d.time); $("#prec").value = d.precision;
  $("#manual-coords-toggle").checked = true; $("#manual-coords").hidden = false;
  $("#mc-lat").value = d.lat; $("#mc-lon").value = d.lon; $("#mc-label").value = d.placeLabel;
  $("#mc-apply").click();
  ensureEngine().then(() => calculate()).catch(() => { });
}
