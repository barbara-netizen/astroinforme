// 2.7.1 — fórmulas de esqueleto, títulos técnicos, jerga que corrige, elección del mito y prompts.
import assert from "node:assert/strict";
import { styleCheck, describeStyle } from "../src/style.js";
import { THRESHOLDS } from "../../prose_audit.js";
import { PROMPT_INFORME, PROMPT_ANALISIS } from "../src/prompts.js";

const rep = (body, heading = "Un título", id = "synthesis", language = "es") => ({ language, sections: [{ id, heading, body_markdown: body }] });
let g = 0; const group = (name, fn) => { fn(); g++; };

group("fórmulas de la síntesis", () => {
  assert.equal(styleCheck(rep("Lo que reconocés fácilmente como propio es la prisa.")).ok, false);
  assert.equal(styleCheck(rep("En vos conviven dos fuerzas.")).ok, false);
  assert.equal(styleCheck(rep("Reconocés la prisa como tuya.")).ok, true);
});
group("esqueleto con tolerancia", () => {
  assert.equal(styleCheck(rep("Lo que sigue es mi lectura.")).ok, false);
  assert.equal(styleCheck(rep("Solo vos podés saberlo.")).ok, true);
  const two = styleCheck(rep("Solo vos podés saberlo. Y solo vos podés decirlo."));
  assert.equal(two.issues[0].kind, "skeleton"); assert.match(describeStyle(two), /pregunta biográfica/);
  assert.equal(styleCheck(rep("La carta sugiere algo. Tu carta sugiere otra cosa.")).ok, true);
  assert.equal(styleCheck(rep("La carta sugiere algo. Tu carta sugiere otra. La carta sugiere más.")).ok, false);
  assert.equal(styleCheck(rep("Lo singular es que sí. Lo singular es que no.")).ok, false);
});
group("títulos técnicos", () => {
  assert.equal(styleCheck(rep("texto", "Saturno del lado del otro", "relationships")).issues[0].kind, "technical_heading");
  assert.equal(styleCheck(rep("texto", "Júpiter y Saturno, vecinos sin trato en la casa 9", "vocation")).ok, false);
  assert.equal(styleCheck(rep("texto", "Una Luna que se ocupa", "emotional")).ok, false);
  assert.equal(styleCheck(rep("texto", "Lo que leo cuando llueve", "emotional")).ok, true);
  assert.equal(styleCheck(rep("texto", "Venus y Adonis", "myth")).ok, true); // el mito puede nombrar dioses
  assert.equal(styleCheck(rep("text", "Saturn on the other side", "relationships", "en")).ok, false);
});
group("jerga", () => { assert.equal(THRESHOLDS.jargonFixPer1000, 35); });
group("prompts", () => {
  const b = PROMPT_INFORME({ idioma: "x", lang: "es", nombre: "", tratamiento: "", analisis: "{}", carta: "{}" });
  assert.match(b, /Títulos de sección/); assert.match(b, /sin anunciarla/); assert.match(b, /lo singular es que/); assert.match(b, /no las conviertas en frases/);
  assert.match(PROMPT_ANALISIS("{}"), /una lectura que no sea de desvío/);
});
console.log(`OK — estilo 2.7.1: ${g} grupos`);
