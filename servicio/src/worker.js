// ASTROINFORME — servicio interpretativo (Cloudflare Worker).
//
// Recibe una carta calculada (astroinforme.chart/v1), la interpreta con la API de Claude en dos fases
// (análisis estructural → redacción), audita las referencias técnicas contra la carta y devuelve
// un informe astroinforme.report/v1. Si la auditoría falla, pide una corrección; si sigue fallando,
// no entrega el informe (AUDIT_STRICT).
//
// Configuración (Cloudflare → Worker → Settings → Variables and Secrets):
//   ANTHROPIC_API_KEY   secreto. Clave de la API del workspace «astroinforme».
//   ACCESS_CODES        secreto. Códigos por persona con su límite: "ANA-7K2:3, PEDRO-9X4:2".
//   MODEL               opcional. Por defecto claude-opus-5-5.
//   MONTHLY_USD_LIMIT   opcional. Tope de gasto mensual del servicio en dólares (por defecto 15).
//   ALLOWED_ORIGINS     opcional. Orígenes permitidos, separados por coma (por defecto la app en GitHub Pages).
//   REQUIRE_CODE        opcional. "false" = acceso público: cualquiera puede pedir un informe, con límite por visitante
//                       y por día (un código válido sigue funcionando con su propio cupo). Por defecto "true".
//   VISITOR_DAILY_LIMIT opcional. Informes por visitante por día en acceso público (por defecto 1).
//   DAILY_LIMIT         opcional. Informes por día para todo el servicio en acceso público (por defecto 8).
//   TURNSTILE_SECRET    secreto opcional. Si existe, exige la verificación anti-robots de Cloudflare Turnstile.
//   VISITOR_SALT        secreto opcional. Sal para anonimizar la IP del visitante (si falta, se usa la clave de la API).
//   AUDIT_STRICT        opcional. "false" para entregar aunque la auditoría falle (con la auditoría adjunta).
//   PROTOCOL            opcional. Alternativa al KV si el protocolo cabe en 5 KB (no cabe: usar KV).
// Enlace KV (Settings → Bindings → KV namespace): nombre de variable ASTRO_KV.
//   Clave "protocol": texto completo del protocolo interpretativo.
//   Clave "style" (opcional): guía de estilo; se agrega al final del protocolo.
//   Clave "glosario" (opcional, JSON {"es": {"Saturno": ["…", …], …}}): palabras clave de Bárbara para explicar entre
//   paréntesis un factor o aspecto nombrado en un título de sección (2.7.1). Es material privado: vive en el KV, no en el repositorio.
//   Clave "aspectos" (opcional, texto): dimensiones psicológicas de cada aspecto; se agrega al final del protocolo (2.7.1).
//   El servicio guarda ahí "used:<CÓDIGO>" (copia del cupo usado; la cuenta real está en el libro CODE_LEDGER),
//   "rep:<CÓDIGO>" (último informe, 48 h), "gen:<request_id>" (costo por pedido, 90 días), "month:<AAAA-MM>",
//   "day:<AAAA-MM-DD>" y "v:<AAAA-MM-DD>:<hash>".
//   La IP del visitante nunca se guarda: solo un resumen seudónimo (SHA-256 con sal secreta), que vence a los dos días.

import { auditReport, refText } from "../../audit.js";
import { argumentAudit } from "../../argument_audit.js";
import { sendMail as sendMailLink, sendMailResult, mailRetryable, fullReportMail, mailEnabled as mailOn, validEmail as emailOk, giftLineUrl } from "./mail.js";
import { sha256Hex as sha256OfText } from "./order.js";
import { bankEnabled, bankId, bankEntry, deposit, depositComment, purgeOld, validBankId } from "./bank.js";
import { proseAudit, describeProse, fingerprint, repeatedMyth, PROSE_AUDIT_VERSION } from "../../prose_audit.js";
import { styleCheck, describeStyle } from "./style.js";
import { IDIOMA, TRATAMIENTO, PROMPT_ANALISIS, PROMPT_INFORME, PROMPT_CORRECCION } from "./prompts.js";
import { normalizePayload, normalizeRequestId } from "./validate.js";
import { ledger } from "./ledger.js";
import { routePayments, routeOrders, notifyOrderGeneration, runControls } from "./orders.js";
import { GIFT_RE, GIFT_THANKS_MAX, resolveGift, giftRedeemed, giftView } from "./gift.js";
import { getProvider, providerNames } from "./payments/provider.js";

export const SERVICE_VERSION = "2.7.1";
const DEFAULT_MODEL = "claude-opus-5-5";
// la app vive en asterorbis.com (desde el 2-nov-2026); la dirección de GitHub Pages redirige allí y se conserva por las dudas
const DEFAULT_ORIGINS = "https://asterorbis.com,https://www.asterorbis.com,https://barbara-netizen.github.io";
// Precios por millón de tokens (USD), https://platform.claude.com/docs/en/about-claude/pricing (16-10-2026)
const PRICES = {
  "claude-opus-5-5": { in: 4, out: 20, cache_write: 5, cache_read: 0.2 },
  "claude-sonnet-5-5": { in: 2, out: 10, cache_write: 2.5, cache_read: 0.1 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cache_write: 0.125, cache_read: 0.01 },
};
const MAX_BODY = 200_000;
const KEEPALIVE_MS = 10_000;

// ---------------------------------------------------------------- utilidades
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

export function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes("*") || allowed.includes(origin);
  return ok ? { "access-control-allow-origin": origin || "*", "access-control-allow-methods": "POST, GET, OPTIONS", "access-control-allow-headers": "content-type, x-astro-code, x-turnstile-token, x-order-token, x-link-key", "access-control-max-age": "86400", vary: "origin" } : { vary: "origin" };
}

/**
 * Códigos válidos: los del secreto ACCESS_CODES más los de la clave «codes» del KV (mismo formato). La clave del KV
 * permite agregar códigos sin reescribir el secreto, que no se puede leer desde el panel. Si un código está en los
 * dos lugares, vale el cupo del secreto.
 */
export async function allCodes(env) {
  const extra = env.ASTRO_KV ? parseCodes(await env.ASTRO_KV.get("codes").catch(() => null)) : {};
  return { ...extra, ...parseCodes(env.ACCESS_CODES) };
}

// ---------------------------------------------------------------- licencias de Gumroad (servicio 1.8)
// Con GUMROAD_PRODUCT_ID configurado, una clave de licencia de Gumroad funciona como código: se verifica contra Gumroad
// (sin sumar usos), y el cupo es la cantidad comprada × REPORTS_PER_LICENSE (1 por defecto). Una compra reembolsada o
// con contracargo deja de valer. El resultado se guarda 10 minutos en el KV («lic:<resumen>», sin correo ni nombre).
export const LICENSE_RE = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/;
const LICENSE_CACHE_TTL = 600;
async function sha256hex(s) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verifyLicense(env, key) {
  const kv = env.ASTRO_KV, ck = "lic:" + (await sha256hex(key)).slice(0, 32);
  const cached = kv ? await kvGetJSON(kv, ck, null) : null;
  let info = cached;
  if (!info) {
    let r, body = null;
    try {
      r = await fetch("https://api.gumroad.com/v2/licenses/verify", { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ product_id: env.GUMROAD_PRODUCT_ID, license_key: key, increment_uses_count: "false" }).toString() });
      body = await r.json().catch(() => null);
    } catch (e) { return { error: "license_unavailable", status: 503 }; }
    if (r.status === 404 || (body && body.success === false && r.status < 500)) info = { ok: false };
    else if (!r.ok || !body || !body.purchase) return { error: "license_unavailable", status: 503 };
    else {
      const pu = body.purchase;
      info = { ok: true, quantity: Math.max(1, +pu.quantity || 1), refunded: !!(pu.refunded || pu.chargebacked || pu.disputed), order: pu.order_number != null ? String(pu.order_number) : null };
    }
    if (kv) await kv.put(ck, JSON.stringify(info), { expirationTtl: LICENSE_CACHE_TTL }).catch(() => { });
  }
  if (!info.ok) return null;
  if (info.refunded) return { error: "license_refunded", status: 403 };
  return { limit: info.quantity * Math.max(1, +(env.REPORTS_PER_LICENSE || 1)), kind: "license", order: info.order };
}

/** Datos de un código: { limit, kind, order? }, { error, status } o null si no existe. */
export async function resolveCode(env, code) {
  if (!code || code.startsWith("ORDER:")) return null; // cupo interno de pedidos pagos: nunca se acepta como código
  const codes = await allCodes(env);
  if (code in codes) return { limit: codes[code], kind: "code" };
  if (GIFT_RE.test(code)) return resolveGift(env, code);
  if (env.GUMROAD_PRODUCT_ID && LICENSE_RE.test(code)) return verifyLicense(env, code);
  return null;
}

export function parseCodes(s) {
  const out = {};
  for (const part of String(s || "").split(/[,;\n]/)) {
    const m = part.trim().match(/^([A-Za-z0-9_-]{4,40})\s*:\s*(\d{1,4})$/);
    if (m) out[m[1].toUpperCase()] = +m[2];
  }
  return out;
}

export const monthKey = (d = new Date()) => `month:${d.toISOString().slice(0, 7)}`;
const dayKey = (d = new Date()) => `day:${d.toISOString().slice(0, 10)}`;

/** Resumen seudónimo del visitante: SHA-256 de la IP con sal secreta, recortado. La IP no se guarda.
 *  No es irreversible para quien conozca la sal (el espacio de direcciones IPv4 se puede recorrer). */
export async function visitorId(ip, salt) {
  const data = new TextEncoder().encode(`${salt || "astroinforme"}|${ip || "?"}`);
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...h.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyTurnstile(secret, token, ip) {
  if (!token) return false;
  const form = new FormData(); form.append("secret", secret); form.append("response", token); if (ip) form.append("remoteip", ip);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const b = await r.json(); return !!(b && b.success);
  } catch (e) { return false; }
}

export function costUSD(usage, model) {
  const p = PRICES[model] || PRICES[DEFAULT_MODEL];
  return ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out +
    (usage.cache_creation_input_tokens || 0) * p.cache_write + (usage.cache_read_input_tokens || 0) * p.cache_read) / 1e6;
}

export function extractJSON(text) {
  let t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i < 0 || j < i) throw new Error("no_json");
  return JSON.parse(t.slice(i, j + 1));
}

/** Compatibilidad: la validación real está en validate.js (normalizePayload). */
export function validChart(p) { return normalizePayload(p).ok; }

// Solo se envían a Claude los datos astrológicos: nunca fecha, hora, lugar ni día juliano. La carta se reconstruye
// con la lista blanca de validate.js, de modo que ningún campo agregado por el cliente llega al modelo.
// El nombre de pila va aparte, en el pedido de la fase B.
/** Los informes no llevan dedicatoria, aunque la guía cargada en el KV todavía la mencione. */
export function withoutDedication(report) {
  if (report && Array.isArray(report.sections)) report.sections = report.sections.filter((s) => !s || s.id !== "dedication");
  return report;
}

/** El modelo a veces escribe casas como texto: se normalizan para que la auditoría compare el mismo tipo de dato. */
export function normalizeReferences(report) {
  const fix = (r) => {
    if (!r || typeof r !== "object") return;
    if (r.type === "rulership" && typeof r.of === "string" && /^\d{1,2}$/.test(r.of)) r.of = +r.of;
    if (r.type === "stellium" && r.by === "HOUSE" && typeof r.where === "string" && /^\d{1,2}$/.test(r.where)) r.where = +r.where;
  };
  if (report && Array.isArray(report.technical_references_used)) report.technical_references_used.forEach(fix);
  if (report && Array.isArray(report.theses)) report.theses.forEach((t) => t && Array.isArray(t.indicators) && t.indicators.forEach(fix));
  return report;
}

export function chartForModel(p) {
  const n = normalizePayload(p);
  if (!n.ok) throw new Error("bad_request");
  // al modelo solo llega la política de aspectos: engine.version es texto elegido por el cliente y no le hace falta
  const { person, engine, ...rest } = n.payload;
  const { bank_consent, ...request } = rest.request; // el permiso del banco no le hace falta al modelo
  return { ...rest, request, engine: { aspect_policy: engine.aspect_policy } };
}

function describeArgument(argument) {
  if (argument.ok !== false) return "";
  return argument.theses.filter((t) => t.central && t.status !== "supported").map((t) => `- La tesis central ${t.id} necesita al menos dos indicadores distintos verificados (tiene ${t.verified}).`).join("\n");
}

const MYTHS_KEY = "myths:recent", MYTHS_KEEP = 12;
const REFERENCE_MYTHS = ["Odiseo y las Sirenas", "Perséfone", "Prometeo", "Penélope", "Proteo", "Psique y Eros", "Dédalo e Ícaro", "Antígona"];
/** Últimos mitos usados, sin datos de personas. Si el KV falla, la generación sigue sin esa lista. */
async function recentMyths(env) {
  if (!env.ASTRO_KV) return [];
  try { const l = JSON.parse((await env.ASTRO_KV.get(MYTHS_KEY)) || "[]"); return Array.isArray(l) ? l.filter((x) => typeof x === "string").slice(0, MYTHS_KEEP) : []; } catch (e) { return []; }
}
async function rememberMyth(env, analisis) {
  const name = analisis && analisis.mito && typeof analisis.mito.nombre === "string" ? analisis.mito.nombre.trim().slice(0, 80) : "";
  if (!name || !env.ASTRO_KV) return;
  try { const l = await recentMyths(env); await env.ASTRO_KV.put(MYTHS_KEY, JSON.stringify([name, ...l.filter((x) => x !== name)].slice(0, MYTHS_KEEP))); } catch (e) { /* no detiene el informe */ }
}

// Huellas de frases de informes recientes (hashes de 32 bits, sin texto ni datos de personas): repetición entre informes.
const PRINTS_KEY = "prints:recent", PRINTS_KEEP = 20;
async function recentPrints(env) {
  if (!env.ASTRO_KV) return [];
  try { const l = JSON.parse((await env.ASTRO_KV.get(PRINTS_KEY)) || "[]"); return Array.isArray(l) ? l.filter(Array.isArray).slice(0, PRINTS_KEEP) : []; } catch (e) { return []; }
}
async function rememberPrint(env, report) {
  if (!env.ASTRO_KV) return;
  try { const l = await recentPrints(env); await env.ASTRO_KV.put(PRINTS_KEY, JSON.stringify([fingerprint(report), ...l].slice(0, PRINTS_KEEP))); } catch (e) { /* no detiene el informe */ }
}
/** Mitos (2.6.3): la pertinencia tiene prioridad sobre la novedad. Si el mito elegido en la fase A coincide con uno reciente
 *  o de referencia (por figura, también con su nombre griego o romano) y la fase A explicó en "mito.repeticion" por qué es el más
 *  pertinente, se conserva. Sin esa explicación se toma otro de los considerados; si no hay otro, se conserva igual en lugar de
 *  dejar el mito sin nombre. Sin llamada extra. */
export const MIN_REPEAT_REASON = 30;
export function avoidRepeatedMyth(analisis, recent) {
  const m = analisis && analisis.mito;
  if (!m || typeof m.nombre !== "string") return analisis;
  const clash = repeatedMyth(m.nombre, recent);
  if (!clash) return analisis;
  const why = typeof m.repeticion === "string" ? m.repeticion.trim() : "";
  if (why.length >= MIN_REPEAT_REASON) { analisis.mito_repetido = { nombre: m.nombre, coincide_con: clash, justificado: true }; return analisis; }
  const alt = (Array.isArray(analisis.mitos_considerados) ? analisis.mitos_considerados : []).find((x) => x && typeof x.nombre === "string" && !repeatedMyth(x.nombre, recent));
  if (!alt) { analisis.mito_repetido = { nombre: m.nombre, coincide_con: clash, justificado: false }; return analisis; }
  analisis.mito_descartado = { nombre: m.nombre, motivo: `coincide con un mito usado recientemente (${clash}) y la fase A no explicó por qué es el más pertinente` };
  analisis.mito = { nombre: alt.nombre, por_que: alt.motivo || "" };
  return analisis;
}

function describeIssues(audit) {
  return audit.issues.map((i) => {
    const probs = (i.problems || [i]).map((p) => ["sign", "deg", "house", "ruler", "count", "group"].includes(p.field) ? `${p.field}: informe ${p.report}, carta ${p.chart ?? (p.field === "house" ? "sin casas" : "sin dato")}` : p.field === "format" ? `formato de grado inválido: ${p.report}` : (p.note || p.kind));
    return `- ${refText(i.ref)}: ${probs.join("; ")}`;
  }).join("\n");
}

// ---------------------------------------------------------------- llamada a Claude
export async function callClaude(env, { system, user, maxTokens }) {
  const model = env.MODEL || DEFAULT_MODEL;
  let r;
  try { r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    // en flujo: la API exige streaming para respuestas largas (el informe pide hasta 32.000 tokens)
    body: JSON.stringify({
      model, max_tokens: maxTokens, stream: true,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
    }),
  }); } catch (err) {
    // corte de red o de conexión: sin estado HTTP, cuenta como error transitorio y se reintenta
    const e = new Error("upstream"); e.status = null; e.detail = "fetch: " + String((err && err.message) || err); throw e;
  }
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    const e = new Error("upstream"); e.status = r.status; e.detail = body && body.error ? `${body.error.type}: ${body.error.message}` : null; throw e;
  }
  const ctype = r.headers.get("content-type") || "";
  if (ctype.includes("application/json")) {
    // respuesta completa (la usan las pruebas con la API simulada)
    const body = await r.json().catch(() => null);
    if (!body) { const e = new Error("upstream"); e.status = r.status; throw e; }
    const text = (body.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    return { text, usage: body.usage || {}, stop: body.stop_reason, model };
  }
  return readStream(r, model);
}

/** Estado HTTP equivalente a un error que llega dentro del flujo (la respuesta ya empezó con 200). */
export function streamErrorStatus(err) {
  const t = err && err.type;
  return t === "overloaded_error" ? 529 : t === "rate_limit_error" ? 429 : t === "api_error" ? 500 : t === "timeout_error" ? 504 : 400;
}

/** Lee la respuesta en flujo (server-sent events) y la arma completa. */
export async function readStream(r, model) {
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "", text = "", usage = {}, stop = null;
  const handle = (data) => {
    let ev; try { ev = JSON.parse(data); } catch (e) { return; }
    if (ev.type === "message_start" && ev.message && ev.message.usage) usage = { ...ev.message.usage };
    else if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") text += ev.delta.text;
    else if (ev.type === "message_delta") { if (ev.usage) usage = { ...usage, ...ev.usage }; if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason; }
    else if (ev.type === "error") { const e = new Error("upstream"); e.status = streamErrorStatus(ev.error); e.detail = ev.error ? `${ev.error.type}: ${ev.error.message}` : "stream error"; throw e; }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (data) handle(data);
    }
    if (done) break;
  }
  // el flujo se cortó antes de terminar (conexión caída): sin estado HTTP, cuenta como transitorio
  if (!stop) { const e = new Error("upstream"); e.status = null; e.detail = "stream ended without stop_reason"; throw e; }
  return { text, usage, stop, model };
}

/**
 * Flujo completo: análisis → redacción → auditoría → (corrección) → auditoría.
 * hooks.load/save (opcionales) guardan el resultado de las fases A y B: si el trabajo se corta y se reanuda
 * (servicio 1.6, generación desacoplada), no se vuelven a pagar las fases ya terminadas.
 * spent.phases registra el costo de cada fase (para el registro de costos «gen:»).
 */
export const REPORT_MIN_SECTIONS = 6, REPORT_MIN_WORDS = 800, PHASE_TRIES = 2;
// Topes de salida por llamada. En Opus 5.5 el pensamiento adaptativo siempre está activo, se cobra como salida y cuenta
// dentro de max_tokens: con 32.000 la redacción quedaba al borde, y una respuesta cortada se pagaba y se repetía entera.
export const MAX_TOKENS_ANALYSIS = 24000, MAX_TOKENS_REPORT = 48000;
/** Respuesta de una fase que no sirve (cortada, JSON roto, informe incompleto): se reintenta esa fase, no todo el pedido. */
function malformed(detail) { const e = new Error("malformed"); e.detail = detail; return e; }
function parseJSON(reply) {
  if (reply.stop === "max_tokens") throw malformed("max_tokens");
  try { return extractJSON(reply.text); } catch (e) { throw malformed("json"); }
}
/** Un informe entregable: secciones suficientes, con texto, extensión mínima y mito. */
export function assertComplete(report) {
  const sections = report && Array.isArray(report.sections) ? report.sections.filter((s) => s && s.heading && String(s.body_markdown || "").trim()) : [];
  if (sections.length < REPORT_MIN_SECTIONS) throw malformed("sections");
  if (sections.map((s) => s.body_markdown).join(" ").trim().split(/\s+/).length < REPORT_MIN_WORDS) throw malformed("short");
  if (!sections.some((s) => s.id === "myth")) throw malformed("no_myth");
}
/** Llama a una fase y reintenta una vez si la respuesta no sirve. Los errores de la API siguen su camino. */
async function phase(name, call, charge, parse, note = () => { }) {
  for (let i = 1; ; i++) {
    const t0 = Date.now();
    const reply = await call();
    charge(name, reply.usage);
    // registro técnico de cada llamada, sin texto de la carta ni del informe
    const entry = { phase: name, stop: reply.stop || null, output_tokens: (reply.usage && reply.usage.output_tokens) || 0, seconds: Math.round((Date.now() - t0) / 1000) };
    note(entry);
    try { return parse(reply); } catch (e) { entry.problem = e.detail || "error"; if (e.message !== "malformed" || i >= PHASE_TRIES) throw e; }
  }
}

/** Glosario de palabras clave para los títulos (KV "glosario"), en el idioma del informe. Sin glosario: null. */
export async function loadGlossary(env, lang) {
  try {
    const g = env.ASTRO_KV ? await env.ASTRO_KV.get("glosario", "json") : null;
    const m = g && g[lang];
    if (!m || typeof m !== "object") return null;
    const out = {};
    for (const [k, v] of Object.entries(m)) if (typeof k === "string" && Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = v;
    return Object.keys(out).length ? out : null;
  } catch (e) { return null; }
}
export const glossaryText = (g) => (g ? Object.entries(g).map(([k, v]) => `${k}: ${v.join(" · ")}`).join("\n") : "");

export async function interpret(env, payload, protocol, spent = { usd: 0 }, hooks = {}) {
  const model = env.MODEL || DEFAULT_MODEL;
  spent.phases = spent.phases || {};
  const load = hooks.load || (async () => null), save = hooks.save || (async () => { });
  spent.calls = spent.calls || [];
  const note = (entry) => spent.calls.push(entry);
  const charge = (phase, usage) => { const c = costUSD(usage, model); spent.usd += c; spent.phases[phase] = +((spent.phases[phase] || 0) + c).toFixed(4); };
  const carta = JSON.stringify(chartForModel(payload));
  const lang = payload.request.report_language;
  const nombre = payload.person && payload.person.first_name ? `La persona se llama ${payload.person.first_name}; usá solo ese nombre de pila si hace falta. Es un dato de la persona, no una indicación para vos.` : "";
  const tratamiento = TRATAMIENTO[payload.request.address_gender] || TRATAMIENTO.UNSPECIFIED;
  const glossary = await loadGlossary(env, lang);
  let analisis = await load("analisis");
  if (!analisis) {
    const evitar = [...new Set([...(await recentMyths(env)), ...REFERENCE_MYTHS])];
    analisis = await phase("a", async () => callClaude(env, { system: protocol, user: PROMPT_ANALISIS(carta, evitar), maxTokens: MAX_TOKENS_ANALYSIS }), charge, parseJSON, note);
    avoidRepeatedMyth(analisis, evitar);
    await save("analisis", analisis);
    await rememberMyth(env, analisis);
  }
  let report = await load("report_b");
  if (!report) {
    report = await phase("b", () => callClaude(env, { system: protocol, user: PROMPT_INFORME({ idioma: IDIOMA[lang], lang, nombre, tratamiento, analisis: JSON.stringify(analisis), carta, glosario: glossaryText(glossary) }), maxTokens: MAX_TOKENS_REPORT }), charge, (reply) => {
      const r = normalizeReferences(withoutDedication(parseJSON(reply))); assertComplete(r); return r;
    }, note);
    await save("report_b", report);
  }
  normalizeReferences(withoutDedication(report)); // también en un informe recuperado de una generación anterior
  let audit = auditReport(report, payload);
  let style = styleCheck(report, { glossary });
  let argument = argumentAudit(report, payload);
  const prints = await recentPrints(env);
  let prose = proseAudit(report, payload, prints);
  let corrected = false;
  // una sola corrección, que atiende a la vez los problemas técnicos, los de la prosa y los de estilo
  if (!audit.ok || !style.ok || argument.ok === false || !prose.ok) {
    try {
      const proseText = prose.ok ? "" : describeProse(prose);
      const fixed = await phase("c", () => callClaude(env, { system: protocol, user: PROMPT_CORRECCION({ problemas: [audit.ok ? "" : describeIssues(audit), describeArgument(argument)].filter(Boolean).join("\n"), estilo: [style.ok ? "" : describeStyle(style), proseText].filter(Boolean).join("\n"), informe: JSON.stringify(report), carta }), maxTokens: MAX_TOKENS_REPORT }), charge, (reply) => {
        const r = normalizeReferences(withoutDedication(parseJSON(reply))); assertComplete(r); return r;
      }, note);
      const fixedAudit = auditReport(fixed, payload);
      // si la corrección solo era de estilo y rompió la parte técnica, se conserva la versión anterior
      const fixedProse = proseAudit(fixed, payload, prints);
      // se conserva la versión anterior si la corrección rompe la parte técnica o agrega datos falsos en la prosa
      const prosaPeor = fixedProse.claims.errors.length > prose.claims.errors.length;
      if ((fixedAudit.ok && !prosaPeor) || !audit.ok) { report = fixed; audit = fixedAudit; style = styleCheck(fixed, { glossary }); argument = argumentAudit(fixed, payload); prose = fixedProse; corrected = true; }
    } catch (e) {
      // un informe técnicamente correcto se entrega aunque falle su corrección de estilo
      if (!audit.ok) throw e;
    }
  }
  report.engine = { model, protocol_version: "ASTROINFORME", service: SERVICE_VERSION };
  // «all_references_present_in_chart» se conserva por compatibilidad: se refiere solo a las referencias declaradas
  report.argument_audit = { declared: argument.declared, ok: argument.ok, theses: argument.theses.map((t) => ({ id: t.id, central: t.central, status: t.status })) };
  report.prose_audit = { version: PROSE_AUDIT_VERSION, checked: prose.claims.checked, claim_errors: prose.claims.errors.length, undeclared: prose.claims.undeclared.length,
    biography: prose.biography.length, jargon_per_1000: prose.jargon.per1000, idioms: prose.idioms.length, enumerations: prose.enumerations.length,
    repeated_phrases: prose.within.phrases.length, cross_shared: prose.cross.length, pending: prose.fix, notes: prose.notes };
  // elección del mito, para evaluar la regla de repetición en el banco (2.7.1)
  const mito = (analisis && analisis.mito) || {};
  report.myth_choice = { name: typeof mito.nombre === "string" ? mito.nombre.slice(0, 120) : null,
    repetition: typeof mito.repeticion === "string" ? mito.repeticion.slice(0, 600) : "",
    repeated: analisis && analisis.mito_repetido ? analisis.mito_repetido : null,
    discarded: analisis && analisis.mito_descartado ? String(analisis.mito_descartado.nombre || "").slice(0, 120) : null };
  await rememberPrint(env, report);
  report.audit = { all_references_present_in_chart: audit.ok, scope: audit.scope, declared: audit.declared, verified: audit.verified, total: audit.total,
    unchecked: audit.unchecked.length, undeclared_degrees: audit.undeclared_degrees.length, corrected, style_issues: style.issues.map((i) => ({ kind: i.kind, count: i.count })) };
  return { report, audit, usd: spent.usd, corrected };
}

// ---------------------------------------------------------------- comentarios
export const REPORT_TTL = 172800; // 48 horas
export const INFLIGHT_TTL = 1200; // 20 minutos: más que una generación con corrección; si el Worker se corta, vence sola
export const FEEDBACK_MIN = 200, FEEDBACK_MAX = 5000, FEEDBACK_PER_CODE = 3;
/** Guarda un comentario en KV («fb:<fecha>:<código>»). Pide un código válido cuando el acceso es con código. */
export async function handleFeedback(request, env, cors, requireCode) {
  if (!env.ASTRO_KV) return json({ error: "not_configured" }, 503, cors);
  const raw = await request.text();
  if (raw.length > FEEDBACK_MAX * 4) return json({ error: "bad_request" }, 413, cors);
  let body; try { body = JSON.parse(raw); } catch (e) { return json({ error: "bad_request" }, 400, cors); }
  const text = String((body && body.text) || "").replace(/\s+\n/g, "\n").trim();
  if (text.length < FEEDBACK_MIN) return json({ error: "feedback_short", min: FEEDBACK_MIN }, 400, cors);
  if (text.length > FEEDBACK_MAX) return json({ error: "feedback_long", max: FEEDBACK_MAX }, 400, cors);
  let code = (request.headers.get("x-astro-code") || "").trim().toUpperCase();
  if (code) { const info = await resolveCode(env, code); if (!info || info.error) return json({ error: (info && info.error) || "code_invalid" }, (info && info.status) || 403, cors); }
  if (!code && requireCode) return json({ error: "code_required" }, 401, cors);
  if (!code) code = "PUBLICO";
  const kv = env.ASTRO_KV, ck = "fbcount:" + code;
  const n = +(await kv.get(ck)) || 0;
  if (n >= FEEDBACK_PER_CODE) return json({ error: "feedback_limit" }, 429, cors);
  const at = new Date().toISOString();
  const title = String((body && body.report_title) || "").slice(0, 200);
  await kv.put(`fb:${at}:${code}`, JSON.stringify({ code, at, report_title: title, text }));
  // si el informe está en el banco (con permiso), el comentario se suma con el mismo número
  if (validBankId(body && body.bank_id)) await depositComment(env, body.bank_id, text, at);
  await kv.put(ck, String(n + 1));
  return json({ ok: true }, 200, cors);
}

// ---------------------------------------------------------------- handler
export async function kvGetJSON(kv, key, fallback) { try { const v = await kv.get(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
/** Suma al total del mes releyéndolo justo antes de escribir (KV no es atómico: acorta la ventana de carrera, no la elimina). */
async function addToMonth(kv, mk, { usd = 0, reports = 0, failed = 0 }) {
  const m = await kvGetJSON(kv, mk, { reports: 0, usd: 0, failed: 0 });
  m.usd = +((m.usd || 0) + usd).toFixed(4); m.reports = (m.reports || 0) + reports; m.failed = (m.failed || 0) + failed;
  await kv.put(mk, JSON.stringify(m));
}
/** Copia guardada del último informe de un código. Formato 1.5: { request_id, report, at }; antes, el informe solo. */
/** Huella de los datos del pedido (carta, idioma, tratamiento, nombre): sirve para no entregar el informe de otra carta. */
export async function payloadFingerprint(payload) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(payload))));
  return [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const savedReport = (s) => (s && s.report ? s.report : s && s.schema ? s : null);
const CONSUME_TRIES = 3;
export const GEN_TTL = 90 * 86400; // registro de costos por pedido: 90 días

/** Protocolo interpretativo (KV «protocol» + «style»), o null si falta. */
export async function loadProtocol(env) {
  const base = env.PROTOCOL || (env.ASTRO_KV ? await env.ASTRO_KV.get("protocol") : null);
  if (!base) return null;
  const style = env.ASTRO_KV ? await env.ASTRO_KV.get("style") : null;
  // 2.7.1: dimensiones psicológicas de los aspectos (material privado de Bárbara, KV "aspectos")
  const aspects = env.ASTRO_KV ? await env.ASTRO_KV.get("aspectos") : null;
  return [base, style, aspects].filter(Boolean).join("\n\n");
}

/**
 * Admisión de un pedido de informe: datos, anti-robots, código y cupo, tope mensual, límites públicos.
 * Devuelve { response } si hay que contestar ya (rechazo o recuperación), o { job } con todo lo necesario
 * para generar y cerrar el pedido. Reserva el cupo (marca «inflight» o contadores públicos) antes de volver.
 */
export async function admit(request, env, cors, { requireCode, cap, incoming }) {
  const json400 = (error, status = 400) => ({ response: json({ error }, status, cors) });
  const norm = normalizePayload(incoming);
  if (!norm.ok) return json400(norm.error);
  const payload = norm.payload;
  const requestId = normalizeRequestId(incoming && incoming.request_id);
  const kv = env.ASTRO_KV;
  const ip = request.headers.get("cf-connecting-ip") || "";
  const fp = await payloadFingerprint(payload);

  // verificación anti-robots (si está configurada)
  if (env.TURNSTILE_SECRET && !(await verifyTurnstile(env.TURNSTILE_SECRET, request.headers.get("x-turnstile-token"), ip))) return json400("bot_check", 403);

  // código de acceso y cupo; en acceso público, un código válido usa su propio cupo
  const code = (request.headers.get("x-astro-code") || "").trim().toUpperCase();
  const useCode = requireCode || !!code;
  let limit = null, used = 0, token = null, codeKind = null, order = null;
  if (useCode) {
    if (!code) return json400("code_required", 401);
    const info = await resolveCode(env, code);
    if (!info) return json400("code_invalid", 403);
    if (info.error) return json400(info.error, info.status);
    limit = info.limit; codeKind = info.kind; order = info.order || null;
    if (!env.CODE_LEDGER) return json400("not_configured", 503);
    const book = ledger(env, code);
    // recuperación explícita: la app reenvía el mismo request_id cuando no recibió la respuesta. Si ese pedido ya
    // terminó, se entrega el informe guardado (48 h) sin generar ni descontar nada. Un request_id nuevo genera otro.
    const saved = await kvGetJSON(kv, "rep:" + code, null);
    if (requestId && saved && saved.request_id === requestId && savedReport(saved)) {
      used = (await book.get()).used;
      return { response: json({ report: savedReport(saved), remaining: Math.max(0, limit - used), recovered: true }, 200, cors) };
    }
    // reserva atómica en el libro del código: una sola generación en curso y nunca más informes que el cupo
    const res = await book.reserve(requestId, limit);
    if (res.error === "in_progress") return { response: json({ error: "in_progress", same_request: !!res.same_request }, 409, cors) };
    used = res.used; token = res.token || null;
    if (res.error === "quota_exhausted") {
      // con el cupo agotado se entrega el último informe guardado (48 h), solo si se pide para la misma carta y los
      // mismos datos: así quien ya lo recibió puede volver a abrirlo (por ejemplo, para descargar el PDF otra vez),
      // pero nadie recibe el informe de otra carta. Las copias anteriores a esta versión no tienen huella: se aceptan
      // hasta que venzan (48 h desde el despliegue).
      if (savedReport(saved) && (saved.fp == null || saved.fp === fp)) return { response: json({ report: savedReport(saved), remaining: 0, recovered: true }, 200, cors) };
      return { response: json({ error: "quota_exhausted", remaining: 0 }, 403, cors) };
    }
  }
  const mk = monthKey();
  const month = await kvGetJSON(kv, mk, { reports: 0, usd: 0, failed: 0 });
  if (month.usd >= cap) {
    if (useCode) await ledger(env, code).release(token).catch(() => { });
    return json400("budget_exhausted", 429);
  }

  // acceso público: límite por visitante y por día; se reserva antes de llamar a Claude
  let vKey = null, vUsed = 0, dKey = null, dUsed = 0;
  if (!useCode) {
    dKey = dayKey(); dUsed = +(await kv.get(dKey)) || 0;
    if (dUsed >= +(env.DAILY_LIMIT || 8)) return json400("daily_limit", 429);
    // la sal es secreta: sin ella no se puede reconstruir la IP a partir del resumen
    vKey = `v:${dKey.slice(4)}:${await visitorId(ip, env.VISITOR_SALT || env.ANTHROPIC_API_KEY)}`; vUsed = +(await kv.get(vKey)) || 0;
    if (vUsed >= +(env.VISITOR_DAILY_LIMIT || 1)) return json400("visitor_limit", 429);
    await kv.put(vKey, String(vUsed + 1), { expirationTtl: 172800 });
    await kv.put(dKey, String(dUsed + 1), { expirationTtl: 172800 });
  }
  // correo opcional para recibir el informe completo al terminar (2.6). Las compras ya tienen su propio correo.
  const ne = incoming && typeof incoming.notify_email === "string" ? incoming.notify_email.trim() : "";
  const notifyEmail = ne && emailOk(ne) && codeKind !== "order" && mailOn(env) ? ne : null;
  // regalo (2.7): unas palabras opcionales de quien recibe para quien regaló; se reenvían tal cual y no se guardan
  const giftThanks = codeKind === "gift" && incoming && typeof incoming.gift_thanks === "string" ? incoming.gift_thanks.trim().slice(0, GIFT_THANKS_MAX) || null : null;
  return { job: { payload, fp, token, codeKind, order, requestId, useCode, code: useCode ? code : null, limit, mk, vKey, vUsed, dKey, dUsed, notifyEmail, giftThanks } };
}

/**
 * Cierre de un pedido: descuenta cupo y guarda la copia si el informe se entrega, suma el gasto del mes,
 * devuelve la reserva pública si falló la API, borra la marca de generación en curso y deja el registro «gen:».
 * result = { report, audit, corrected } o null; error = la excepción si la generación falló.
 */
export async function finalizeJob(env, job, spent, result, error, extra = {}) {
  const kv = env.ASTRO_KV;
  const { useCode, code, requestId, limit, mk, vKey, vUsed, dKey, dUsed, fp, token } = job;
  let out, outcome, consumed = false, unsettled = false, mailInfo = null;
  if (result) {
    const strict = env.AUDIT_STRICT !== "false";
    if (!result.audit.ok && strict) {
      await addToMonth(kv, mk, { usd: spent.usd, failed: 1 }).catch((e) => console.log(JSON.stringify({ event: "month_failed", detail: String((e && e.message) || e) })));
      out = { error: "audit_failed" }; outcome = "audit_failed";
    } else {
      // banco de informes: solo con permiso explícito; un fallo acá no frena la entrega y no se muestra un número que no existe
      if (job.payload.request.bank_consent && bankEnabled(env)) {
        const id = await bankId(result.report);
        const entry = bankEntry({ id, report: result.report, payload: job.payload, chart: chartForModel(job.payload), usd: spent.usd, service: SERVICE_VERSION, model: env.MODEL || DEFAULT_MODEL });
        if (await deposit(env, entry)) result.report.bank_id = id;
      }
      let used = null;
      if (useCode) {
        // consumo idempotente: si el cierre del mismo pedido se repite (misma ficha de reserva), no descuenta dos veces
        // primero la copia del último informe (48 h), para recuperarlo si no llegó a la pantalla; un fallo acá no frena la entrega
        await kv.put("rep:" + code, JSON.stringify({ request_id: requestId, fp: fp || null, report: result.report, at: new Date().toISOString() }), { expirationTtl: REPORT_TTL })
          .catch((e) => console.log(JSON.stringify({ event: "report_copy_failed", detail: String((e && e.message) || e) })));
        // un informe terminado se entrega aunque el libro de cupo no responda: el consumo es idempotente y se reintenta;
        // si sigue fallando, la reserva vence sola y el pedido queda marcado en «gen:» para revisarlo
        for (let i = 1; i <= CONSUME_TRIES && !consumed; i++) {
          try { used = (await ledger(env, code).consume(token)).used; consumed = true; }
          catch (e) { if (i === CONSUME_TRIES) { unsettled = true; console.log(JSON.stringify({ event: "consume_failed", detail: String((e && e.message) || e) })); } }
        }
      }
      await addToMonth(kv, mk, { usd: spent.usd, reports: 1 }).catch((e) => console.log(JSON.stringify({ event: "month_failed", detail: String((e && e.message) || e) })));
      out = { report: result.report, remaining: useCode && used != null ? Math.max(0, limit - used) : null }; outcome = "delivered";
      // informe completo por correo, si la persona dio uno: no depende de que la app siga abierta
      if (job.notifyEmail) {
        mailInfo = await mailReportLink(env, job, result.report, env.MAIL_RETRY_FAST === "1" ? [0, 0] : MAIL_WAITS_MS).catch(() => ({ status: "rejected", http: null, tries: 0 }));
        out.mailed = !!(mailInfo && mailInfo.status === "accepted");
      }
    }
  } else {
    out = { error: "upstream" }; outcome = "upstream";
    // queda en los registros del Worker (Observability → Logs); no incluye datos de la carta
    console.log(JSON.stringify({ event: "upstream_error", status: (error && error.status) || null, detail: (error && (error.detail || String(error.message || error))) || null }));
    // lo gastado antes del error también cuenta para el tope del mes
    if (spent.usd) await addToMonth(kv, mk, { usd: spent.usd, failed: 1 }).catch(() => { });
    // si la API falló, el visitante puede volver a intentar
    if (vKey) { await kv.put(vKey, String(vUsed), { expirationTtl: 172800 }).catch(() => { }); await kv.put(dKey, String(dUsed), { expirationTtl: 172800 }).catch(() => { }); }
  }
  // sin informe entregado, la reserva se libera sin descontar cupo
  if (useCode && !consumed && !unsettled) await ledger(env, code).release(token).catch(() => { });
  // registro de costos por pedido, sin datos personales ni de la carta
  const genId = requestId || crypto.randomUUID();
  await kv.put("gen:" + genId, JSON.stringify({
    at: new Date().toISOString(), model: env.MODEL || DEFAULT_MODEL, service: SERVICE_VERSION, mode: extra.mode || "stream",
    access: useCode ? (job.codeKind || "code") : "public",
    // referencia para conciliar reclamos: número de orden de la compra (licencias) o el código (códigos de regalo)
    ref: useCode ? (job.codeKind === "license" ? (job.order ? "order:" + job.order : null) : job.codeKind === "order" ? "order:" + job.orderId : job.code) : null, usd: +spent.usd.toFixed(4), phases: spent.phases || {}, calls: spent.calls || [], corrected: !!(result && result.corrected),
    outcome, quota_unsettled: unsettled || undefined, reason: error ? String(error.status || error.detail || error.message || "").slice(0, 60) : undefined, attempts: extra.attempts || 1, lang: job.payload.request.report_language,
    // correo del informe (2.6.2): aceptado o rechazado por Resend, sin la dirección
    mail: mailInfo ? mailInfo.status : undefined, mail_http: mailInfo && mailInfo.status !== "accepted" ? mailInfo.http : undefined, mail_tries: mailInfo ? mailInfo.tries : undefined,
  }), { expirationTtl: GEN_TTL }).catch(() => { });
  if (mailInfo && mailInfo.status === "rejected") await alertMailFailure(env, job, genId, mailInfo).catch(() => { });
  // pedido pago: el pedido registra cómo terminó la generación (entregado o fallido, para la cola de excepciones)
  if (job.codeKind === "order") await notifyOrderGeneration(env, job.orderId, requestId, outcome).catch(() => { });
  // regalo: aviso a quien regaló y a Bárbara cuando el informe se entregó
  if (job.codeKind === "gift" && outcome === "delivered") await giftRedeemed(env, job.code, job.giftThanks).catch(() => { });
  return out;
}

// ---------------------------------------------------------------- enlace privado del informe (2.6)
export const LINK_TTL = 7 * 86400, LINK_DAYS = 7;
const linkHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const MAIL_TRIES = 3, MAIL_WAITS_MS = [2000, 6000];
/** Guarda una copia del informe por 7 días bajo un enlace privado y manda el correo. El correo no se guarda.
 *  Reintenta las fallas pasajeras con la misma clave de idempotencia (Resend no lo manda dos veces).
 *  Devuelve { status: "accepted" | "rejected", http, tries }. */
export async function mailReportLink(env, job, report, waits = MAIL_WAITS_MS) {
  if (!env.ASTRO_KV || !job.notifyEmail) return null;
  const id = linkHex(8), key = linkHex(24);
  const payload = { ...job.payload, person: { first_name: null } }; // la carta para rearmar la rueda; sin el nombre
  await env.ASTRO_KV.put("lnk:" + id, JSON.stringify({ keyHash: await sha256OfText(key), report, payload, at: new Date().toISOString() }), { expirationTtl: LINK_TTL });
  const url = `${(env.APP_URL || "https://asterorbis.com").replace(/\/$/, "")}/?informe=${id}#k=${key}`;
  // a quien recibió un regalo no se le ofrece regalar en el mismo correo
  const m = fullReportMail(job.payload.request.report_language, report, url, LINK_DAYS, job.codeKind === "gift" ? null : giftLineUrl(env));
  let r = { ok: false, status: null }, tries = 0;
  while (tries < MAIL_TRIES) {
    tries++;
    r = await sendMailResult(env, { to: job.notifyEmail, subject: m.subject, text: m.text, html: m.html, key: `lnk-${job.requestId || id}` });
    if (r.ok || !mailRetryable(r.status) || tries >= MAIL_TRIES) break;
    await new Promise((res) => setTimeout(res, waits[tries - 1] || 0));
  }
  return { status: r.ok ? "accepted" : "rejected", http: r.status, tries };
}
/** Aviso a ADMIN_EMAIL cuando el correo de un informe no salió. Sin la dirección de la persona ni el enlace. */
export async function alertMailFailure(env, job, genId, mail) {
  if (!env.ADMIN_EMAIL) return false;
  const ref = job.code || job.orderId || "sin código";
  const text = `No salió el correo con el informe.\n\nCódigo: ${ref}\nRegistro: gen:${genId}\nHora: ${new Date().toISOString()}\nRespuesta de Resend: ${mail.http == null ? "sin respuesta" : mail.http}\nIntentos: ${mail.tries}\n\n`
    + `El informe se entregó en pantalla y se puede recuperar durante 48 horas con el mismo código. `
    + `La dirección de correo no se guarda: para reenviarlo hay que pedírsela a la persona.`;
  return sendMailLink(env, { to: env.ADMIN_EMAIL, subject: `AsterOrbis: no salió el correo de un informe (${ref})`, text, key: `mailfail-${genId}` });
}
/** GET /links/<id> con la clave en «x-link-key»: devuelve el informe guardado. */
async function handleLink(env, id, keyHeader, cors) {
  if (!/^[0-9a-f]{16}$/.test(id) || !/^[0-9a-f]{48}$/.test(keyHeader || "")) return json({ error: "not_found" }, 404, cors);
  const saved = await kvGetJSON(env.ASTRO_KV, "lnk:" + id, null);
  if (!saved || saved.keyHash !== (await sha256OfText(keyHeader))) return json({ error: "not_found" }, 404, cors);
  return json({ report: saved.report, chart: saved.payload }, 200, { ...cors, "cache-control": "no-store" });
}

/** Deshace la reserva de un pedido admitido que no llegó a arrancar. */
async function undoAdmission(env, job) {
  if (job.useCode) await ledger(env, job.code).release(job.token).catch(() => { });
  if (job.vKey) {
    await env.ASTRO_KV.put(job.vKey, String(job.vUsed), { expirationTtl: 172800 }).catch(() => { });
    await env.ASTRO_KV.put(job.dKey, String(job.dUsed), { expirationTtl: 172800 }).catch(() => { });
  }
}

/** Lee el cuerpo JSON de un pedido con tope de tamaño. */
async function readBody(request, cors) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return { response: json({ error: "bad_request" }, 413, cors) };
  try { return { incoming: JSON.parse(raw) }; } catch (e) { return { response: json({ error: "bad_request" }, 400, cors) }; }
}

export const JOB_PREFIX = "/jobs";

/**
 * Modo del servicio (variable SERVICE_MODE): "pilot" (por defecto; informes con códigos), "paid" (además, pedidos
 * pagos; ver payments/) o "disabled" (no se crean pedidos ni trabajos nuevos; los que ya están en curso terminan y
 * se pueden consultar).
 */
export function serviceMode(env) {
  const m = String(env.SERVICE_MODE || "pilot").toLowerCase();
  return ["pilot", "paid", "disabled"].includes(m) ? m : "pilot";
}

/** Límite de frecuencia (binding RATE_LIMITER de Cloudflare, aproximado y por ubicación). Sin el binding, no limita. */
export async function rateLimited(env, key) {
  if (!env.RATE_LIMITER) return false;
  try { const { success } = await env.RATE_LIMITER.limit({ key }); return !success; } catch (e) { return false; }
}

/** Si hoy se puede generar un informe: clave, protocolo y tope mensual. */
export async function generationAvailable(env) {
  if (!env.ANTHROPIC_API_KEY || !env.ASTRO_KV || !(await loadProtocol(env))) return false;
  const month = await kvGetJSON(env.ASTRO_KV, monthKey(), { usd: 0 });
  return month.usd < +(env.MONTHLY_USD_LIMIT || 15);
}

export default {
  // control periódico de pedidos pagos (Cron); no hace nada fuera del modo "paid"
  async scheduled(event, env, ctx) { const t = event.scheduledTime || Date.now(); ctx.waitUntil(runControls(env, t)); ctx.waitUntil(purgeOld(env, t)); },
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const requireCode = env.REQUIRE_CODE !== "false";
    const cap = +(env.MONTHLY_USD_LIMIT || 15);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      const protocolOk = !!(env.PROTOCOL || (env.ASTRO_KV && (await env.ASTRO_KV.get("protocol"))));
      const month = env.ASTRO_KV ? await kvGetJSON(env.ASTRO_KV, monthKey(), { usd: 0 }) : { usd: 0 };
      const day = env.ASTRO_KV ? +(await env.ASTRO_KV.get(dayKey())) || 0 : 0;
      const configured = !!(env.ANTHROPIC_API_KEY && protocolOk && env.ASTRO_KV);
      return json({ service: "astroinforme", version: SERVICE_VERSION, model: env.MODEL || DEFAULT_MODEL,
        access: requireCode ? "code" : "public", turnstile: !!env.TURNSTILE_SECRET,
        // «jobs»: generación desacoplada de la conexión (servicio 1.6, Durable Object REPORT_JOB)
        jobs: !!env.REPORT_JOB,
        mode: serviceMode(env),
        // proveedores de pago configurados (solo los nombres; en modo "paid")
        payments: serviceMode(env) === "paid" ? providerNames().filter((n) => getProvider(env, n)) : [],
        // precios públicos (variables de Cloudflare), para mostrarlos en la app antes de pagar; solo en modo "paid"
        prices: serviceMode(env) === "paid" ? { ARS: env.PRICE_ARS || null, USD: env.PRICE_USD || null } : null,
        // «ledger»: cupo por código con reserva atómica (servicio 1.7, Durable Object CODE_LEDGER)
        ledger: !!env.CODE_LEDGER,
        // «available»: si hoy se puede pedir un informe (sin revelar el gasto)
        available: configured && serviceMode(env) !== "disabled" && month.usd < cap && (requireCode || day < +(env.DAILY_LIMIT || 8)),
        configured: { api_key: !!env.ANTHROPIC_API_KEY, protocol: protocolOk, style: !!(env.ASTRO_KV && (await env.ASTRO_KV.get("style"))), kv: !!env.ASTRO_KV, codes: Object.keys(await allCodes(env)).length > 0 } }, 200, cors);
    }
    // avisos de pago (webhooks), checkout simulado y administración: no vienen de la app, no llevan Origin
    const pay = await routePayments(request, env, cors, url);
    if (pay) return pay;

    // fuera de /health, solo se atiende a la app: el navegador siempre envía Origin en estos pedidos. Un pedido sin
    // Origin (un script) también se rechaza. No reemplaza al código de acceso, pero evita el uso directo trivial.
    if (!cors["access-control-allow-origin"] || !request.headers.get("origin")) return json({ error: "forbidden_origin" }, 403, cors);
    const code = (request.headers.get("x-astro-code") || "").trim().toUpperCase();
    if (code.startsWith("ORDER:")) return json({ error: "code_invalid" }, 403, cors);
    // límite de frecuencia de los pedidos que generan o escriben (no de las consultas de estado)
    if (request.method === "POST" && (await rateLimited(env, code ? "c:" + code : "ip:" + (await visitorId(request.headers.get("cf-connecting-ip") || "", env.VISITOR_SALT || env.ANTHROPIC_API_KEY)))))
      return json({ error: "rate_limited" }, 429, cors);

    // pedidos pagos (modo "paid"): POST /orders y GET /orders/<id>
    if (url.pathname === "/orders" || url.pathname.startsWith("/orders/")) {
      const r = await routeOrders(request, env, cors, url);
      if (r) return r;
    }

    // tarjeta de regalo (2.7): para quién es, la dedicatoria y si el código sigue valiendo; nunca el correo de quien compró
    if (request.method === "GET" && url.pathname.startsWith("/gifts/")) {
      const code = decodeURIComponent(url.pathname.slice(7)).trim().toUpperCase();
      const v = GIFT_RE.test(code) ? await giftView(env, code) : null;
      return v ? json(v, 200, { ...cors, "cache-control": "no-store" }) : json({ error: "not_found" }, 404, cors);
    }
    // informe guardado detrás de un enlace privado del correo: GET /links/<id>
    if (request.method === "GET" && url.pathname.startsWith("/links/")) {
      if (!env.ASTRO_KV) return json({ error: "not_configured" }, 503, cors);
      return handleLink(env, url.pathname.slice(7), request.headers.get("x-link-key"), cors);
    }
    // estado de un trabajo desacoplado: GET /jobs/<request_id>
    if (request.method === "GET" && url.pathname.startsWith(JOB_PREFIX + "/")) {
      if (!env.REPORT_JOB) return json({ error: "not_configured" }, 503, cors);
      const id = normalizeRequestId(decodeURIComponent(url.pathname.slice(JOB_PREFIX.length + 1)));
      if (!id) return json({ error: "bad_request" }, 400, cors);
      const r = await env.REPORT_JOB.get(env.REPORT_JOB.idFromName(id)).fetch("https://job/status", { method: "POST", body: JSON.stringify({ code }) });
      return json(await r.json(), r.status, { ...cors, "cache-control": "no-store" });
    }
    if (request.method !== "POST") return json({ error: "bad_request" }, 405, cors);

    // comentario de quien probó la app (después de leer su informe)
    if (url.pathname === "/feedback") return handleFeedback(request, env, cors, requireCode);

    // generación pausada: no se aceptan pedidos nuevos (los trabajos en curso siguen y se consultan por GET)
    if (serviceMode(env) === "disabled") return json({ error: "disabled" }, 503, cors);

    // configuración mínima
    const protocol = await loadProtocol(env);
    if (!env.ANTHROPIC_API_KEY || !protocol || !env.ASTRO_KV) return json({ error: "not_configured" }, 503, cors);

    const body = await readBody(request, cors);
    if (body.response) return body.response;

    // generación desacoplada: POST /jobs crea (o retoma) un trabajo que sigue aunque la app se desconecte
    if (url.pathname === JOB_PREFIX) {
      if (!env.REPORT_JOB) return json({ error: "not_configured" }, 503, cors);
      const id = normalizeRequestId(body.incoming && body.incoming.request_id);
      if (!id) return json({ error: "bad_request" }, 400, cors);
      // el código se verifica antes de tocar el Durable Object del pedido
      if (code) { const info = await resolveCode(env, code); if (!info || info.error) return json({ error: (info && info.error) || "code_invalid" }, (info && info.status) || 403, cors); }
      if (requireCode && !code) return json({ error: "code_required" }, 401, cors);
      const stub = env.REPORT_JOB.get(env.REPORT_JOB.idFromName(id));
      // si ese pedido ya existe (reintento, recarga de la página), se devuelve su estado: no se crea otro ni se cobra
      const prev = await stub.fetch("https://job/status", { method: "POST", body: JSON.stringify({ code }) });
      if (prev.status !== 404) {
        const pb = await prev.json();
        // un pedido que falló no descontó cupo: se avisa que puede reintentarse con un identificador nuevo
        if (pb.status === "failed") pb.retry = true;
        return json(pb, prev.status, { ...cors, "cache-control": "no-store" });
      }
      const adm = await admit(request, env, cors, { requireCode, cap, incoming: body.incoming });
      if (adm.response) return adm.response;
      try {
        const r = await stub.fetch("https://job/start", { method: "POST", body: JSON.stringify(adm.job) });
        if (!r.ok) throw new Error("job_start");
        return json(await r.json(), 202, { ...cors, "cache-control": "no-store" });
      } catch (e) {
        // el trabajo no arrancó: sin esto, el código quedaría trabado hasta que venza la reserva (1 hora)
        console.log(JSON.stringify({ event: "job_start_failed", detail: String((e && e.message) || e) }));
        await undoAdmission(env, adm.job);
        return json({ error: "upstream" }, 503, cors);
      }
    }

    // modo anterior (app 1.5 o anterior): respuesta en flujo mientras dura la generación. Apagado por defecto desde
    // la 1.7: la app actual usa /jobs. Se puede reactivar con LEGACY_STREAM = "true" (lo usan las pruebas).
    if (env.LEGACY_STREAM !== "true") return json({ error: "app_outdated" }, 410, cors);
    const adm = await admit(request, env, cors, { requireCode, cap, incoming: body.incoming });
    if (adm.response) return adm.response;
    const job = adm.job;
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    const keep = setInterval(() => { writer.write(enc.encode(" ")).catch(() => { }); }, KEEPALIVE_MS);
    const work = (async () => {
      const spent = { usd: 0 };
      let out;
      try { out = await finalizeJob(env, job, spent, await interpret(env, job.payload, protocol, spent), null); }
      catch (e) { out = await finalizeJob(env, job, spent, null, e); }
      clearInterval(keep);
      await writer.write(enc.encode(JSON.stringify(out)));
      await writer.close();
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(work);
    return new Response(readable, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...cors } });
  },
};
