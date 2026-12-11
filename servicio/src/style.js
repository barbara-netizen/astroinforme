// ASTROINFORME — control de estilo del informe.
// Detecta fórmulas que el protocolo pide evitar: el contraste retórico «no es X, sino Y» usado como recurso
// habitual, frases hechas y lenguaje de autoayuda o new age. No juzga la calidad: marca patrones concretos
// para pedir una corrección. Un falso positivo solo provoca una revisión; nunca bloquea la entrega.

// Contraste «no X, sino Y»: se tolera una aparición en todo el informe.
const CONTRAST = {
  es: [/\bno\s(?!(?:s[oó]lo|solamente|[uú]nicamente)\b)(?![^.;:!?]{0,80}\bsino\s+tambi[eé]n\b)[^.;:!?]{1,80}?\bsino\b/gi, /\besto no significa\b/gi, /\bno significa\b[^.!?]{1,100}?[;:,]\s*significa\b/gi],
  de: [/\bnicht\s(?!nur\b)(?![^.;:!?]{0,80}\bsondern\s+auch\b)[^.;:!?]{1,80}?\bsondern\b/gi, /\bdas bedeutet nicht\b/gi],
  en: [/\bnot\s(?!only\b|just\b|merely\b)[^.;:!?]{1,60}?,\s*but\b/gi, /\bisn['’]t about\b[^.;:!?]{1,60}?\bit['’]s about\b/gi, /\bthis doesn['’]t mean\b/gi],
};
const CONTRAST_MAX = 1;

// Frases hechas y lenguaje de horóscopo, autoayuda o new age: cualquier aparición se marca.
const CLICHES = {
  es: [
    /\ben un mundo (?:que|donde|en el que)\b/gi, /\bviaje (?:interior|del alma|de autodescubrimiento)\b/gi,
    /\btu (?:verdadero|aut[eé]ntico) (?:yo|ser)\b/gi, /\bni[ñn][oa] interior\b/gi, /\bel universo (?:te|nos)\b/gi,
    /\bdespertar espiritual\b/gi, /\bvibraci[oó]n(?:es)?\b/gi, /\benerg[ií]as? (?:c[oó]smicas?|positivas?|negativas?)\b/gi,
    /\bbrillar con luz propia\b/gi, /\bsin lugar a dudas\b/gi, /\blos astros (?:te |nos )?(?:dicen|indican|anuncian|predicen)\b/gi,
    /\bestá escrito\b/gi, /\btu destino\b/gi, /\babraz(?:ar|á|a) (?:tu|tus) (?:sombra|heridas?)\b/gi, /\btrastorno\b/gi,
    // fórmulas heredadas de instrucciones internas o repetidas entre informes
    /\bquiz[aá] reconozcas\b/gi, /\btal vez conozcas\b/gi, /\bno dice nada comprobable\b/gi, /\blo que la carta sugiere integrar\b/gi,
    /\ben t[eé]rminos de experiencia\b/gi, /\brepartir esta contradicci[oó]n\b/gi, /\bla pregunta que condensa\b/gi, /\blas necesidades en tensi[oó]n\b/gi,
    // preguntas del protocolo convertidas en frases (evaluación del archivo, 11-dic)
    /\breconoc[eé]s (?:f[aá]cilmente |con facilidad )?como propi[oa]s?\b/gi, /\ben (?:vos|tu carta) (?:conviven|viven)\b/gi,
  ],
  de: [
    /\bin einer welt,? in der\b/gi, /\binnere reise\b/gi, /\bdein wahres selbst\b/gi, /\binneres kind\b/gi,
    /\bdas universum\b/gi, /\bspirituelles erwachen\b/gi, /\bschwingung(?:en)?\b/gi, /\bkosmische energie\b/gi,
    /\bdein schicksal\b/gi, /\bdie sterne (?:sagen|zeigen)\b/gi, /\bst[öo]rung\b/gi,
  ],
  en: [
    /\bin a world (?:where|that)\b/gi, /\binner journey\b/gi, /\bjourney of self-discovery\b/gi, /\byour true self\b/gi,
    /\binner child\b/gi, /\bthe universe (?:is|wants|has)\b/gi, /\bspiritual awakening\b/gi, /\bvibrations?\b/gi,
    /\bcosmic energ(?:y|ies)\b/gi, /\byour destiny\b/gi, /\bthe stars (?:say|tell|show)\b/gi, /\bembrace your (?:shadow|wounds?)\b/gi, /\bdisorder\b/gi,
  ],
};

// Fórmulas que se repiten entre informes (esqueleto): se toleran hasta "max" apariciones por grupo (2.7.1).
// La lista se revisa con servicio/scripts/esqueleto.mjs sobre el banco de informes.
const SKELETON = {
  es: [
    { label: "anuncio de la lectura del mito", max: 0, res: [/\blo que sigue es mi lectura\b/gi, /\b(?:as[ií] )?leo (?:en )?esta escena\b/gi, /\bas[ií] leo (?:la|esta) escena\b/gi] },
    { label: "cierre fijo de la pregunta biográfica", max: 1, res: [/\bs[oó]lo vos pod[eé]s\b/gi, /\bla carta no puede (?:responderlo|saberlo|decirlo|contestarlo)\b/gi] },
    { label: "«lo singular es que»", max: 1, res: [/\blo singular (?:es|est[aá] en) que\b/gi] },
    { label: "«la carta sugiere»", max: 2, res: [/\b(?:la|tu) carta sugiere\b/gi] },
  ],
  de: [], en: [],
};

// Títulos de sección con datos técnicos (2.7.1): el título describe la experiencia. No se revisa el título del mito,
// que puede nombrar dioses homónimos de planetas. Sol, Luna, Leo y Libra solo cuentan con mayúscula y fuera del comienzo
// del título (o Sol y Luna al comienzo), porque como sustantivo o verbo común son ambiguos.
const TECH_HEADING = {
  es: /\b(?:Mercurio|Venus|Marte|J[uú]piter|Saturno|Urano|Neptuno|Plut[oó]n|Quir[oó]n|Ascendente|Medio ?Cielo|Descendente|Fondo del Cielo|Aries|Tauro|G[eé]minis|C[aá]ncer|Virgo|Escorpio|Sagitario|Capricornio|Acuario|Piscis|casas? (?:\d+|[IVX]+)\b|cuadratura|oposici[oó]n|conjunci[oó]n|tr[ií]gono|sextil)/i,
  en: /\b(?:Mercury|Venus|Mars|Jupiter|Saturn|Uranus|Neptune|Pluto|Chiron|Ascendant|Midheaven|Descendant|Aries|Taurus|Gemini|Cancer|Virgo|Scorpio|Sagittarius|Capricorn|Aquarius|Pisces|house \d+|\d+(?:st|nd|rd|th) house|square|opposition|conjunction|trine|sextile)\b/i,
  de: /\b(?:Merkur|Venus|Mars|Jupiter|Saturn|Uranus|Neptun|Pluto|Chiron|Aszendent|Medium Coeli|Deszendent|Widder|Stier|Zwillinge|Krebs|Jungfrau|Waage|Skorpion|Sch[üu]tze|Steinbock|Wassermann|Fische|Haus \d+|\d+\. Haus|Quadrat|Opposition|Konjunktion|Trigon|Sextil)\b/i,
};

const fold = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
const ASPECT_WORD = /\b(?:cuadratura|oposici[oó]n|conjunci[oó]n|tr[ií]gono|sextil|square|opposition|conjunction|trine|sextile|Quadrat|Opposition|Konjunktion|Trigon|Sextil)\b/i;
/** Un título técnico está explicado si no nombra aspectos y cada paréntesis trae palabras clave del glosario. */
function glossed(heading, keys) {
  if (!keys || ASPECT_WORD.test(heading)) return false;
  const groups = [...heading.matchAll(/\(([^()]+)\)/g)].map((m) => m[1]);
  return groups.length > 0 && groups.every((g) => { const w = g.split(/\s*[·,]\s*/).filter(Boolean); return w.length >= 1 && w.length <= 2 && w.every((x) => keys.has(fold(x))); });
}

const snippet = (text, i, len) => text.slice(Math.max(0, i - 30), Math.min(text.length, i + len + 30)).replace(/\s+/g, " ").trim();

function findAll(text, regexes) {
  const hits = [];
  for (const re of regexes) { re.lastIndex = 0; let m; while ((m = re.exec(text))) hits.push({ i: m.index, s: m[0] }); }
  return hits.sort((a, b) => a.i - b.i);
}

/** Devuelve {ok, issues:[{kind, count, examples}]} para un informe astroinforme.report/v1. */
/** opts.glossary: {factor: [palabras clave]} del KV; con glosario, un título técnico se acepta si lo explica entre paréntesis. */
export function styleCheck(report, opts = {}) {
  const lang = CONTRAST[report && report.language] ? report.language : "es";
  const text = (report.sections || []).map((s) => `${s.heading || ""}\n${s.body_markdown || ""}`).join("\n\n");
  const issues = [];
  const contrast = findAll(text, CONTRAST[lang]);
  if (contrast.length > CONTRAST_MAX) issues.push({ kind: "contrast_formula", count: contrast.length, examples: contrast.slice(0, 6).map((h) => snippet(text, h.i, h.s.length)) });
  const cl = findAll(text, CLICHES[lang]);
  if (cl.length) issues.push({ kind: "cliche", count: cl.length, examples: cl.slice(0, 8).map((h) => snippet(text, h.i, h.s.length)) });
  for (const g of SKELETON[lang] || []) {
    const hits = findAll(text, g.res);
    if (hits.length > g.max) issues.push({ kind: "skeleton", label: g.label, max: g.max, count: hits.length, examples: hits.slice(0, 6).map((h) => snippet(text, h.i, h.s.length)) });
  }
  const techHeading = (h) => TECH_HEADING[lang].test(h) || (lang === "es" && /(?:\s(?:Sol|Luna|Leo|Libra)|^(?:Sol|Luna))(?![\p{L}])/u.test(h));
  const keys = opts.glossary ? new Set(Object.values(opts.glossary).flat().map(fold)) : null;
  const tech = (report.sections || []).filter((s) => s && s.id !== "myth" && typeof s.heading === "string" && techHeading(s.heading) && !glossed(s.heading, keys)).map((s) => s.heading);
  if (tech.length) issues.push({ kind: "technical_heading", count: tech.length, glossary: !!keys, examples: tech.slice(0, 6) });
  return { ok: issues.length === 0, issues };
}

/** Texto para el pedido de corrección. */
export function describeStyle(style) {
  return style.issues.map((i) => i.kind === "skeleton"
    ? `- Fórmula que se repite entre informes (${i.label}): aparece ${i.count} ${i.count === 1 ? "vez" : "veces"}; ${i.max ? `como mucho ${i.max}` : "no la uses"}. Reescribí esos pasajes con otra construcción, propia de esta carta, sin reemplazarla por otra fórmula fija. Ejemplos:\n${i.examples.map((e) => `  «…${e}…»`).join("\n")}`
    : i.kind === "technical_heading"
    ? `- Títulos de sección que nombran planetas, signos, casas o aspectos (${i.count}). Reescribí cada título para que describa la experiencia; el dato técnico, si hace falta, va en el cuerpo${i.glossary ? ". También podés conservar el factor y explicarlo entre paréntesis con una o dos palabras clave del glosario (los aspectos no van en títulos)" : ""}:\n${i.examples.map((e) => `  «${e}»`).join("\n")}`
    : i.kind === "contrast_formula"
    ? `- La fórmula de contraste «no X, sino Y» (o «esto no significa…») aparece ${i.count} veces; el protocolo pide no usarla como recurso habitual. Reescribí esos pasajes afirmando directamente la interpretación. Ejemplos:\n${i.examples.map((e) => `  «…${e}…»`).join("\n")}`
    : `- Frases hechas o lenguaje de horóscopo, autoayuda o diagnóstico (${i.count}). Reemplazalas por una formulación precisa y propia de esta carta. Ejemplos:\n${i.examples.map((e) => `  «…${e}…»`).join("\n")}`).join("\n");
}
