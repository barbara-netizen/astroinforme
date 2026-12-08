// Servicio 2.7: «Regalá un informe» — compra del regalo, tarjeta por correo, canje con código y avisos.
import assert from "node:assert/strict";
import { carta, informeOk, ANALISIS, env as baseEnv, state, ORIGIN, FakeNamespace, ledgerState } from "./helpers.mjs";
import { ReportJob } from "../src/job.js";
import { OrderDO } from "../src/order.js";
import { simSign, SIM_SIGNATURE_HEADER } from "../src/payments/sim.js";
import { runControls } from "../src/orders.js";
import { giftExpiry, GIFT_RE, normalizeGift } from "../src/gift.js";
import worker from "../src/worker.js";

const ok = informeOk(), SECRET = "s";
const env = (over = {}) => {
  const e = baseEnv({ SERVICE_MODE: "paid", PAYMENTS_SIM: "true", SIM_WEBHOOK_SECRET: SECRET, PRICE_USD: "10.00", MAIL_API_KEY: "k", MAIL_FROM: "AsterOrbis <a@asterorbis.com>", ADMIN_EMAIL: "admin@example.com", ...over });
  e.REPORT_JOB = new FakeNamespace(ReportJob); e.REPORT_JOB.env = e; e.ORDERS = new FakeNamespace(OrderDO); e.ORDERS.env = e; return e;
};
let mails = [], seq = [];
globalThis.fetch = async (url, init) => {
  if (String(url).includes("api.resend.com")) { const b = JSON.parse(init.body); b.key = init.headers["idempotency-key"]; mails.push(b); return new Response("{}"); }
  state.calls.push(JSON.parse(init.body)); const text = JSON.stringify(seq.shift());
  return new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 10 }, stop_reason: "end_turn" }), { headers: { "content-type": "application/json" } });
};
const call = async (r, e) => { const res = await worker.fetch(r, e, {}); return { status: res.status, body: await res.json().catch(() => null) }; };
let k = 0;
const GIFT = { to: "Sergio", message: "Para que te leas con otros ojos.\nFeliz cumpleaños.", lang: "es" };
const create = (e, over = {}) => call(new Request("https://svc.example/orders", { method: "POST", headers: { origin: ORIGIN }, body: JSON.stringify({ provider: "sim", product: "regalo", gift: GIFT, email: "compra@example.com", consent: { accepted: true, terms_version: "2026-11-05" }, idempotency_key: "idem-regalo-" + String(++k).padStart(6, "0"), ...over }) }), e);
async function webhook(e, id, status = "paid", ev = "ev" + Math.random()) {
  const raw = JSON.stringify({ event_id: ev, payment: { id: "p_" + id, order_id: id, status, amount_minor: 1000, currency: "USD", product: "regalo" } });
  return worker.fetch(new Request("https://svc.example/webhooks/sim", { method: "POST", headers: { [SIM_SIGNATURE_HEADER]: await simSign(SECRET, raw) }, body: raw }), e, {});
}
const job = (code, id, extra = {}) => new Request("https://svc.example/jobs", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-astro-code": code }, body: JSON.stringify({ ...carta(), request_id: id, ...extra }) });
const card = (code) => new Request("https://svc.example/gifts/" + code, { headers: { origin: ORIGIN } });
const gift = async (e, code) => JSON.parse(await e.ASTRO_KV.get("gift:" + code));

// 1. datos del regalo y vencimiento
{
  assert.equal(normalizeGift({ to: "  " }).error, "gift_to_required");
  assert.equal(normalizeGift({ to: "Ana", message: "x".repeat(900) }).gift.message.length, 300);
  const exp = new Date(giftExpiry(Date.UTC(2026, 11, 20, 15)));
  assert.equal(exp.toISOString().slice(0, 10), "2027-06-20", "seis meses: del 20-dic al 20-jun");
  assert.equal(new Date(giftExpiry(Date.UTC(2026, 7, 31))).toISOString().slice(0, 10), "2027-02-28", "si el día no existe, el último del mes");
}

// 2. compra: sin «para quién» no hay pedido; pagado, se emite un código, la tarjeta va a quien compró y no se genera informe
let code, e;
{
  e = env();
  assert.equal((await create(e, { gift: { to: "" } })).body.error, "gift_to_required");
  const c = await create(e);
  assert.equal(c.status, 201); const id = c.body.order_id;
  mails = [];
  await webhook(e, id);
  assert.equal(e.REPORT_JOB.objs.size, 0, "un regalo no genera informe al pagarse");
  code = await e.ASTRO_KV.get("giftorder:" + id);
  assert.match(code, GIFT_RE);
  const g = await gift(e, code);
  assert.equal(g.to, "Sergio"); assert.equal(g.buyer, "compra@example.com"); assert.equal(g.used, false);
  const o = await e.ORDERS.obj(id).storage.get("o");
  assert.equal(o.generation.status, "delivered"); assert.equal(o.mail.status, "sent");
  assert.equal(mails.length, 1); assert.deepEqual(mails[0].to, ["compra@example.com"]);
  assert.match(mails[0].subject, /regalo de AsterOrbis para Sergio/);
  assert.ok(mails[0].html.includes("regalo.html?tarjeta=" + code)); assert.ok(mails[0].text.includes(code));
  assert.match(mails[0].text, /10 días corridos/); assert.match(mails[0].html, /02-marca-guardian-del-universo\.jpg/);
  // un aviso de pago repetido no emite otro código ni manda otra tarjeta
  await webhook(e, id); assert.equal(await e.ASTRO_KV.get("giftorder:" + id), code); assert.equal(mails.length, 1);
  // el control periódico no vuelve a mandar la tarjeta
  await runControls(e); assert.equal(mails.filter((m) => m.to[0] === "compra@example.com").length, 1);
}

// 3. la tarjeta: muestra para quién es y la dedicatoria, nunca el correo de quien compró
{
  const v = await call(card(code.toLowerCase()), e);
  assert.equal(v.status, 200); assert.equal(v.body.to, "Sergio"); assert.match(v.body.message, /otros ojos/); assert.equal(v.body.used, false);
  assert.ok(!JSON.stringify(v.body).includes("compra@example.com"));
  assert.equal((await call(card("REGALO-AAAA-AAAA"), e)).status, 404);
}

// 4. canje: el código sirve una vez; al entregarse, aviso a quien regaló (con sus palabras) y a Bárbara, sin datos
{
  mails = [];
  assert.equal((await call(job(code, "req-regalo-0000001", { notify_email: "sergio@example.com", gift_thanks: "¡Gracias, qué lindo regalo!" }), e)).status, 202);
  seq = [ANALISIS, ok]; state.calls = []; await e.REPORT_JOB.obj("req-regalo-0000001").alarm();
  assert.equal((await ledgerState(e, code)).used, 1);
  const toBuyer = mails.find((m) => m.to[0] === "compra@example.com"), toAdmin = mails.find((m) => m.to[0] === "admin@example.com");
  assert.ok(mails.find((m) => m.to[0] === "sergio@example.com"), "quien recibe tiene su informe por correo");
  assert.match(toBuyer.subject, /Sergio ya usó tu regalo/); assert.match(toBuyer.text, /«¡Gracias, qué lindo regalo!»/);
  assert.ok(!toBuyer.text.includes("sergio@example.com"), "a quien regaló no le llega el correo de quien recibió");
  assert.match(toAdmin.subject, /regalo canjeado/); assert.ok(!toAdmin.text.includes("sergio@example.com")); assert.ok(!toAdmin.text.includes("Gracias"));
  const g = await gift(e, code);
  assert.equal(g.used, true); assert.equal(g.buyer, null); assert.equal(g.message, "");
  // la misma carta otra vez: recupera su informe sin generar; otra carta con el mismo código: no se genera nada
  state.calls = [];
  const same = await call(job(code, "req-regalo-0000002"), e);
  assert.equal(same.status, 200); assert.equal(same.body.recovered, true); assert.equal(state.calls.length, 0);
  const other = carta(); other.person.first_name = "Otra persona";
  const again = await call(new Request("https://svc.example/jobs", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-astro-code": code }, body: JSON.stringify({ ...other, request_id: "req-regalo-0000009" }) }), e);
  assert.equal(again.status, 403); assert.equal(again.body.error, "quota_exhausted");
  const v = await call(card(code), e); assert.equal(v.body.used, true); assert.equal(v.body.message, "");
}

// 5. sin palabras: el agradecimiento lo firma AsterOrbis
{
  const e2 = env(); const c = await create(e2); await webhook(e2, c.body.order_id);
  const c2 = await e2.ASTRO_KV.get("giftorder:" + c.body.order_id); mails = [];
  await call(job(c2, "req-regalo-0000003", { notify_email: "x@example.com" }), e2);
  seq = [ANALISIS, ok]; await e2.REPORT_JOB.obj("req-regalo-0000003").alarm();
  const toBuyer = mails.find((m) => m.to[0] === "compra@example.com");
  assert.doesNotMatch(toBuyer.text, /Te dejó estas palabras/); assert.match(toBuyer.text, /Gracias por regalar AsterOrbis/);
}

// 6. vencido sin usar: no vale; reembolsado sin usar: tampoco
{
  const e3 = env(); const c = await create(e3); await webhook(e3, c.body.order_id);
  const c3 = await e3.ASTRO_KV.get("giftorder:" + c.body.order_id);
  const g = await gift(e3, c3); g.exp = Date.now() - 1000; await e3.ASTRO_KV.put("gift:" + c3, JSON.stringify(g));
  const r = await call(job(c3, "req-regalo-0000004"), e3); assert.equal(r.status, 403); assert.equal(r.body.error, "gift_expired");
  const c4 = await create(e3); await webhook(e3, c4.body.order_id);
  const code4 = await e3.ASTRO_KV.get("giftorder:" + c4.body.order_id);
  await webhook(e3, c4.body.order_id, "refunded");
  assert.equal((await gift(e3, code4)).revoked, true);
  const r4 = await call(job(code4, "req-regalo-0000005"), e3); assert.equal(r4.body.error, "gift_revoked");
}

// 7. el regalo todavía no se vende con Dodo (solo Mercado Pago)
{
  const e4 = env({ DODO_API_KEY: "d", DODO_WEBHOOK_SECRET: "w", DODO_PRODUCT_ID: "p" });
  const r = await create(e4, { provider: "dodo" }); assert.notEqual(r.status, 201);
}

console.log("OK — regalo 2.7: 7 grupos");
