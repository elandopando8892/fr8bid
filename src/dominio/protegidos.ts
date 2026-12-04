// Regla I12: eventos que Fr8Bid no lista, no abre y no toca hasta que el
// propietario decida. HDships: 298 participaciones, 5 ofertas, 0 adjudicaciones,
// discrepancia 1 800 frente a 1 900.
export const EVENTOS_PROTEGIDOS = new Set(["5894a5f1-f523-40b1-963e-445ab780b5f9"]);

export function esProtegido(id: unknown): boolean {
  return typeof id === "string" && EVENTOS_PROTEGIDOS.has(id.trim().toLowerCase());
}

// En cualquier lugar del cuerpo (texto, arreglo o clave), sin importar mayúsculas
// ni espacios: un id protegido dentro de ids[], lane_ids[] o una nota tampoco pasa.
export function mencionaProtegido(x: unknown): boolean {
  if (typeof x === "string") return [...EVENTOS_PROTEGIDOS].some((id) => x.toLowerCase().includes(id));
  if (Array.isArray(x)) return x.some(mencionaProtegido);
  if (x && typeof x === "object") return Object.entries(x).some(([k, v]) => mencionaProtegido(k) || mencionaProtegido(v));
  return false;
}

// En las respuestas: ninguna clave (a cualquier profundidad) que contenga un id protegido.
export function sinClavesProtegidas(x: any): any {
  if (Array.isArray(x)) return x.map(sinClavesProtegidas);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (!mencionaProtegido(k)) out[k] = sinClavesProtegidas(v);
    return out;
  }
  return x;
}

// PRIMA (RFx-1021-PRIMAPro): nunca se cierra ni se rechaza desde el chat, y desde
// el 17-nov-2026 queda fuera de todo recordatorio y aviso (correo y WhatsApp), por
// decisión del propietario. Se identifica por folio, en un solo lugar.
const FOLIOS_PRIMA = new Set(["rfx-1021-primapro"]);
export const esPrima = (folio: unknown) => FOLIOS_PRIMA.has(String(folio ?? "").trim().toLowerCase());

export const MOTIVO_SIN_AVISOS = "PRIMA: sin avisos por decisión del propietario";

// Eventos a los que Fr8Bid no prepara intentos, recordatorios ni avisos.
export function eventoSinAvisos(evento: { folio?: unknown } | null | undefined): boolean {
  return esPrima(evento?.folio);
}
