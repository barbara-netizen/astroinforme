// AsterOrbis — «Regalá un informe» (servicio 2.7).
//
// Quien compra paga lo mismo que un informe (producto «regalo») y recibe por correo el enlace a una tarjeta digital
// con un código de un uso. La tarjeta (regalo.html?tarjeta=<código>) muestra la obra «El guardián del universo», el
// nombre de quien recibe, la dedicatoria y un botón que abre la app con el código ya cargado (?regalo=<código>).
// Quien recibe completa sus datos y su correo; al entregarse el informe, quien regaló recibe un aviso (con unas
// palabras de quien recibió, si las escribió) y Bárbara recibe el canje, sin datos personales.
//
// KV:
//   gift:<código>        { order, to, message, lang, buyer, exp, used, usedAt, revoked }  — vence 60 días después del código
//   giftorder:<pedido>   <código>  — una sola emisión por pedido pagado
// Del código no se guarda nada de la persona que lo usa: ni su nombre, ni su correo, ni su carta.
// El correo de quien compra y la dedicatoria se borran del registro cuando se avisa el canje.

import { sendMail } from "./mail.js";

export const GIFT_PREFIX = "REGALO-";
export const GIFT_MONTHS = 6;
export const GIFT_RE = /^REGALO-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
export const GIFT_TO_MAX = 60, GIFT_MESSAGE_MAX = 300, GIFT_THANKS_MAX = 500;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DAY = 86400 * 1000;

const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const appUrl = (env) => (env.APP_URL || "https://asterorbis.com").replace(/\/$/, "");
const esc = (x) => String(x == null ? "" : x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function newCode() {
  const a = crypto.getRandomValues(new Uint8Array(8));
  const ch = [...a].map((b) => ALPHA[b % ALPHA.length]).join("");
  return `${GIFT_PREFIX}${ch.slice(0, 4)}-${ch.slice(4)}`;
}
/** Vencimiento: el mismo día, seis meses después (si ese día no existe, el último del mes). */
export function giftExpiry(from = Date.now()) {
  const d = new Date(from), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + GIFT_MONTHS);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); d.setUTCHours(23, 59, 59, 0);
  return d.getTime();
}
const ttlFor = (exp) => Math.max(60, Math.ceil((exp - Date.now() + 60 * DAY) / 1000));

/** Datos del regalo que manda la app al comprar: { to, message, lang } o { error }. */
export function normalizeGift(g, fallbackLang = "es") {
  if (!g || typeof g !== "object") return { error: "gift_invalid" };
  const to = clean(g.to, GIFT_TO_MAX), message = clean(g.message, GIFT_MESSAGE_MAX);
  if (!to) return { error: "gift_to_required" };
  const lang = ["es", "de", "en"].includes(g.lang) ? g.lang : fallbackLang;
  return { gift: { to, message, lang } };
}

/** Emite el código de un pedido pagado (una sola vez) y deja el registro. Devuelve el código. */
export async function issueGift(env, orderId, gift, buyer, now = Date.now()) {
  const kv = env.ASTRO_KV;
  const prev = await kv.get("giftorder:" + orderId);
  if (prev) return prev;
  let code = newCode();
  for (let i = 0; i < 4 && (await kv.get("gift:" + code)); i++) code = newCode();
  const exp = giftExpiry(now);
  const rec = { order: orderId, to: clean(gift && gift.to, GIFT_TO_MAX), message: clean(gift && gift.message, GIFT_MESSAGE_MAX), lang: (gift && gift.lang) || "es",
    buyer: buyer || null, exp, createdAt: new Date(now).toISOString(), used: false };
  await kv.put("gift:" + code, JSON.stringify(rec), { expirationTtl: ttlFor(exp) });
  await kv.put("giftorder:" + orderId, code, { expirationTtl: ttlFor(exp) });
  return code;
}

export async function getGift(env, code) {
  if (!env.ASTRO_KV || !GIFT_RE.test(code || "")) return null;
  try { return JSON.parse((await env.ASTRO_KV.get("gift:" + code)) || "null"); } catch (e) { return null; }
}

/** Para resolveCode: { limit: 1, kind: "gift" }, { error, status } o null. Un código usado sigue resolviendo, así quien
 *  lo usó puede recuperar su informe (el libro del código no deja generar otro). */
export async function resolveGift(env, code) {
  const g = await getGift(env, code);
  if (!g) return null;
  if (g.revoked) return { error: "gift_revoked", status: 403 };
  if (!g.used && Date.now() > g.exp) return { error: "gift_expired", status: 403 };
  return { limit: 1, kind: "gift" };
}

/** Vista pública de la tarjeta (GET /gifts/<código>): lo que la tarjeta muestra, sin el correo de quien compró. */
export async function giftView(env, code) {
  const g = await getGift(env, code);
  if (!g) return null;
  return { to: g.to, message: g.used ? "" : g.message, lang: g.lang, expires_at: new Date(g.exp).toISOString(),
    used: !!g.used, expired: !g.used && Date.now() > g.exp, revoked: !!g.revoked };
}

/** Pedido de regalo reembolsado: el código deja de valer (si todavía no se usó). */
export async function revokeGiftOrder(env, orderId) {
  if (!env.ASTRO_KV) return;
  const code = await env.ASTRO_KV.get("giftorder:" + orderId); if (!code) return;
  const g = await getGift(env, code); if (!g || g.used || g.revoked) return;
  g.revoked = true; g.buyer = null; g.message = "";
  await env.ASTRO_KV.put("gift:" + code, JSON.stringify(g), { expirationTtl: ttlFor(g.exp) });
}

// ---------------------------------------------------------------- correos
const fmtDate = (ms, lang) => new Date(ms).toLocaleDateString({ es: "es-AR", de: "de-DE", en: "en-GB" }[lang] || "es-AR", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Argentina/Buenos_Aires" });

const CARD = {
  es: {
    subject: (to) => `Tu regalo de AsterOrbis para ${to}`,
    hello: "Gracias por regalar AsterOrbis. Esta es la tarjeta que va a recibir:",
    share: "Mandale este enlace por correo, mensaje o como prefieras. Al abrirlo va a ver la tarjeta y un botón para pedir su informe con el código ya cargado:",
    button: "Ver la tarjeta",
    codeLine: (c, d) => `Código: ${c} · vale hasta el ${d} y sirve para un informe.`,
    refund: "Si te arrepentís, podés pedir la devolución dentro de los 10 días corridos desde la compra, mientras el código no se haya usado. Después de ese plazo, o una vez usado, no hay reembolso. Si el informe no llega o sale con un error de la app, se vuelve a generar o se devuelve el dinero.",
    notice: "Cuando use el regalo y reciba su informe, te aviso por correo. No vas a recibir sus datos de nacimiento ni su correo.",
    dedLabel: "Dedicatoria",
    sign: "Bárbara Gutiérrez · AsterOrbis",
  },
  de: {
    subject: (to) => `Dein AsterOrbis-Geschenk für ${to}`,
    hello: "Danke, dass du AsterOrbis verschenkst. Diese Karte wird die beschenkte Person erhalten:",
    share: "Schick ihr diesen Link per E-Mail, Nachricht oder wie du möchtest. Beim Öffnen sieht sie die Karte und einen Knopf, um ihren Bericht mit dem bereits eingetragenen Code anzufordern:",
    button: "Karte ansehen",
    codeLine: (c, d) => `Code: ${c} · gültig bis ${d}, für einen Bericht.`,
    refund: "Du kannst innerhalb von 10 Kalendertagen ab dem Kauf eine Rückerstattung verlangen, solange der Code nicht benutzt wurde. Danach oder nach der Nutzung gibt es keine Rückerstattung. Kommt der Bericht nicht an oder entsteht er durch einen Fehler der App fehlerhaft, wird er neu erstellt oder das Geld erstattet.",
    notice: "Wenn das Geschenk eingelöst ist und der Bericht angekommen ist, sage ich dir per E-Mail Bescheid. Geburtsdaten und E-Mail-Adresse der beschenkten Person erhältst du nicht.",
    dedLabel: "Widmung",
    sign: "Bárbara Gutiérrez · AsterOrbis",
  },
  en: {
    subject: (to) => `Your AsterOrbis gift for ${to}`,
    hello: "Thank you for giving AsterOrbis. This is the card they will receive:",
    share: "Send them this link by email, message or however you like. When they open it they will see the card and a button to request their report with the code already filled in:",
    button: "View the card",
    codeLine: (c, d) => `Code: ${c} · valid until ${d}, for one report.`,
    refund: "You can ask for a refund within 10 calendar days of purchase, as long as the code has not been used. After that, or once it has been used, there is no refund. If the report does not arrive or comes out wrong because of an app error, it is generated again or the money is refunded.",
    notice: "When they use the gift and receive their report, I will let you know by email. You will not receive their birth data or their email address.",
    dedLabel: "Dedication",
    sign: "Bárbara Gutiérrez · AsterOrbis",
  },
};

/** Correo a quien compró: vista previa de la tarjeta, enlace para compartir, código, vigencia y reembolso. */
export function giftCardMail(env, code, g) {
  const t = CARD[g.lang] || CARD.es, base = appUrl(env);
  const card = `${base}/regalo.html?tarjeta=${encodeURIComponent(code)}`, img = `${base}/assets/02-marca-guardian-del-universo.jpg`;
  const until = fmtDate(g.exp, g.lang);
  const html = `<!doctype html><html lang="${esc(g.lang)}"><body style="margin:0;background:#f4efe3;">
<div style="max-width:620px;margin:0 auto;padding:28px 22px;font-family:Georgia,'Times New Roman',serif;color:#1c2230;line-height:1.6;font-size:17px;">
<p style="font-family:Arial,sans-serif;font-size:13px;letter-spacing:0.12em;color:#5d6573;margin:0 0 18px;">ASTERORBIS</p>
<p style="font-family:Arial,sans-serif;font-size:15px;color:#3a4150;">${esc(t.hello)}</p>
<div style="background:#ffffff;border:1px solid #c9cdc6;margin:18px 0 22px;">
<img src="${esc(img)}" width="576" alt="Bárbara Gutiérrez, «El guardián del universo»" style="display:block;width:100%;height:auto;border:0;">
<div style="padding:18px 20px 22px;">
<p style="font-size:24px;margin:0 0 10px;">${esc(g.to)}</p>
${g.message ? `<p style="font-style:italic;margin:0;white-space:pre-line;">${esc(g.message)}</p>` : ""}
</div></div>
<p style="font-family:Arial,sans-serif;font-size:15px;color:#3a4150;">${esc(t.share)}</p>
<p style="margin:14px 0 6px;"><a href="${esc(card)}" style="display:inline-block;background:#1f3a5f;color:#ffffff;text-decoration:none;font-family:Arial,sans-serif;font-size:15px;padding:12px 20px;border-radius:999px;">${esc(t.button)}</a></p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#3a4150;word-break:break-all;margin:6px 0 18px;">${esc(card)}</p>
<p style="font-family:Arial,sans-serif;font-size:14px;color:#1c2230;">${esc(t.codeLine(code, until))}</p>
<hr style="border:none;border-top:1px solid #c9cdc6;margin:24px 0 14px;">
<p style="font-family:Arial,sans-serif;font-size:13px;color:#5d6573;">${esc(t.notice)}</p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#5d6573;">${esc(t.refund)}</p>
<p style="font-family:Arial,sans-serif;font-size:13px;color:#5d6573;">${esc(t.sign)}</p>
</div></body></html>`;
  const text = `${t.hello}\n\n${g.to}${g.message ? `\n\n${t.dedLabel}:\n${g.message}` : ""}\n\n${t.share}\n${card}\n\n${t.codeLine(code, until)}\n\n—\n${t.notice}\n\n${t.refund}\n\n${t.sign}`;
  return { subject: t.subject(g.to), html, text };
}

const THANKS = {
  es: { subject: (to) => `${to} ya usó tu regalo de AsterOrbis`, used: (to) => `${to} usó el código de regalo y ya recibió su informe.`,
    words: "Te dejó estas palabras:", none: "Gracias por regalar AsterOrbis.", sign: "Bárbara Gutiérrez · AsterOrbis" },
  de: { subject: (to) => `${to} hat dein AsterOrbis-Geschenk eingelöst`, used: (to) => `${to} hat den Geschenkcode eingelöst und den Bericht erhalten.`,
    words: "Dazu diese Worte für dich:", none: "Danke, dass du AsterOrbis verschenkt hast.", sign: "Bárbara Gutiérrez · AsterOrbis" },
  en: { subject: (to) => `${to} has used your AsterOrbis gift`, used: (to) => `${to} used the gift code and has received their report.`,
    words: "They left you these words:", none: "Thank you for giving AsterOrbis.", sign: "Bárbara Gutiérrez · AsterOrbis" },
};

/** Al entregarse el informe de un regalo: aviso a quien regaló (con las palabras de quien recibió, si las hay) y a
 *  Bárbara (sin datos personales). Una sola vez por código; después se borran el correo y la dedicatoria. */
export async function giftRedeemed(env, code, thanks) {
  const g = await getGift(env, code);
  if (!g || g.used) return false;
  const words = clean(thanks, GIFT_THANKS_MAX);
  if (g.buyer) {
    const t = THANKS[g.lang] || THANKS.es;
    const text = `${t.used(g.to)}\n\n${words ? `${t.words}\n\n«${words}»\n\n${t.none}` : t.none}\n\n${t.sign}`;
    await sendMail(env, { to: g.buyer, subject: t.subject(g.to), text, key: `gift-used-${code}` }).catch(() => false);
  }
  if (env.ADMIN_EMAIL) {
    await sendMail(env, { to: env.ADMIN_EMAIL, subject: `AsterOrbis: regalo canjeado (${code})`,
      text: `Se canjeó un código de regalo y el informe se entregó.\n\nCódigo: ${code}\nPedido de compra: ${g.order}\nComprado: ${g.createdAt}\nVencía: ${new Date(g.exp).toISOString()}\nCon palabras para quien regaló: ${words ? "sí" : "no"}\n\nSin datos de las personas.`,
      key: `gift-admin-${code}` }).catch(() => false);
  }
  g.used = true; g.usedAt = new Date().toISOString(); g.buyer = null; g.message = "";
  await env.ASTRO_KV.put("gift:" + code, JSON.stringify(g), { expirationTtl: ttlFor(g.exp) });
  return true;
}
