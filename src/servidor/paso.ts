// Paso de los módulos traídos de Bidware (/api/funcion): reenvía cada llamada a
// su Edge Function de rateware-prod desde el servidor de Fr8Bid (mismo origen,
// sin depender de la lista CORS de Rateware) con las reglas de Fr8Bid:
// - solo las funciones que usan esos módulos;
// - con FR8BID_ESCRITURAS_REALES distinto de «si», solo lecturas (y con
//   «borradores», además, los borradores de SOLO_BORRADORES);
// - HDships fuera de cualquier lectura o escritura (I12);
// - adjudicar, entregar a Rateware y avisar se hacen en la Mesa, que lleva los
//   candados; el estado «closed» nunca sale por update_rfx_event (es la entrega
//   completa sin operation_id).
// El rol lo sigue aplicando Rateware. La Mesa usa /api/rateware y /api/bid.

import { needOf } from "../bidware/lib/needs.js";
import { UUID_RATEWARE } from "../dominio/operacion.js";
import { esProtegido, mencionaProtegido } from "../dominio/protegidos.js";
import { SOLO_BORRADORES, type ModoEscrituras } from "./proxy.js";

export type Funcion =
  | "rateware-api"
  | "quotedesk-api"
  | "shipper-directory-api"
  | "interpret-upload"
  | "create-raw-upload"
  | "rfx-bid-api"
  | "carrier-profile-api"
  | "shipper-profile-api";

// «equipo»: con la sesión del equipo. «liga»: el token de la liga es la credencial.
export const FUNCIONES: Record<Funcion, "equipo" | "liga"> = {
  "rateware-api": "equipo",
  "quotedesk-api": "equipo",
  "shipper-directory-api": "equipo",
  "interpret-upload": "equipo",
  "create-raw-upload": "equipo",
  "rfx-bid-api": "liga",
  "carrier-profile-api": "liga",
  "shipper-profile-api": "liga"
};

// Lecturas de las funciones que roles.ts no clasifica.
const LECTURAS_LIGA: Partial<Record<Funcion, Set<string>>> = {
  "rfx-bid-api": new Set([
    "get_invitation",
    "list_bid_room_chat",
    "public_bid_room_board",
    "public_bid_room_find_invitations",
    "get_customer_rfi",
    "customer_rfi_search_locations"
  ]),
  "carrier-profile-api": new Set(["get_profile"]),
  "shipper-profile-api": new Set(["get_profile"]),
  // Solo las lecturas del CRM de shippers que usan los módulos; cualquier otra
  // acción de shipper-directory-api cuenta como escritura.
  "shipper-directory-api": new Set([
    "shipper_account_activity",
    "shipper_action_queue",
    "shipper_commercial_work",
    "shipper_crm_summary",
    "shipper_intelligence",
    "shipper_relationship_pipeline"
  ])
};

// «Buscar mis invitaciones» con send_links manda correo con las ligas: es escritura.
const ENVIA_CORREO = (fn: Funcion, action: string, body: Record<string, unknown>) =>
  fn === "rfx-bid-api" && action === "public_bid_room_find_invitations" && Boolean(body.send_links) && body.send_links !== "false";

export const EN_LA_MESA = new Set([
  "award_rfx_lane_vendor",
  "clear_rfx_award",
  "closeout_awarded_rfx_to_rateware",
  "generate_rfx_award_notices"
]);

// La propuesta al shipper se publica en la página del evento: ahí el servidor de
// Fr8Bid calcula rutas y venta con una lectura fresca (proxy.ts, guardaPropuesta).
// Por /api/funcion llegaría con rutas y precios del navegador.
export const SOLO_EN_LA_PAGINA = new Set(["publish_rfx_shipper_proposal"]);

// Acciones con candados del servidor (proxy.ts) que ningún módulo de Bidware usa:
// por /api/funcion se saltarían esos candados (oferta sobre una adjudicada,
// rechazo sin motivo, archivar con adjudicación, plazo sin la versión leída…).
// Se hacen en la página del evento o desde el MCP.
export const CON_CANDADOS_DE_LA_PAGINA = new Set([
  "update_rfx_bid",
  "capture_rfx_bid_if_empty",
  "mark_rfx_replied_if_empty",
  "invite_rfx_lane_vendors",
  "archive_rfx_event",
  "delete_rfx_event",
  "reject_rfx_bid",
  "set_rfx_lane_no_award",
  "set_rfx_bid_commercial_model",
  "save_rfx_lane_conditions",
  "draft_bid_room_carrier_message",
  "extend_rfx_due_date_if_unchanged",
  "reopen_rfx_event_if_unchanged",
  "prepare_whatsapp_rfx_reminder",
  "mark_rfx_reply_reading"
]);

// Envíos de la Cola: /api/funcion los pasa por los mismos candados del servidor
// que la página del evento (versión exacta, «Revisado» vigente, evento abierto).
// WhatsApp de la Cola sigue su propio paso: Rateware exige la aprobación de cada mensaje.
export const ENVIOS_CON_CANDADOS = new Set(["send_outreach_messages"]);

// «archived» y «draft» tampoco: archivar y restaurar tienen sus candados en la página.
const ESTADOS_DE_ENTREGA = new Set(["closed", "awarded", "archived", "draft"]);

export function esFuncion(fn: string): fn is Funcion {
  return Object.prototype.hasOwnProperty.call(FUNCIONES, fn);
}

export function esLectura(fn: Funcion, action: string, body: Record<string, unknown>): boolean {
  if (fn === "rateware-api" || fn === "quotedesk-api") return needOf(fn, action, body) === "read";
  if (ENVIA_CORREO(fn, action, body)) return false;
  return LECTURAS_LIGA[fn]?.has(action) ?? false;
}

export interface Llamada {
  fn: string;
  // JSON ya leído, o null cuando el cuerpo es multipart (create-raw-upload).
  json: Record<string, unknown> | null;
  autorizacion: string | null;
  modo: ModoEscrituras;
  // FR8BID_RFX_EMAIL_PAUSED=si: tampoco sale el correo de «Buscar mis invitaciones».
  pausarCorreoRfx?: boolean;
}

export interface Rechazo {
  status: number;
  body: { error: string; code: string; action?: string };
}

const rechazo = (status: number, code: string, error: string, action?: string): Rechazo => ({
  status,
  body: { error, code, ...(action ? { action } : {}) }
});

// null = pasa. Lo demás se responde sin llamar a Rateware.
export function revisar(l: Llamada): Rechazo | null {
  if (!esFuncion(l.fn)) return rechazo(400, "FUNCION_NO_PERMITIDA", `Fr8Bid no usa la función «${l.fn || "vacía"}».`);
  const fn = l.fn;
  if (FUNCIONES[fn] === "equipo" && !l.autorizacion) return rechazo(401, "SIN_SESION", "Inicia sesión para continuar.");

  if (fn === "create-raw-upload") {
    // Guarda un archivo de tarifas (multipart): es escritura.
    if (l.modo !== "si") return rechazo(423, "ESCRITURA_NO_AUTORIZADA", "Escribir en Rateware real requiere la aprobación del propietario para esta acción.", "create_raw_upload");
    return null;
  }

  const body = l.json ?? {};
  const action = String(body.action || "");
  if (!action) return rechazo(400, "FALTA_ACCION", "Falta la acción.");
  if (mencionaProtegido(body)) return rechazo(404, "NOT_FOUND", "No encontrado.", action);

  const lectura = esLectura(fn, action, body);
  if (!lectura && l.modo !== "si") {
    const borrador = l.modo === "borradores" && fn === "rateware-api" && SOLO_BORRADORES["rateware-api"].has(action);
    if (!borrador)
      return rechazo(
        423,
        l.modo === "borradores" ? "SOLO_BORRADORES" : "ESCRITURA_NO_AUTORIZADA",
        l.modo === "borradores"
          ? "Fr8Bid está en modo «solo borradores»: este paso se hace en Rateware o con la aprobación del propietario."
          : "Escribir en Rateware real requiere la aprobación del propietario para esta acción.",
        action
      );
  }

  if (l.pausarCorreoRfx && ENVIA_CORREO(fn, action, body))
    return rechazo(423, "OUTREACH_EMAIL_PAUSED", "El correo RFx está pausado: por ahora no se mandan ligas por correo.", action);

  if (fn === "rateware-api" && EN_LA_MESA.has(action))
    return rechazo(409, "EN_LA_MESA", "Adjudicar, entregar a Rateware y avisar a los carriers se hacen en la página del evento, con sus candados.", action);

  if (fn === "rateware-api" && SOLO_EN_LA_PAGINA.has(action))
    return rechazo(409, "EN_LA_MESA", "La propuesta al shipper se publica desde la página del evento, que calcula la tarifa de venta.", action);

  if (fn === "rateware-api" && CON_CANDADOS_DE_LA_PAGINA.has(action))
    return rechazo(409, "EN_LA_MESA", "Este paso se hace desde la página del evento, que comprueba sus candados.", action);

  if (fn === "rateware-api" && action === "update_rfx_event") {
    const patch = body.patch && typeof body.patch === "object" ? (body.patch as Record<string, unknown>) : {};
    if (ESTADOS_DE_ENTREGA.has(String(patch.status ?? "").trim().toLowerCase()))
      return rechazo(409, "CIERRE_POR_ENTREGA", "Cerrar, archivar o restaurar el evento se hace desde la página del evento, con sus candados.", action);
  }

  if (body.operation_id != null && !UUID_RATEWARE.test(String(body.operation_id)))
    return rechazo(400, "OPERACION_INVALIDA", "El operation_id no es válido.", action);

  return null;
}

// HDships fuera de las respuestas: listas sin sus filas y sin claves con su id.
export function sinProtegidos(x: any): any {
  if (Array.isArray(x))
    return x
      .filter((e) => !(e && typeof e === "object" && [e.id, e.rfx_event_id, e.event_id].some(esProtegido)))
      .map(sinProtegidos);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (!mencionaProtegido(k)) out[k] = sinProtegidos(v);
    return out;
  }
  return x;
}

// Una respuesta que es el propio evento protegido no se entrega.
export function esRespuestaProtegida(x: any): boolean {
  return Boolean(x && typeof x === "object" && (esProtegido(x.event?.id) || esProtegido(x.row?.id) || esProtegido(x.row?.rfx_event_id)));
}

// Tablero público (public_bid_room_board, sin sesión): quien lo abre no ve el nombre del
// shipper ni de sus bodegas (decisión de Jose, 23-nov). Solo corredor (ciudad y estado),
// equipo, volumen y fecha; el evento se identifica por su folio. Fuera: shipper, nombre del
// evento, domicilios y bodegas, notas y reglas del negocio.
const EVENTO_PUBLICO = ["id", "rfx_id", "event_type", "status", "due_date", "operation_start_date", "updated_at"];
const RUTA_PUBLICA = [
  "id", "lane_number", "origin_city", "origin_state", "origin_market", "origin_region",
  "destination_city", "destination_state", "destination_market", "destination_region",
  "equipment", "trailer", "config", "operation", "service", "weekly_volume", "currency", "no_award"
];

// Lo demás de cada fila: solo lo que pinta el tablero (nada de carriers, shipper ni notas).
const FILA_PUBLICA = [
  "id", "event_id", "board_status", "is_bid_available", "due_state", "visibility", "fit_tags",
  "quote_count", "best_rate", "currency", "total_weekly_capacity", "last_quote_at", "quote_visibility"
];

const pick = (o: any, claves: string[]) => Object.fromEntries(claves.filter((k) => o && k in o).map((k) => [k, o[k]]));
const corredorPublico = (ciudad: unknown, estado: unknown, mercado: unknown) =>
  [ciudad, estado].map((x) => String(x ?? "").trim()).filter(Boolean).join(", ") || String(mercado ?? "").trim() || "—";

export function tableroPublico(datos: any): any {
  if (!datos || !Array.isArray(datos.rows)) return datos;
  return {
    ...datos,
    rows: datos.rows.map((r: any) => {
      const lane: any = pick(r?.lane, RUTA_PUBLICA);
      lane.origin = corredorPublico(lane.origin_city, lane.origin_state, lane.origin_market);
      lane.destination = corredorPublico(lane.destination_city, lane.destination_state, lane.destination_market);
      const evento: any = pick(r?.event, EVENTO_PUBLICO);
      evento.name = String(evento.rfx_id || "Evento");
      const resto: any = pick(r, FILA_PUBLICA);
      if (resto.due_state && typeof resto.due_state === "object") resto.due_state = pick(resto.due_state, ["due_date", "days_remaining", "status"]);
      if (resto.visibility && typeof resto.visibility === "object") resto.visibility = pick(resto.visibility, ["mode"]);
      if (Array.isArray(resto.fit_tags)) resto.fit_tags = resto.fit_tags.filter((t: unknown) => typeof t === "string");
      return { ...resto, event: evento, lane, route_label: `${lane.origin} -> ${lane.destination}` };
    })
  };
}
