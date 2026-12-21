// AsterOrbis — PDF del informe, armado en el navegador con pdfmake (MIT, vendor/).
// La biblioteca y las fuentes se cargan recién cuando alguien pide el PDF. El texto queda como texto: se puede buscar y copiar.

const base = new URL(".", import.meta.url);
const INK = "#1c2230", LINE = "#c9cdc6";
// en blanco y negro, los grises claros (créditos, números, letra chica) se oscurecen para que no se pierdan al imprimir
let MUTED = "#5d6573";
const FONTS = { "bodoni-500.ttf": 1, "bodoni-500-italic.ttf": 1, "source-sans-400.ttf": 1, "source-sans-600.ttf": 1 };

let ready = null;
function loadLib() {
  if (ready) return ready;
  ready = (async () => {
    if (!window.pdfMake) await new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = new URL("vendor/pdfmake-0.2.20.min.js", base).href; s.onload = ok; s.onerror = () => fail(new Error("pdf_lib"));
      document.head.append(s);
    });
    const vfs = {};
    await Promise.all(Object.keys(FONTS).map(async (f) => {
      const r = await fetch(new URL("fonts/pdf/" + f, base)); if (!r.ok) throw new Error("pdf_font");
      vfs[f] = toBase64(new Uint8Array(await r.arrayBuffer()));
    }));
    window.pdfMake.vfs = vfs;
    window.pdfMake.fonts = {
      Body: { normal: "source-sans-400.ttf", bold: "source-sans-600.ttf", italics: "source-sans-400.ttf", bolditalics: "source-sans-600.ttf" },
      Display: { normal: "bodoni-500.ttf", bold: "bodoni-500.ttf", italics: "bodoni-500-italic.ttf", bolditalics: "bodoni-500-italic.ttf" },
    };
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

function toBase64(bytes) {
  let s = ""; const n = 0x8000;
  for (let i = 0; i < bytes.length; i += n) s += String.fromCharCode.apply(null, bytes.subarray(i, i + n));
  return btoa(s);
}

// copia en escala de grises (versión en blanco y negro del cuadernillo), con un poco más de contraste
async function toGray(src, type = "image/jpeg") {
  const im = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
  const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  x.filter = "grayscale(1)"; x.drawImage(im, 0, 0); x.filter = "none";
  // obras que funcionan por el color quedan planas en gris: se estira el rango de cada una (percentiles 1 y 99)
  // y se aplica una curva suave en S para separar luces y sombras
  const d = x.getImageData(0, 0, c.width, c.height), px = d.data, hist = new Uint32Array(256);
  let total = 0; for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 0) { hist[px[i]]++; total++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.01) { hi = v; break; } }
  const lut = new Uint8ClampedArray(256), span = Math.max(1, hi - lo);
  for (let v = 0; v < 256; v++) { const t = Math.min(1, Math.max(0, (v - lo) / span)); const sc = t * t * (3 - 2 * t); lut[v] = Math.round(255 * (0.6 * t + 0.4 * sc)); }
  for (let i = 0; i < px.length; i += 4) { const g = lut[px[i]]; px[i] = px[i + 1] = px[i + 2] = g; }
  x.putImageData(d, 0, 0);
  return c.toDataURL(type === "image/png" ? "image/png" : "image/jpeg", 0.9);
}
let BW = false;
async function imageData(file) {
  const r = await fetch(new URL(file, base)); if (!r.ok) throw new Error("pdf_image");
  const type = r.headers.get("content-type") || "image/jpeg";
  const url = `data:${type.split(";")[0]};base64,${toBase64(new Uint8Array(await r.arrayBuffer()))}`;
  return BW ? toGray(url, type.split(";")[0]) : url;
}

// Geometría: A4 (PDF para guardar) o A5 (cuadernillo para imprimir: una hoja A4 doblada al medio, 21-12-2026).
const GEO = {
  a4: { PW: 595.28, PH: 841.89, MX: 54, MT: 50, MB: 50, ART: 165, ARTH: 190, GAP: 18, fs: 10.5, title: 26, h2: 16, wheel: 215 },
  a5: { PW: 419.53, PH: 595.28, MX: 40, MT: 38, MB: 42, ART: 104, ARTH: 120, GAP: 12, fs: 9.6, title: 20, h2: 13.5, wheel: 175 },
};
let G = GEO.a4, W = G.PW - 2 * G.MX;

// obra sin recortar en una columna fija, con su crédito debajo; al lado, el título y el primer párrafo
// En el cuadernillo A5 (21-12-2026): la obra va con el título al lado y el texto corre debajo a todo el ancho.
// Así el bloque que no se puede partir es chico y no deja huecos grandes al pie de las páginas.
function bandA5(art, images, heading) {
  const [w, h] = art.size, scale = Math.min(G.ART / w, G.ARTH / h);
  return { columns: [
    { width: G.ART, stack: [{ image: images[art.file], width: w * scale, height: h * scale, margin: [0, 3, 0, 4] }, { text: art.caption, style: "caption" }] },
    { width: "*", stack: [heading], margin: [0, 2, 0, 0] },
  ], columnGap: G.GAP, margin: [0, 14, 0, 8], unbreakable: true };
}
function band(art, images, right) {
  const [w, h] = art.size, scale = Math.min(G.ART / w, G.ARTH / h);
  return { columns: [
    { width: G.ART, stack: [{ image: images[art.file], width: w * scale, height: h * scale, margin: [0, 3, 0, 4] }, { text: art.caption, style: "caption" }] },
    { width: "*", stack: right },
  ], columnGap: G.GAP, margin: [0, 16, 0, 10], unbreakable: true };
}

const table = (head, rows, widths) => ({
  table: { headerRows: 1, widths, body: [head.map((text) => ({ text, color: MUTED, fontSize: 8 })), ...rows] },
  layout: { hLineWidth: (i, node) => (i === 1 ? 0.6 : i === node.table.body.length ? 0.6 : 0), vLineWidth: () => 0, hLineColor: () => LINE, paddingLeft: () => 0, paddingRight: () => 6, paddingTop: () => 1.6, paddingBottom: () => 1.6 },
  fontSize: 9, lineHeight: 1.1,
});

// La rueda se redibuja en un lienzo con los colores del tema claro y las fuentes de glifos ya cargadas en la página.
async function wheelImage(svg) {
  const size = 1500, [vx, vy, vw] = svg.getAttribute("viewBox").split(/\s+/).map(Number), k = size / vw;
  const texts = [...svg.querySelectorAll("text")];
  const glyphs = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("");
  await Promise.all(texts.map((el) => { const cs = getComputedStyle(el); return document.fonts.load(`${cs.fontSize} ${cs.fontFamily}`, glyphs(el)).catch(() => []); }));
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, size, size);
  x.setTransform(k, 0, 0, k, -vx * k, -vy * k);
  const root = document.documentElement, theme = root.getAttribute("data-theme");
  root.setAttribute("data-theme", "light");
  try {
    for (const el of svg.querySelectorAll("circle, line, text")) {
      const cs = getComputedStyle(el), num = (a) => +el.getAttribute(a);
      x.globalAlpha = +cs.opacity;
      if (el.tagName === "text") {
        x.fillStyle = cs.fill; x.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; x.textAlign = "center"; x.textBaseline = "middle";
        x.fillText(glyphs(el), num("x"), num("y"));
        continue;
      }
      x.strokeStyle = cs.stroke; x.lineWidth = parseFloat(cs.strokeWidth) || 1;
      x.setLineDash(cs.strokeDasharray === "none" ? [] : cs.strokeDasharray.split(/[ ,]+/).map(parseFloat));
      x.beginPath();
      if (el.tagName === "circle") x.arc(num("cx"), num("cy"), num("r"), 0, 2 * Math.PI);
      else { x.moveTo(num("x1"), num("y1")); x.lineTo(num("x2"), num("y2")); }
      x.stroke();
    }
  } finally { if (theme === null) root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme); }
  const url = c.toDataURL("image/jpeg", 0.92);
  return BW ? toGray(url) : url;
}

/** data: ver savePdf en app.js. Devuelve un Blob (opts.format: "a4" o "a5"; opts.bytes: Uint8Array en lugar de Blob). */
export async function makePdf(data, opts = {}) {
  await loadLib();
  G = GEO[opts.format] || GEO.a4; W = G.PW - 2 * G.MX;
  BW = !!opts.bw; MUTED = BW ? "#33373f" : "#5d6573";
  const a5 = G === GEO.a5;
  const arts = [data.entry, ...data.sections.map((s) => s.art), data.closure, data.author.art].filter(Boolean);
  const files = [...new Set(arts.map((a) => a.file))];
  const images = {};
  await Promise.all(files.map(async (f) => { images[f] = await imageData(f); }));

  // en el cuadernillo, título, datos y obra de entrada van en la tapa: el interior empieza por la primera sección
  const content = opts.noHead ? [] : [
    { text: "AsterOrbis", style: "brand" },
    { text: data.title, style: "title" },
    { text: data.meta, style: "meta", margin: [0, 0, 0, 4] },
    { text: data.kind, style: "meta", margin: [0, 0, 0, 6] },
    { canvas: [{ type: "line", x1: 0, y1: 0, x2: W, y2: 0, lineWidth: 0.6, lineColor: LINE }], margin: [0, 2, 0, 2] },
  ];
  if (data.entry && !opts.noHead) {
    const [w, h] = data.entry.size, scale = W / w;
    content.push({ image: images[data.entry.file], width: W, height: h * scale, margin: [0, 8, 0, 4] }, { text: data.entry.caption, style: "caption" });
  }
  data.sections.forEach((s) => {
    if (s.art) {
      if (a5) { content.push(bandA5(s.art, images, { text: s.heading, style: "h2", margin: [0, 0, 0, 0] }), ...s.paragraphs.map((text) => ({ text, style: "p" }))); return; }
      const [first, ...rest] = s.paragraphs;
      const right = [{ text: s.heading, style: "h2", margin: [0, 0, 0, 7] }];
      if (first) right.push({ text: first, style: "p" });
      content.push(band(s.art, images, right), ...rest.map((text) => ({ text, style: "p" })));
    } else {
      content.push({ text: s.heading, style: "h2", headlineLevel: 80 }, ...s.paragraphs.map((text) => ({ text, style: "p" })));
    }
  });
  if (data.closure) {
    const [w, h] = data.closure.size, scale = Math.min(300 / w, 180 / h);
    content.push({ stack: [{ image: images[data.closure.file], width: w * scale, height: h * scale, alignment: "center", margin: [0, 0, 0, 4] }, { text: data.closure.caption, style: "caption", alignment: "center" }], margin: [0, 16, 0, 0], unbreakable: true });
  }
  const who = [{ text: data.author.h, style: "h2", margin: [0, 0, 0, 7] }, { text: data.author.body, style: "p" }, { text: data.author.mother, style: "p" }, { text: data.author.dedication, font: "Display", italics: true, fontSize: 12 }];
  if (a5 && data.author.art) content.push(bandA5(data.author.art, images, who[0]), ...who.slice(1));
  else content.push(data.author.art ? band(data.author.art, images, who) : { stack: who });

  // datos técnicos, en una sola página
  const half = Math.ceil(data.tech.asp.length / 2), col = (rows) => table(data.tech.aspHead, rows, ["*", 30]);
  // en el cuadernillo los datos técnicos siguen sin salto forzado (no deja media página vacía); el título no queda solo al pie
  content.push(a5 ? { text: data.tech.h, style: "h2", margin: [0, 14, 0, 10], headlineLevel: 240 } : { text: data.tech.h, style: "h2", margin: [0, 0, 0, 10], pageBreak: "before" });
  const wheelStack = [data.tech.wheel ? { image: await wheelImage(data.tech.wheel), width: G.wheel, alignment: "center" } : { text: "" }, { text: data.tech.legend || "", style: "caption", alignment: "center", margin: [0, 0, 0, 6] }, { text: data.tech.angles || "", style: "meta", alignment: "center" }];
  if (a5) content.push({ stack: wheelStack, margin: [0, 0, 0, 10], unbreakable: true }, { stack: [table(data.tech.posHead, data.tech.pos, data.tech.posWidths)], margin: [0, 0, 0, 12] });
  else content.push({ columns: [
    { width: G.wheel, stack: wheelStack },
    { width: "*", stack: [table(data.tech.posHead, data.tech.pos, data.tech.posWidths)] },
  ], columnGap: 18, margin: [0, 0, 0, 14] });
  content.push({ text: data.tech.aspectsH, style: "h3", headlineLevel: a5 ? 90 : undefined });
  if (a5) content.push({ stack: [col(data.tech.asp)], margin: [0, 0, 0, 12] });
  else content.push({ columns: [col(data.tech.asp.slice(0, half)), data.tech.asp.length > half ? col(data.tech.asp.slice(half)) : { text: "" }], columnGap: 18, margin: [0, 0, 0, 12] });
  if (data.tech.prov) content.push({ text: data.tech.prov, fontSize: 7.5, lineHeight: 1.25, color: MUTED, margin: [0, 0, 0, 5] });
  content.push({ text: data.disclaimer, fontSize: 7.5, lineHeight: 1.25, color: MUTED, margin: [0, 0, 0, 4] });
  if (data.credit) content.push({ text: data.credit, fontSize: 7.5, color: MUTED });

  const doc = {
    pageSize: { width: G.PW, height: G.PH }, pageMargins: [G.MX, G.MT, G.MX, G.MB], content,
    info: { title: data.title, author: "Bárbara Gutiérrez", creator: "AsterOrbis", producer: "AsterOrbis" },
    defaultStyle: { font: "Body", fontSize: G.fs, lineHeight: 1.36, color: INK },
    styles: {
      brand: { font: "Display", fontSize: 11, characterSpacing: 2.2, color: MUTED, margin: [0, 0, 0, 14] },
      title: { font: "Display", fontSize: G.title, lineHeight: 1.12, margin: [0, 0, 0, 8] },
      meta: { fontSize: 9, lineHeight: 1.2, color: MUTED },
      h2: { font: "Display", fontSize: G.h2, lineHeight: 1.15, margin: [0, 14, 0, 6] },
      h3: { font: "Display", fontSize: 13, margin: [0, 0, 0, 6] },
      p: { margin: [0, 0, 0, 6] },
      caption: { font: "Display", italics: true, fontSize: 8.5, lineHeight: 1.2, color: MUTED },
    },
    // un título nunca queda solo al pie de una página
    pageBreakBefore: (node) => !!node.headlineLevel && node.startPosition.top + node.headlineLevel > G.PH - G.MB,
    footer: (page) => (page === 1 && !opts.noHead ? null : { text: String(page), alignment: "center", fontSize: 8.5, color: MUTED, margin: [0, a5 ? 16 : 20, 0, 0] }),
  };
  return new Promise((ok, fail) => {
    try { const pdf = window.pdfMake.createPdf(doc); if (opts.bytes) pdf.getBuffer((b) => ok(new Uint8Array(b))); else pdf.getBlob(ok); } catch (e) { fail(e); }
  });
}

// ---------------------------------------------------------------- cuadernillo para imprimir (21-12-2026, pedido de Bárbara)
// Informe en A5 (media hoja A4), impuesto en hojas A4 apaisadas que se doblan al medio y se encastran (la primera por fuera).
// Página 1: instrucciones; después, la hoja de tapas (300 g) y las del interior. Doble faz volteando por el lado largo.
// Se abrocha por el lomo (el doblez) o se corta el doblez y se anilla por el margen izquierdo.
let libReady = null;
function loadPdfLib() {
  return libReady ||= new Promise((ok, fail) => {
    if (window.PDFLib) return ok();
    const s = document.createElement("script"); s.src = new URL("vendor/pdf-lib-1.17.1.min.js", base).href;
    s.onload = ok; s.onerror = () => { libReady = null; fail(new Error("pdf_lib")); }; document.head.append(s);
  });
}
const pdfBytes = (doc) => new Promise((ok, fail) => { try { window.pdfMake.createPdf(doc).getBuffer((b) => ok(new Uint8Array(b))); } catch (e) { fail(e); } });

async function coverBytes(data, images) {
  const A5 = GEO.a5, w = A5.PW - 2 * 44;
  const front = [
    { text: "AsterOrbis", font: "Display", fontSize: 12, characterSpacing: 2.4, color: MUTED, margin: [0, 0, 0, 30] },
    { text: data.title, font: "Display", fontSize: 22, lineHeight: 1.12, margin: [0, 0, 0, 10] },
    { text: data.meta, fontSize: 9, lineHeight: 1.25, color: MUTED, margin: [0, 0, 0, 2] },
    { text: data.kind, fontSize: 9, color: MUTED, margin: [0, 0, 0, 22] },
  ];
  if (data.entry) { const [aw, ah] = data.entry.size, sc = Math.min(w / aw, 230 / ah); front.push({ image: images[data.entry.file], width: aw * sc, height: ah * sc, alignment: "center" }); }
  // contratapa solo con texto: la obra de la marca ya acompaña al mito en el interior
  const back = [{ text: " ", margin: [0, 400, 0, 0] }];
  back.push({ text: "AsterOrbis", font: "Display", fontSize: 12, characterSpacing: 2.4, color: MUTED, alignment: "center", margin: [0, 0, 0, 6] },
    { text: "asterorbis.com", fontSize: 9, color: MUTED, alignment: "center", margin: [0, 0, 0, 3] },
    { text: data.credit || "", fontSize: 8, color: MUTED, alignment: "center" });
  return pdfBytes({ pageSize: { width: A5.PW, height: A5.PH }, pageMargins: [44, 56, 44, 44], defaultStyle: { font: "Body", color: INK },
    content: [{ stack: front }, { stack: back, pageBreak: "before" }, { text: "", pageBreak: "before" }, { text: "", pageBreak: "before" }] });
}

// página de notas: título chico arriba y renglones finos hasta el pie
async function notesBytes(label) {
  const A5 = GEO.a5, w = A5.PW - 2 * 40, top = 86, gap = 22, lines = [];
  for (let y = top; y < A5.PH - 60; y += gap) lines.push({ type: "line", x1: 0, y1: y, x2: w, y2: y, lineWidth: 0.4, lineColor: "#b9bdb8" });
  return pdfBytes({ pageSize: { width: A5.PW, height: A5.PH }, pageMargins: [40, 40, 40, 40], defaultStyle: { font: "Body", color: INK },
    content: [{ text: label || "", font: "Display", italics: true, fontSize: 11, color: MUTED, margin: [0, 0, 0, 0] }, { canvas: lines, absolutePosition: { x: 40, y: 0 } }] });
}

async function instructionsBytes(T, sheets) {
  const PW = 841.89, PH = 595.28, blue = "#2f4673";
  const h = (t) => ({ text: t, font: "Display", fontSize: 12.5, color: blue, margin: [0, 8, 0, 3] });
  const li = (arr) => ({ ol: arr.map((t) => ({ text: t, fontSize: 9.4, lineHeight: 1.2, margin: [0, 0, 0, 2.5] })) });
  const ul = (arr) => ({ ul: arr.map((t) => ({ text: t, fontSize: 9.4, lineHeight: 1.2, margin: [0, 0, 0, 2.5] })) });
  const last = 1 + 2 * sheets;
  const fill = (s) => s.replace(/\{last\}/g, last).replace(/\{sheets\}/g, sheets).replace(/\{inner\}/g, sheets - 1);
  const col1 = [
    { text: "AsterOrbis", font: "Display", fontSize: 11, characterSpacing: 2.2, color: MUTED, margin: [0, 0, 0, 8] },
    { text: T.title, font: "Display", fontSize: 20, color: INK, margin: [0, 0, 0, 6] },
    { text: fill(T.intro), fontSize: 9.4, lineHeight: 1.2, margin: [0, 0, 0, 2] },
    h(T.needH), ul(T.need.map(fill)),
    h(T.printH), li(T.print.map(fill)),
  ];
  const col2 = [h(T.foldH), li(T.fold.map(fill)), h(T.bindH), li(T.bind.map(fill)), { text: T.contact, fontSize: 8.8, color: MUTED, margin: [0, 10, 0, 0] }];
  return pdfBytes({ pageSize: { width: PW, height: PH }, pageMargins: [40, 32, 40, 26], defaultStyle: { font: "Body", color: INK },
    content: [{ columns: [{ width: "*", stack: col1 }, { width: "*", stack: col2 }], columnGap: 30 }] });
}

/** Cuadernillo para imprimir. data: como makePdf, más data.print (textos de las instrucciones y de las páginas de notas).
 *  opts.bw: versión en blanco y negro (obras y rueda en grises, grises claros oscurecidos). */
export async function makeBooklet(data, opts = {}) {
  await loadLib(); await loadPdfLib();
  const inner = await makePdf(data, { format: "a5", bytes: true, noHead: true, bw: !!opts.bw });
  const images = {};
  for (const a of [data.entry, data.back].filter(Boolean)) images[a.file] ||= await imageData(a.file);
  const cover = await coverBytes(data, images);
  const { PDFDocument } = window.PDFLib, A5 = GEO.a5, SW = 841.89, SH = 595.28;
  const src = await PDFDocument.load(inner), n0 = src.getPageCount(), n = Math.ceil(n0 / 4) * 4, sheets = n / 4;
  const out = await PDFDocument.create();
  out.setTitle(data.title); out.setAuthor("Bárbara Gutiérrez"); out.setCreator("AsterOrbis");
  const ins = await PDFDocument.load(await instructionsBytes(data.print, sheets + 1));
  for (const p of await out.copyPages(ins, [0])) out.addPage(p);
  const pages = await out.embedPdf(src, src.getPageIndices());
  const cv = await out.embedPdf(await PDFDocument.load(cover), [0, 1, 2, 3]);
  // las páginas que faltan para completar el múltiplo de 4 van al final, con renglones y «Para tus notas» (21-12-2026)
  const notes = n > n0 ? (await out.embedPdf(await PDFDocument.load(await notesBytes(data.print.notes)), [0]))[0] : null;
  const put = (sheet, pg, right) => { if (pg) sheet.drawPage(pg, { x: right ? SW / 2 : 0, y: 0, width: A5.PW, height: A5.PH }); };
  const pg = (k) => (k <= n0 ? pages[k - 1] : notes);
  // tapas: afuera, contratapa | tapa; adentro, en blanco
  { const f = out.addPage([SW, SH]); put(f, cv[1], false); put(f, cv[0], true); out.addPage([SW, SH]); }
  for (let s = 1; s <= sheets; s++) {
    const f = out.addPage([SW, SH]); put(f, pg(n + 2 - 2 * s), false); put(f, pg(2 * s - 1), true);
    const b = out.addPage([SW, SH]); put(b, pg(2 * s), false); put(b, pg(n + 1 - 2 * s), true);
  }
  const blob = new Blob([await out.save()], { type: "application/pdf" });
  BW = false; MUTED = "#5d6573";
  return blob;
}
