// Montos que escribe una persona (carrier o equipo). Una sola regla para el Bid Room,
// la captura del equipo y la lectura con IA: «17,50» es 17.50, nunca 1 750.
/**
 * "17,200", "17200.00" and "17 200" are the same number; "17,50" and
 * "1.234,56" use the comma as the decimal mark (common in Mexico). A comma
 * followed by exactly three digits is a thousands separator; a lone dot followed
 * by exactly three digits ("17.200") is ambiguous, and more than two decimals
 * is not money. Anything
 * ambiguous or malformed is NaN, never a guess. Blank is no number.
 */
export function leerMonto(value: string): number | null {
  return leerNumero(value, 2);
}

const CODIGOS = /USD|MXN|CAD/gi;

/** La moneda escrita junto al monto («17500 MXN», «MXN $17,500», «17500 mxn $»), si la hay. */
export function monedaEscrita(value: string): "USD" | "MXN" | "CAD" | null {
  const codigos = new Set((String(value ?? "").match(CODIGOS) || []).map((c) => c.toUpperCase()));
  return codigos.size === 1 ? ([...codigos][0] as "USD" | "MXN" | "CAD") : null;
}

/** «17500 MXN» con USD elegido: se dice antes de guardar, nunca se guarda en la moneda equivocada. */
export function monedaDistinta(texto: string, elegida: string): string | null {
  const escrita = monedaEscrita(texto);
  return escrita && elegida && escrita !== elegida.toUpperCase() ? `Escribiste ${escrita} pero la moneda elegida es ${elegida}: corrige una de las dos.` : null;
}

/**
 * Cualquier número que escribe una persona (cargas, peso, porcentaje) con las mismas
 * reglas de separadores que leerMonto; `decimales` limita la precisión (los importes, a centavos).
 */
export function leerNumero(value: string, decimales = Infinity): number | null {
  // Un espacio entre dígitos solo vale como separador de miles («17 200»); «17 50» no es un número.
  const sinMoneda = String(value ?? "").replace(/\u00a0/g, " ").replace(/\$/g, " ").replace(/\b(USD|MXN|CAD)\b/gi, " ").trim();
  if (/\d\s+\d/.test(sinMoneda) && !/^-?\d{1,3}(\s\d{3})+([.,]\d+)?$/.test(sinMoneda)) return NaN;
  const crudo = String(value ?? "").replace(/[\s$\u00a0]/g, "");
  const codigos = new Set((crudo.match(CODIGOS) || []).map((c) => c.toUpperCase()));
  // Una sola moneda, al principio o al final; dos monedas distintas no son un monto.
  if (codigos.size > 1) return NaN;
  let text = crudo.replace(/^(USD|MXN|CAD)/i, "").replace(/(USD|MXN|CAD)$/i, "");
  if (!text) return crudo ? NaN : null;
  const commas = (text.match(/,/g) || []).length;
  const dots = (text.match(/\./g) || []).length;
  if (commas && dots) {
    // The last separator is the decimal mark: "1,234.56" or "1.234,56".
    const decimal = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const thousands = decimal === "," ? "." : ",";
    if ((text.match(new RegExp(`\\${decimal}`, "g")) || []).length > 1) return NaN;
    const [whole, frac] = text.split(decimal);
    if (!new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})*$`).test(whole)) return NaN;
    text = `${whole.split(thousands).join("")}.${frac}`;
  } else if (commas) {
    // «0,125» es cero coma ciento veinticinco: un cero no lleva separador de miles.
    if (/^-?0,\d+$/.test(text)) text = text.replace(",", ".");
    else if (/^\d{1,3}(,\d{3})+$/.test(text)) text = text.replace(/,/g, "");
    else if (commas === 1 && /^\d+,\d{1,2}$/.test(text)) text = text.replace(",", ".");
    else return NaN;
  } else if (dots === 1 && /^[1-9]\d{0,2}\.\d{3}$/.test(text)) {
    // «0.125» no es ambiguo: un cero no lleva separador de miles.
    // "17.200": seventeen thousand two hundred, or seventeen point two? Ask, don't guess.
    return NaN;
  } else if (dots > 1) {
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, "");
    else return NaN;
  }
  // Importes hasta centavos: «1750.999» se mostraría 1,751 y se enviaría otro importe.
  const m = /^-?\d+(?:\.(\d+))?$/.exec(text);
  if (!m || (m[1] ?? "").length > decimales) return NaN;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}


/**
 * Una cantidad que no es dinero (días de tránsito, capacidad, distancia, unidades): ahí
 * «1,125» puede ser 1 125 o 1.125 y no hay vista previa que lo aclare, así que una coma
 * seguida de tres cifras se pide de otra forma («1125» o «1.1250»), igual que «1.125».
 */
export function leerCantidad(value: string): number | null {
  const texto = String(value ?? "").replace(/[\s\u00a0]/g, "");
  if (/^[1-9]\d{0,2},\d{3}$/.test(texto)) return NaN;
  return leerNumero(value);
}
