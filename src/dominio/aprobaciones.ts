// Bandeja «Por aprobar» (P3 del rol de Procurement, 5-dic-2026; Jose: «y dale con P3»).
// Un agente deja una acción preparada (una herramienta preparar_* del MCP, sus argumentos y el
// motivo) con la vista previa que vio. Nada se ejecuta al dejarla: el propietario la abre en
// Fr8Bid, la acción se vuelve a preparar en SU sesión y solo su «Aprobar» la confirma.
// Si lo que se va a hacer ya no es lo que vio el agente (otra huella), la solicitud vence.
// Rateware guarda las solicitudes (fr8bid_pending_approvals).

export const HERRAMIENTAS_APROBABLES = [
  "preparar_intentos", "preparar_ya_respondio", "preparar_captura", "preparar_revision",
  "preparar_invitacion", "preparar_cambio_evento", "preparar_reapertura_evento", "preparar_whatsapp_intento",
  // P4 del evento (11-dic-2026): el MCP ya no confirma, así que vuelven al chat por la bandeja (rateware#por-aprobar-p4).
  "preparar_publicacion", "preparar_modelos_aceptados", "preparar_objetivo_ruta", "preparar_archivar"
] as const;
export type HerramientaAprobable = typeof HERRAMIENTAS_APROBABLES[number];
export const esAprobable = (x: unknown): x is HerramientaAprobable =>
  typeof x === "string" && (HERRAMIENTAS_APROBABLES as readonly string[]).includes(x);

export const LIGA_POR_APROBAR = "https://fr8bid.heymarksman.com/por-aprobar";
/** Lo que el botón «Aprobar» deja como frase_ok: una afirmación explícita que confirmar acepta. */
export const FRASE_APROBAR = "confirmo";
/** clientId con el que la página firma y confirma (distinto de Claude y de ChatGPT). */
export const CLIENTE_WEB = "fr8bid-web-por-aprobar";

export type EstadoSolicitud = "pending" | "approved" | "rejected" | "expired" | "failed" | "uncertain";
export type Decision = Exclude<EstadoSolicitud, "pending">;

/** Qué hace cada herramienta, en palabras de la bandeja. */
export const QUE_HACE: Record<HerramientaAprobable, string> = {
  preparar_intentos: "Dejar en la Cola de Rateware el siguiente intento por correo",
  preparar_ya_respondio: "Marcar que el carrier ya respondió",
  preparar_captura: "Capturar una oferta que llegó por otro canal",
  preparar_revision: "Marcar «Revisado» a un carrier",
  preparar_invitacion: "Invitar por tandas",
  preparar_cambio_evento: "Extender el plazo",
  preparar_reapertura_evento: "Reabrir el evento",
  preparar_whatsapp_intento: "Mandar un WhatsApp con la plantilla aprobada",
  preparar_publicacion: "Publicar el borrador del evento",
  preparar_modelos_aceptados: "Cambiar los modelos comerciales aceptados",
  preparar_objetivo_ruta: "Cambiar el objetivo de una ruta",
  preparar_archivar: "Archivar el evento"
};

export const ETIQUETA_ESTADO: Record<EstadoSolicitud, string> = {
  pending: "Por aprobar", approved: "Aprobada", rejected: "Descartada", expired: "Vencida", failed: "No se aplicó", uncertain: "Sin confirmar"
};

/** Resultado de confirmar → decisión que se guarda en la bandeja. Lo dudoso nunca cuenta como aprobado. */
export function decisionDeResultado(estado: unknown): Decision {
  if (estado === "aplicada") return "approved";
  if (estado === "rechazada" || estado === "sin_efecto") return "failed";
  return "uncertain";
}

/** Lee la huella (h) de un confirmacion_id sin verificarlo: solo para comparar dos vistas previas. */
export function huellaDeConfirmacion(token: unknown): string | null {
  if (typeof token !== "string") return null;
  const partes = token.split(".");
  if (partes.length !== 3) return null;
  try {
    const b64 = partes[1].replace(/-/g, "+").replace(/_/g, "/");
    const binario = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="));
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(binario, (c) => c.charCodeAt(0))));
    return typeof json?.h === "string" && /^[0-9a-f]{64}$/.test(json.h) ? json.h : null;
  } catch {
    return null;
  }
}

export interface Solicitud {
  id: string;
  eventoId: string;
  evento: string;
  folio: string;
  herramienta: HerramientaAprobable;
  queHace: string;
  argumentos: Record<string, unknown>;
  motivo: string;
  vistaPrevia: Record<string, unknown> | null;
  /** Huella de la vista previa que vio el agente; null si se pidió sin vista (acción de Administrador). */
  huella: string | null;
  pidio: string;
  estado: EstadoSolicitud;
  version: number;
  vence: string;
  creada: string;
  decidio: string | null;
  decidida: string | null;
  nota: string | null;
  resultado: Record<string, unknown> | null;
}

const texto = (x: unknown) => (typeof x === "string" ? x.trim() : "");
const objeto = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);
const ESTADOS = new Set<EstadoSolicitud>(["pending", "approved", "rejected", "expired", "failed", "uncertain"]);

/** Fila de list_fr8bid_pending_approvals → solicitud. Lo incompleto se deja fuera. */
export function aSolicitud(f: any): Solicitud | null {
  const id = texto(f?.id);
  const eventoId = texto(f?.rfx_event_id);
  const herramienta = f?.tool;
  const estado = (ESTADOS.has(f?.effective_status) ? f.effective_status : f?.status) as EstadoSolicitud;
  const argumentos = objeto(f?.args);
  if (!id || !eventoId || !esAprobable(herramienta) || !ESTADOS.has(estado) || !argumentos || !Number.isSafeInteger(f?.version)) return null;
  return {
    id, eventoId,
    evento: texto(f?.event_name) || texto(f?.event_rfx_id) || "Evento",
    folio: texto(f?.event_rfx_id),
    herramienta, queHace: QUE_HACE[herramienta], argumentos,
    motivo: texto(f?.reason),
    vistaPrevia: objeto(f?.preview),
    huella: typeof f?.preview_hash === "string" && /^[0-9a-f]{64}$/.test(f.preview_hash) ? f.preview_hash : null,
    pidio: texto(f?.requested_by),
    estado, version: f.version,
    vence: texto(f?.expires_at), creada: texto(f?.created_at),
    decidio: texto(f?.decided_by) || null, decidida: texto(f?.decided_at) || null,
    nota: texto(f?.decision_note) || null, resultado: objeto(f?.result)
  };
}

/** Lo que se guarda del resultado de confirmar: sin confirmacion_id ni cuerpos crudos, con tope de tamaño. */
export function resumenResultado(r: Record<string, unknown>): Record<string, unknown> {
  const limpio: Record<string, unknown> = {};
  for (const k of ["estado", "codigo", "accion", "event_id", "instruccion", "aplicadas", "fallidas", "recibo", "lectura_verificada", "mensaje", "envio", "conflictos"]) {
    if (r[k] !== undefined) limpio[k] = r[k];
  }
  // Parcial: qué no salió (acotado), para que Jose vea el detalle en «Ver las ya decididas».
  if (Array.isArray(r.omisiones)) {
    limpio.omisiones = r.omisiones.slice(0, 20).map((o: any) => ({ id: o?.id == null ? null : String(o.id).slice(0, 80), motivo: String(o?.motivo ?? "").slice(0, 200) }));
    if (r.omisiones.length > 20) limpio.omisiones_mas = r.omisiones.length - 20;
  }
  // Rateware guarda hasta 8 KB por resultado.
  if (new TextEncoder().encode(JSON.stringify(limpio)).length <= 7000) return limpio;
  delete limpio.omisiones;
  if (new TextEncoder().encode(JSON.stringify(limpio)).length <= 7000) return { ...limpio, omisiones_recortadas: true };
  return { estado: limpio.estado ?? null, codigo: limpio.codigo ?? null, envio: limpio.envio ?? null, recortado: true };
}

/** act firmado en el confirmacion_id que corresponde a cada herramienta (preparar_invitacion depende de la fase). */
export function actoDeHerramienta(herramienta: HerramientaAprobable, argumentos: Record<string, unknown>): string {
  return herramienta === "preparar_invitacion" ? `invitacion_${String(argumentos.fase ?? "")}` : herramienta.replace(/^preparar_/, "");
}

/** Lee act y ev de un confirmacion_id sin verificarlo (confirmar sí lo verifica). */
export function datosDeConfirmacion(token: unknown): { act: string; ev: string; h: string } | null {
  if (typeof token !== "string") return null;
  const partes = token.split(".");
  if (partes.length !== 3) return null;
  try {
    const b64 = partes[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "=")), (c) => c.charCodeAt(0))));
    return typeof json?.act === "string" && typeof json?.ev === "string" && typeof json?.h === "string" ? { act: json.act, ev: json.ev, h: json.h } : null;
  } catch {
    return null;
  }
}
