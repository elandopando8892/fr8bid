import { leerMonto } from "./montos.js";

// Lectura con IA de la respuesta de un carrier que llegó por correo o WhatsApp
// (pedido de Jose del 12-nov-2026). La IA solo PROPONE: lo que sale de aquí es
// un borrador que el equipo revisa y confirma en la página del evento. Regla de
// integridad: una tarifa que no aparece tal cual en el texto no se propone.

export type TipoLectura = "oferta" | "rechazo" | "pregunta" | "otro";
export type CanalLectura = "email" | "whatsapp";

// Lo único del evento que viaja a la IA: nunca el objetivo ni otras ofertas.
export interface RutaLectura {
  id: string;
  numero: number;
  origen: string;
  destino: string;
  equipo: string;
  // Solo para comparar en el servidor con la tabla citada del correo; nunca llega a la IA.
  objetivo?: number | null;
}

export interface OfertaLeida {
  rutaId: string;
  tarifa: number | null;
  moneda: "USD" | "MXN" | null;
  /** La lectura encontró la divisa junto a esta tarifa. En lecturas anteriores puede faltar. */
  monedaVerificada?: true;
  vigencia: string | null; // AAAA-MM-DD
  capacidadSemanal: number | null;
  diasTransito: number | null;
  notas: string;
  cita: string; // fragmento del texto de donde salió
  dudas: string[];
}

export interface Lectura {
  tipo: TipoLectura;
  resumen: string;
  ofertas: OfertaLeida[];
  dudas: string[];
}

export const MAX_TEXTO_LECTURA = 12000;
export const MAX_RUTAS_LECTURA = 60;

// Lo que el carrier adjuntó (su cotización en PDF o una captura de pantalla).
export const TIPOS_ADJUNTO = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export type TipoAdjunto = (typeof TIPOS_ADJUNTO)[number];
export interface AdjuntoLectura {
  nombre: string;
  tipo: TipoAdjunto;
  base64: string;
}
export const MAX_ADJUNTOS_LECTURA = 4;
// Entre todos. Vercel corta el cuerpo en 4.5 MB y base64 crece un tercio.
export const MAX_BYTES_ADJUNTOS = 3_000_000;

export const bytesBase64 = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

// Una respuesta de correo trae citada nuestra invitación, con la columna
// «Objetivo»: esos importes son de Marksman, no del carrier, y no deben llegar
// a la IA. Se corta en la primera marca de cita.
const INICIO_CITA = [
  /^\s*>/,
  /^\s*_{8,}\s*$/,
  /^\s*-{2,}\s*(original message|mensaje original|forwarded message|mensaje reenviado)/i,
  /^\s*(from|de):\s.*\S+@\S+/i
];
const ENCABEZADO_CITA = /^\s*(el|on)\s.+/i;
const FIN_ENCABEZADO_CITA = /(escribi[oó]|wrote):?\s*$/i;

export function quitarCitado(original: string): { texto: string; recortado: boolean; citado: string } {
  const lineas = original.split(/\r?\n/);
  let corte = -1;
  for (let i = 0; i < lineas.length && corte < 0; i++) {
    if (INICIO_CITA.some((r) => r.test(lineas[i]))) corte = i;
    // Gmail parte «El lun, 9 nov… escribió:» en dos o tres renglones.
    else if (ENCABEZADO_CITA.test(lineas[i]) && [0, 1, 2].some((k) => FIN_ENCABEZADO_CITA.test(lineas[i + k] ?? ""))) corte = i;
  }
  if (corte < 0) return { texto: original.trim(), recortado: false, citado: "" };
  return { texto: lineas.slice(0, corte).join("\n").trim(), recortado: true, citado: lineas.slice(corte).join("\n") };
}

const AVISA_OFERTA = /propuesta|cotizaci|tarifa|rate|quote|oferta|precio|adjunt/i;

// Algunos carriers contestan editando la tabla citada: cambian la columna donde
// iba nuestro objetivo por su tarifa (JPI en O-I). Se rescatan solo las cifras
// que NO coinciden con el objetivo de esa ruta, y solo si el carrier avisa que
// manda una propuesta; el objetivo mismo nunca sale de aquí. Sin objetivo
// conocido no se puede distinguir y no se rescata nada.
export function tarifasEnCitado(citado: string, rutas: RutaLectura[], propio: string): string[] {
  if (!citado || !AVISA_OFERTA.test(propio)) return [];
  const bloques: { n: number; texto: string }[] = [];
  let actual: { n: number; texto: string } | null = null;
  for (const cruda of citado.split(/\r?\n/)) {
    const linea = cruda.replace(/^\s*(>\s*)+/, "");
    const fila = linea.match(/^(\d{1,2})\t/);
    if (fila) {
      if (actual) bloques.push(actual);
      actual = { n: Number(fila[1]), texto: linea };
    } else if (actual) {
      if (linea.trim() === "") {
        bloques.push(actual);
        actual = null;
      } else actual.texto += ` ${linea}`;
    }
  }
  if (actual) bloques.push(actual);
  const vistas = new Set<number>();
  const salida: string[] = [];
  for (const b of bloques) {
    const ruta = rutas.find((r) => r.numero === b.n);
    if (!ruta || vistas.has(b.n) || typeof ruta.objetivo !== "number") continue;
    const monto = b.texto.match(/(\d[\d.,]*)\s*(USD|MXN)\s*$/i);
    if (!monto) continue;
    const valor = Number(monto[1].replace(/,(?=\d{3}(\D|$))/g, ""));
    if (!Number.isFinite(valor) || valor <= 0 || valor === ruta.objetivo) continue;
    vistas.add(b.n);
    salida.push(`Ruta ${b.n}: ${monto[1]} ${monto[2].toUpperCase()}`);
  }
  return salida;
}

const TIPOS: TipoLectura[] = ["oferta", "rechazo", "pregunta", "otro"];

const texto = (x: unknown, max: number) => (typeof x === "string" ? x.trim().slice(0, max) : "");

function positivo(x: unknown): number | null {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : null;
}

function fechaValida(x: unknown): string | null {
  if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return null;
  const d = new Date(`${x}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x ? null : x;
}

// Ambos cotejos usan las mismas apariciones completas del importe. Nunca se
// asocian los centavos ni la moneda a otra cantidad con la misma parte entera.
function aparicionesDeTarifa(tarifa: number, original: string) {
  const apariciones: { inicio: number; fin: number }[] = [];
  let ambigua = false;
  if (!Number.isFinite(tarifa) || tarifa <= 0 || Math.round(tarifa * 100) / 100 !== tarifa) return { apariciones, ambigua };
  const numeros = /(?<![\d.,])[-−]?\d+(?:[.,]\d+|[ \u00a0\u202f]\d{3}(?!\d))*/g;
  for (const m of original.matchAll(numeros)) {
    const importe = m[0].replace(/\u202f/g, " ");
    // La cifra aislada «1.250» o «1,250» no indica si el separador es de miles
    // o decimal. Ni la IA ni el formato de otra cifra del correo lo confirman.
    if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(importe)) {
      if (Number(importe.replace(/[.,]/, "")) === tarifa || Number(importe.replace(",", ".")) === tarifa) ambigua = true;
    } else if (leerMonto(importe) === tarifa) {
      apariciones.push({ inicio: m.index, fin: m.index + m[0].length });
    }
  }
  return { apariciones, ambigua };
}

export function tarifaEnTexto(tarifa: number, original: string): boolean {
  const { apariciones, ambigua } = aparicionesDeTarifa(tarifa, original);
  return !ambigua && apariciones.length > 0;
}

// Solo texto contiguo en el mismo renglón, con signo $ opcional. Sin frases
// intermedias, sin tomar como evidencia el encabezado ni la tarifa anterior.
type MonedaMencionada = "USD" | "MXN" | "CAD" | "otra moneda";
// Primero la denominación completa: «Canadian dollars» contiene «dollars».
const cad = /cad(?:[ \t\u00a0\u202f]+(?:d[oó]lar(?:es)?|dollars?))?|(?:ca|c)[ \t\u00a0\u202f]*\$|canadian[ \t\u00a0\u202f]+dollars?|(?:d[oó]lar(?:es)?|dollars?)[ \t\u00a0\u202f]+(?:cad|canadienses?|de[ \t\u00a0\u202f]+canad[aá]|\(cad\))/.source;
const dolar = /(?:d[oó]lar(?:es)?|dollars?)/.source;
const dolarEU = String.raw`(?:(?:u\.?s\.?|american)[^\S\r\n]+${dolar}|${dolar}[^\S\r\n]+(?:estadounidenses?|americanos?|de (?:los )?(?:estados unidos|ee\.? ?uu\.?|eua)|\(?usd\)?))`;
const usd = /usd|u\.s\.d\.?|us[ \t\u00a0\u202f]*\$/.source;
// Una denominación calificada o un código extranjero prevalece sobre «dólares».
const codigoOtroDolar = /aud|bbd|bmd|bnd|bsd|bzd|fjd|gyd|hkd|jmd|kyd|lrd|nad|nzd|sbd|sgd|srd|ttd|twd|xcd|zwl/.source;
const regionDolar = /australian|barbadian|bermudan|bermudian|brunei|bahamian|belize(?:an)?|fijian|guyan(?:a)?ese|hong kong|jamaican|cayman islands?|liberian|namibian|new zealand|solomon islands?|singapore(?:an)?|surinamese|trinidad (?:and|&) tobago|(?:new )?taiwan(?:ese)?|east caribbean|zimbabwean/.source;
const adjetivoDolar = /australianos?|barbadenses?|bermudeñ[oa]s?|bruneanos?|bahameñ[oa]s?|beliceñ[oa]s?|fiyianos?|guyan[eé]s(?:es)?|hongkon[eé]s(?:es)?|jamaicanos?|liberianos?|namibios?|neozeland[eé]s(?:es)?|salomonenses?|singapurenses?|surinam[eé]s(?:es)?|taiwan[eé]s(?:es)?|zimbabuenses?/.source;
const otroDolar = String.raw`(?:(?:${codigoOtroDolar})|(?:a|au|nz|hk|sg|nt)\$|(?:${regionDolar})[^\S\r\n]+${dolar}|${dolar}[^\S\r\n]+(?:${adjetivoDolar}|(?:de|del) [\p{L}]+(?: [\p{L}]+){0,3}|\(?(?:${codigoOtroDolar})\)?))`;
const mxn = /mxn|mx[ \t\u00a0\u202f]*\$|mexican[^\S\r\n]+pesos?|pesos?[^\S\r\n]+(?:mexicanos?|de m[eé]xico|\(?mxn\)?)/.source;
const denominacionGenerica = String.raw`(?:${dolar}|dlls?|pesos?|m\.?[^\S\r\n]*n\.?|moneda[^\S\r\n]+nacional)`;
const nombreGenericoSolo = new RegExp(`^${denominacionGenerica}$`, "iu");
const nombreSinIdentificar = String.raw`(?:${denominacionGenerica}(?:[^\S\r\n]+[\p{L}]+)?|(?!(?:en|es|son|in|is|of)\b)[\p{L}]+[^\S\r\n]+(?:dollars?|pesos?))`;
// Otras divisas llamadas «peso». Una denominación calificada prevalece sobre «pesos».
const paisPeso = /argentinos?|colombianos?|chilenos?|cubanos?|dominicanos?|filipinos?|uruguayos?|de (?:argentina|colombia|chile|cuba|rep[uú]blica dominicana|filipinas|uruguay)/.source;
const otroPeso = String.raw`(?:pesos?\s+(?:${paisPeso}|\(?(?:ars|clp|cop|cup|cuc|dop|php|uyu)\)?)|(?:argentine|argentinian|chilean|colombian|cuban|dominican|philippine|uruguayan)\s+pesos?|ars|clp|cop|cup|cuc|dop|php|uyu)`;
// Divisas que esta captura no admite (solo USD y MXN). «pounds» a secas es peso de carga: solo cuenta
// con «sterling» o «british».
// «TRY» (lira turca) no está: sin distinguir mayúsculas choca con el verbo «try» («We can try 1750 USD»).
const otraDivisa = /eur|gbp|chf|jpy|cny|rmb|brl|inr|krw|sek|nok|dkk|pln|czk|huf|zar|aed|ils|gtq|hnl|nio|crc|ves|pyg|rub|thb|myr|idr|vnd|pkr|bdt|egp|ngn|kes|qar|kwd|rsd|uah|kzt|rupees?|rupias?|rupiahs?|rubles?|rublos?|dinars?|dinares?|dirhams?|ringgits?|baht|shekels?|sh[eé]quel(?:es)?|z[lł]otys?|z[lł]otych|kron(?:as?|or|er|e)|korunas?|forints?|dongs?|nairas?|riyals?|riales?|rials?|hryvnias?|tenge|liras?|lire|euros?|(?:british[ \t]+)?pounds?[ \t]+sterling|british[ \t]+pounds?|libras?[ \t]+esterlinas?|swiss[ \t]+francs?|francos?[ \t]+suizos?|yen|yuan|reais|quetzales?|lempiras?|bol[ií]vares?/.source;
const etiquetaMoneda = String.raw`(?:\b(?:(?<CAD>${cad})|(?<dolarEU>${dolarEU})|(?<otra>${otroDolar}|${otroPeso}|${otraDivisa}|mxp)|(?<USD>${usd})|(?<MXN>${mxn})|(?<generica>${nombreSinIdentificar}))(?![\p{L}\p{N}])|(?<simbolo>[€£₹₩]))`;
const etiquetasEnTexto = new RegExp(etiquetaMoneda, "giu");
const espacioMoneda = /[ \t\u00a0\u202f]*/.source;
const monedaAntes = new RegExp(etiquetaMoneda + espacioMoneda + "(?:\\$" + espacioMoneda + ")?$", "iu");
const monedaDespues = new RegExp("^" + espacioMoneda + "(?:\\$" + espacioMoneda + ")?" + etiquetaMoneda, "iu");
// Un conector explícito puede quedar al borde del renglón en un correo. La
// coma por sí sola, o una línea en blanco, no enlazan dos renglones.
const juntoAlConector = espacioMoneda + "(?:(?:\\r\\n|[\\r\\n])" + espacioMoneda + ")?";
const conectorExplicito = /(?:[/|]|\b(?:o(?: bien)?|u|or|y\/o|and\/or|y|and)\b)/.source;
const enlaceMonedas = `(?:${espacioMoneda}(?:,)?${juntoAlConector}${conectorExplicito}${juntoAlConector}|${espacioMoneda},${espacioMoneda})`;
const enlaceAntes = new RegExp(enlaceMonedas + "$", "iu");
const enlaceDespues = new RegExp("^" + enlaceMonedas, "iu");

// «USD o MXN 1750» y «1750 USD/MXN» comparten el importe. En cambio, en
// «1750 USD o MXN 2000» la segunda moneda lleva su propia cifra.
function alternativasDeMoneda(resto: string, antes: boolean): string[] {
  const etiquetas: string[] = [];
  while (resto) {
    const enlace = resto.match(antes ? enlaceAntes : enlaceDespues)?.[0];
    if (!enlace) break;
    const siguiente = antes ? resto.slice(0, -enlace.length) : resto.slice(enlace.length);
    const etiqueta = siguiente.match(antes ? monedaAntes : monedaDespues)?.[0];
    if (!etiqueta) break;
    resto = antes ? siguiente.slice(0, -etiqueta.length) : siguiente.slice(etiqueta.length);
    if (antes ? /\d[ \t\u00a0\u202f$]*$/.test(resto) : /^[ \t\u00a0\u202f$]*[-−]?\d/.test(resto)) break;
    etiquetas.push(etiqueta);
  }
  return etiquetas;
}

function evidenciaDeMoneda(tarifa: number, original: string) {
  const { apariciones, ambigua } = aparicionesDeTarifa(tarifa, original);
  const monedas = new Set<MonedaMencionada>();
  let sinEtiqueta = 0;
  let denominacionIncierta = false;
  for (const { inicio, fin } of apariciones) {
    const antes = original.slice(Math.max(0, inicio - 40), inicio).match(monedaAntes)?.[0];
    const despues = original.slice(fin, fin + 40).match(monedaDespues)?.[0];
    // Si una sola etiqueta queda entre dos cifras (p. ej. «1750 USD 1750.50»),
    // no queda acreditado a cuál corresponde. No la prestes a ambos montos.
    const antesCompite = antes && /\d[ \t\u00a0\u202f$]*$/.test(original.slice(Math.max(0, inicio - antes.length - 40), inicio - antes.length));
    const despuesCompite = despues && /^[ \t\u00a0\u202f$]*[-−]?\d/.test(original.slice(fin + despues.length));
    const etiquetas = [antesCompite ? null : antes, despuesCompite ? null : despues].filter((e): e is string => Boolean(e));
    const alternativas = [
      ...(antes && !antesCompite ? alternativasDeMoneda(original.slice(0, inicio - antes.length), true) : []),
      ...(despues && !despuesCompite ? alternativasDeMoneda(original.slice(fin + despues.length), false) : []),
    ];
    const especificas = new Set<MonedaMencionada>();
    const genericas: string[] = [];
    for (const etiqueta of [...etiquetas, ...alternativas]) {
      const identificadas = monedasEnTexto(etiqueta);
      if (!identificadas.size) genericas.push(etiqueta);
      for (const moneda of identificadas) especificas.add(moneda);
    }
    if (alternativas.length && genericas.length) denominacionIncierta = true;
    if (!especificas.size) sinEtiqueta++;
    // Un nombre genérico por sí solo no identifica el país. Si rodea al
    // mismo importe junto con un código, ambos deben designar la misma familia.
    for (const nombre of genericas) {
      const esDolar = /d[oó]lar|dollar|dll/i.test(nombre);
      const coincide = esDolar ? especificas.has("USD") || especificas.has("CAD") : especificas.has("MXN");
      if (!coincide || !nombreGenericoSolo.test(nombre.trim())) denominacionIncierta = true;
    }
    for (const moneda of especificas) monedas.add(moneda);
  }
  return { cantidad: apariciones.length, sinEtiqueta, monedas, ambigua, denominacionIncierta };
}

export function monedasJuntoATarifa(tarifa: number, original: string): Set<MonedaMencionada> {
  const evidencia = evidenciaDeMoneda(tarifa, original);
  return evidencia.ambigua || evidencia.sinEtiqueta || evidencia.denominacionIncierta ? new Set() : evidencia.monedas;
}

// Qué monedas menciona el texto. «$» solo no dice cuál (en México es peso y dólar).
export function monedasEnTexto(original: string): Set<MonedaMencionada> {
  const out = new Set<MonedaMencionada>();
  for (const etiqueta of original.matchAll(etiquetasEnTexto)) {
    if (etiqueta.groups!.generica) continue;
    out.add(etiqueta.groups!.otra || etiqueta.groups!.simbolo ? "otra moneda" : etiqueta.groups!.CAD ? "CAD" : etiqueta.groups!.MXN ? "MXN" : "USD");
  }
  return out;
}

// Cuando también hay archivos, una cifra o una cita histórica no atribuyen al
// cuerpo la oferta actual. Exige que el propio correo la formule en esa frase.
function citaDeOfertaActual(cuerpo: string, cita: string, tarifa: number, moneda: "USD" | "MXN"): boolean {
  const normalizar = (s: string) => s.replace(/\s+/gu, " ").trim().toLowerCase();
  const fragmento = normalizar(cita);
  if (!fragmento || !normalizar(cuerpo).includes(fragmento) || !monedasJuntoATarifa(tarifa, fragmento).has(moneda)) return false;
  const frases = cuerpo.split(/[;!?\r\n]+|\.(?=\s|$)/u).map(normalizar).filter(Boolean);
  const archivo = /\b(?:pdf|adjunt[oa]s?|anex[oa]s?|attachment|attached|spreadsheet|excel)\b/u;
  const tarifaEnArchivo = frases.some((f) => archivo.test(f) && /\b(?:tarifas?|cotizaci[oó]n|ofertas?|propuestas?|precios?|rates?|quotes?|offers?|proposals?|pric(?:e|es|ing))\b/u.test(f));
  if (tarifaEnArchivo) return false;
  const historica = /\b(?:anterior(?:es)?|hist[oó]ric[oa]s?|pasad[oa]s?|prev[ií][oa]s?|antes|pag[aá]bamos|previous|historical|old|last|formerly)\b/u;
  const afirmaOferta = /\b(?:cotizo|cotizamos|ofrezco|ofrecemos|ofertamos|(?:nuestra|nueva|actual|our|new|current)\s+(?:tarifa|cotizaci[oó]n|oferta|precio|rate|quote|offer|price))\b|^(?:tarifa|precio|oferta|rate|quote|price)\s*[:$\d]/u;
  return frases.some((f) => (f.includes(fragmento) || fragmento.includes(f)) && !historica.test(f) &&
    afirmaOferta.test(f) && monedasJuntoATarifa(tarifa, f).has(moneda));
}

// Una moneda escrita debe sostenerse en cada aparición del importe que podría
// ser la oferta. La cita propuesta por la IA tampoco desambigua cuál es la actual.
function monedaParaCaptura(tarifa: number, propuesta: unknown, evidencia: ReturnType<typeof evidenciaDeMoneda>, original: string, cita: string, conAdjuntos: boolean, dudas: string[]): "USD" | "MXN" | null {
  // El mismo precio puede aparecer en el historial del correo y en el PDF actual.
  // Para atribuir la cita al cuerpo deben encontrarse allí el fragmento completo y,
  // en ese fragmento, tanto la cifra como la moneda que se quiere precargar.
  if (conAdjuntos) {
    if (!evidencia.cantidad || (propuesta !== "USD" && propuesta !== "MXN") || !citaDeOfertaActual(original, cita, tarifa, propuesta)) {
      dudas.push("Comprueba la moneda junto al importe en el archivo adjunto y elígela antes de guardar.");
      return null;
    }
  }
  if (evidencia.denominacionIncierta) {
    dudas.push("La denominación no identifica la moneda de esta tarifa: elige la moneda a mano.");
    return null;
  }
  if (evidencia.cantidad > 1 && evidencia.sinEtiqueta) {
    dudas.push(`El importe ${tarifa} aparece varias veces y falta identificar la moneda de esta oferta: elígela a mano.`);
    return null;
  }
  const junto = evidencia.monedas;
  if (junto.has("otra moneda")) {
    dudas.push("La denominación del importe corresponde a otra moneda. Confirma el importe y la moneda con el carrier antes de guardar.");
    return null;
  }
  if (junto.has("CAD")) {
    dudas.push("El importe aparece en CAD. Esta captura admite USD o MXN: verifica el importe y la moneda con el carrier antes de guardar.");
    return null;
  }
  if (junto.size > 1) {
    dudas.push(`El importe ${tarifa} aparece con más de una moneda: elige la moneda a mano.`);
    return null;
  }
  if (propuesta !== "USD" && propuesta !== "MXN") {
    dudas.push("Elige la moneda de la oferta antes de guardar.");
    return null;
  }
  const enTexto = monedasEnTexto(original);
  for (const indicada of junto) enTexto.add(indicada);
  if (junto.has(propuesta)) {
    if (enTexto.size > 1) dudas.push("El texto menciona varias monedas: confirma la de esta ruta.");
    return propuesta;
  }
  if (enTexto.size) {
    dudas.push(enTexto.has(propuesta)
      ? `El texto dice ${propuesta} en otra parte, pero no junto a ${tarifa}: elige la moneda a mano.`
      : `La IA propuso ${propuesta}, pero el texto habla de ${[...enTexto].join(" y ")}: elige la moneda a mano.`);
    return null;
  }
  // Una única cifra sin denominación mantiene la advertencia de moneda supuesta.
  dudas.push(`El texto no dice la moneda; la IA supuso ${propuesta}. Confírmala antes de guardar.`);
  return propuesta;
}

// Limpia lo que devolvió la IA. Todo lo que no se puede sostener con el texto o
// con las rutas del evento se quita y se avisa en `dudas`.
// Con adjuntos la tarifa puede venir del archivo: no se puede comprobar contra
// el texto, así que se propone y se pide compararla con el archivo.
export function aceptarLectura(original: string, rutas: RutaLectura[], cruda: any, conAdjuntos = false): Lectura {
  const dudas: string[] = (Array.isArray(cruda?.dudas) ? cruda.dudas : []).map((x: unknown) => texto(x, 200)).filter(Boolean).slice(0, 8);
  const porId = new Map(rutas.map((r) => [r.id, r]));
  const vistas = new Set<string>();
  const ofertas: OfertaLeida[] = [];
  for (const o of Array.isArray(cruda?.ofertas) ? cruda.ofertas : []) {
    const ruta = porId.get(String(o?.ruta_id ?? ""));
    if (!ruta) {
      dudas.push("La IA propuso una ruta que no es de este evento; se descartó.");
      continue;
    }
    if (vistas.has(ruta.id)) {
      dudas.push(`La IA propuso más de una tarifa para la ruta ${ruta.numero}; revisa el texto.`);
      continue;
    }
    vistas.add(ruta.id);
    const propias: string[] = (Array.isArray(o?.dudas) ? o.dudas : []).map((x: unknown) => texto(x, 200)).filter(Boolean).slice(0, 5);
    let tarifa = positivo(o?.tarifa);
    // Más de dos decimales no es un importe: se cotejaría redondeado y se guardaría otro.
    if (tarifa !== null && Math.round(tarifa * 100) / 100 !== tarifa) {
      propias.push(`La IA propuso ${tarifa}, que no es un importe con centavos: captúralo a mano.`);
      tarifa = null;
    }
    const evidencia = tarifa !== null ? evidenciaDeMoneda(tarifa, original) : null;
    const importeEnTexto = Boolean(evidencia?.cantidad);
    if (evidencia?.ambigua) {
      propias.push("El importe tiene un separador que puede indicar miles o decimales. Confirma el importe con el carrier y captúralo a mano.");
      tarifa = null;
    } else if (tarifa !== null && !importeEnTexto) {
      if (conAdjuntos) propias.push("La tarifa sale del archivo adjunto: compárala con el archivo antes de guardar.");
      else {
        propias.push(`La IA propuso ${tarifa}, pero ese número no aparece en el texto: captúralo a mano.`);
        tarifa = null;
      }
    }
    const cita = typeof o?.cita === "string" ? o.cita.trim() : "";
    const moneda = tarifa !== null && evidencia ? monedaParaCaptura(tarifa, o?.moneda, evidencia, original, cita, conAdjuntos, propias) : null;
    if (o?.vigencia && !fechaValida(o.vigencia)) propias.push("La vigencia no se pudo leer como fecha.");
    ofertas.push({
      rutaId: ruta.id,
      tarifa,
      moneda,
      ...(moneda && evidencia?.monedas.has(moneda) ? { monedaVerificada: true as const } : {}),
      vigencia: fechaValida(o?.vigencia),
      capacidadSemanal: positivo(o?.capacidad_semanal),
      diasTransito: positivo(o?.dias_transito),
      notas: texto(o?.notas, 500),
      cita: texto(o?.cita, 300),
      dudas: propias
    });
  }
  let tipo: TipoLectura = TIPOS.includes(cruda?.tipo) ? cruda.tipo : "otro";
  // Sin una sola tarifa sostenida por el texto no es una oferta capturable.
  if (tipo === "oferta" && !ofertas.some((o) => o.tarifa !== null)) {
    dudas.push(conAdjuntos ? "No se encontró una tarifa clara en el texto ni en los archivos." : "No se encontró una tarifa clara en el texto.");
    if (!ofertas.length) tipo = "otro";
  }
  return { tipo, resumen: texto(cruda?.resumen, 400), ofertas, dudas };
}

// Correo del carrier que Rateware trae de Gmail (get_rfx_carrier_reply,
// 13-nov-2026): llena el texto y los archivos sin pegar ni descargar nada.
// Solo pasan PDF e imágenes dentro de los límites de la lectura; lo demás se
// nombra para que el equipo sepa qué no leyó la IA (por ejemplo, un Excel).
export interface AnexoTexto {
  nombre: string;
  texto: string;
}
export const MAX_ANEXOS_TEXTO = 3;

export interface CorreoTraido {
  texto: string;
  // Correos adjuntos (.eml) que Rateware ya convirtió a texto.
  anexos: AnexoTexto[];
  adjuntos: AdjuntoLectura[];
  omitidos: string[];
  de: string | null;
  asunto: string | null;
  en: string | null;
}

export function correoParaLectura(crudo: any): CorreoTraido {
  const omitidos: string[] = (Array.isArray(crudo?.skipped_attachments) ? crudo.skipped_attachments : []).map((a: any) => texto(a?.filename, 120) || "archivo");
  const adjuntos: AdjuntoLectura[] = [];
  let bytes = 0;
  for (const a of Array.isArray(crudo?.attachments) ? crudo.attachments : []) {
    const nombre = texto(a?.filename, 120) || "archivo";
    const b64 = typeof a?.base64 === "string" ? a.base64 : "";
    const tamano = bytesBase64(b64);
    if (!TIPOS_ADJUNTO.includes(a?.mime_type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || adjuntos.length >= MAX_ADJUNTOS_LECTURA || bytes + tamano > MAX_BYTES_ADJUNTOS) {
      omitidos.push(nombre);
      continue;
    }
    bytes += tamano;
    adjuntos.push({ nombre, tipo: a.mime_type, base64: b64 });
  }
  const anexos: AnexoTexto[] = (Array.isArray(crudo?.attached_emails) ? crudo.attached_emails : [])
    .map((a: any) => ({ nombre: texto(a?.filename, 120) || "correo adjunto", texto: typeof a?.text === "string" ? a.text.trim().slice(0, MAX_TEXTO_LECTURA) : "" }))
    .filter((a: AnexoTexto) => a.texto)
    .slice(0, MAX_ANEXOS_TEXTO);
  return {
    texto: typeof crudo?.text === "string" ? crudo.text.slice(0, MAX_TEXTO_LECTURA) : "",
    anexos,
    adjuntos,
    omitidos,
    de: texto(crudo?.from, 200) || null,
    asunto: texto(crudo?.subject, 300) || null,
    en: texto(crudo?.at, 40) || null
  };
}
