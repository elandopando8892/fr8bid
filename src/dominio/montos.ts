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
  let text = String(value ?? "").replace(/[\s$\u00a0]/g, "").replace(/(USD|MXN|CAD)$/i, "");
  if (!text) return null;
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
    if (/^\d{1,3}(,\d{3})+$/.test(text)) text = text.replace(/,/g, "");
    else if (commas === 1 && /^\d+,\d{1,2}$/.test(text)) text = text.replace(",", ".");
    else return NaN;
  } else if (dots === 1 && /^\d{1,3}\.\d{3}$/.test(text)) {
    // "17.200": seventeen thousand two hundred, or seventeen point two? Ask, don't guess.
    return NaN;
  } else if (dots > 1) {
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, "");
    else return NaN;
  }
  // Hasta centavos: «1750.999» se mostraría 1,751 y se enviaría otro importe.
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return NaN;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}

/** La moneda escrita junto al monto («17500 MXN»), si la hay. */
export function monedaEscrita(value: string): "USD" | "MXN" | "CAD" | null {
  const m = /(USD|MXN|CAD)\s*$/i.exec(String(value ?? "").trim());
  return m ? (m[1].toUpperCase() as "USD" | "MXN" | "CAD") : null;
}
