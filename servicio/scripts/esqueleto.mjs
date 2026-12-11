// Detector de esqueleto entre informes (2.7.1). Uso, sobre una copia local del banco:
//   node servicio/scripts/esqueleto.mjs <carpeta-del-banco> [idioma=es] [proporción mínima=0.25]
// Lista los arranques de oración (3 y 4 palabras) y las frases de 4 palabras que aparecen en una proporción alta de
// informes. Sirve para revisar cada mes la lista SKELETON de src/style.js. No modifica nada ni manda datos a ningún lado.
import fs from "node:fs";
import path from "node:path";

const [dir, lang = "es", minShare = "0.25"] = process.argv.slice(2);
if (!dir) { console.error("Falta la carpeta del banco."); process.exit(1); }

const STOP = new Set("a al algo como con de del el en es esa ese eso esta este esto la las le lo los más mas me mi no o para pero por que se si sin su sus te tu tus un una uno vos y ya the of and to in a is that it you your der die das und ist nicht du dein".split(" "));
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zñ0-9\s]/g, " ").replace(/\s+/g, " ").trim();
const useful = (words) => words.filter((w) => !STOP.has(w)).length >= 1;

function files(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith(".json") ? [path.join(d, e.name)] : []); }

const reports = files(dir).map((f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } })
  .filter((j) => j && j.report && (j.language || j.report.language) === lang);
const counts = { openings: new Map(), phrases: new Map() };
for (const j of reports) {
  const text = (j.report.sections || []).filter((s) => s.id !== "myth").map((s) => s.body_markdown || "").join("\n");
  const seen = { openings: new Set(), phrases: new Set() };
  for (const sentence of text.split(/(?<=[.!?…])\s+|\n+/)) {
    const w = norm(sentence).split(" ").filter(Boolean);
    for (const n of [3, 4]) if (w.length >= n + 2 && useful(w.slice(0, n))) seen.openings.add(w.slice(0, n).join(" "));
    for (let i = 0; i + 4 <= w.length; i++) { const g = w.slice(i, i + 4); if (g.filter((x) => !STOP.has(x)).length >= 2) seen.phrases.add(g.join(" ")); }
  }
  for (const k of ["openings", "phrases"]) for (const g of seen[k]) counts[k].set(g, (counts[k].get(g) || 0) + 1);
}
const min = Math.max(3, Math.ceil(reports.length * +minShare));
console.log(`Informes en «${lang}»: ${reports.length}. Se listan las frases presentes en ${min} o más.`);
for (const [k, title] of [["openings", "Arranques de oración"], ["phrases", "Frases de cuatro palabras"]]) {
  const list = [...counts[k]].filter(([, c]) => c >= min).sort((a, b) => b[1] - a[1]).slice(0, 40);
  console.log(`\n${title}:`);
  for (const [g, c] of list) console.log(`  ${c}/${reports.length}  ${g}`);
  if (!list.length) console.log("  (ninguna)");
}
