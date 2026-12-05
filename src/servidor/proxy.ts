// Núcleo de las funciones /api de Vercel. Reenvía cada llamada a rateware-api
// o rfx-bid-api con el token del usuario (el rol lo sigue aplicando Rateware) y
// agrega lo que el recorrido exige de este lado:
// - solo acciones de la rebanada (lista cerrada);
// - ninguna escritura hacia Rateware real sin FR8BID_ESCRITURAS_REALES=si;
//   con «borradores» solo pasan las que dejan un borrador sin enviar;
// - operation_id válido para la entrega (si no, Rateware pone uno aleatorio);
// - HDships fuera de cualquier lectura o escritura (I12);
// - tokens de liga fuera de las respuestas;
// - sin respuesta = 504 «incierta», nunca reintento automático.

import { aviso, detalle } from "../cliente/mapear.js";
import { coincideRetiroVisto, UUID_RATEWARE } from "../dominio/operacion.js";
import { paginaTarifario } from "../mcp/tarifario.js";
import { claveCampana, esPlantillaInvitacion } from "../dominio/invitacion.js";
import { esProtegido, mencionaProtegido, sinClavesProtegidas } from "../dominio/protegidos.js";
import { bloqueoCambioPlazo, bloqueoDesierta, bloqueoReabrirRuta, MOTIVO_ARCHIVAR_ADJUDICADO, MOTIVO_ARCHIVAR_DESIERTA, MOTIVO_ARCHIVAR_ENTREGADO, MOTIVO_RESTAURAR_DECIDIDO } from "../dominio/acciones-mesa.js";
import { textoModelosAceptados } from "../dominio/modelo.js";
import { huellaPropuesta, lanesParaRateware, propuestaDelEvento, rutasDelEvento, textoFaltan } from "../dominio/propuesta.js";
import { parseAcceptedCommercialModels, teamDefinedCommercialModel } from "../dominio/modelosAceptados.js";
import { activas, avisoEnviable, bloqueoVersionEntrega, candadosAdjudicacion, esFecha, hoyMexico, plazoParaPublicar, primario, puedeAdjudicar, TEXTO_PLAZO_PUBLICAR } from "../dominio/recorrido.js";
import { revisionesVigentes } from "../dominio/revision.js";
import { MAX_REGISTROS } from "../dominio/contactos.js";
import { CAJAS_FAMILIA, POR_PAGINA } from "../dominio/segmento.js";
import { MAXIMO_POR_LLAMADA } from "../dominio/tandas.js";

const CAJAS_SEGMENTO = new Set(Object.values(CAJAS_FAMILIA).flat());

function esConsultaSegmento(body: Record<string, unknown>) {
  const permitidas = new Set(["action", "column_filters", "limit", "offset"]);
  if (Object.keys(body).some((k) => !permitidas.has(k))) return false;
  const f = body.column_filters && typeof body.column_filters === "object" ? (body.column_filters as Record<string, unknown>) : null;
  if (!f || Object.keys(f).sort().join(",") !== "operation,trailer") return false;
  const cajas = f.trailer, ops = f.operation;
  if (!Array.isArray(cajas) || !cajas.length || !cajas.every((c) => CAJAS_SEGMENTO.has(String(c)))) return false;
  if (!Array.isArray(ops) || ops.length !== 1 || !["D2D Export", "D2D Import"].includes(String(ops[0]))) return false;
  const limit = Number(body.limit), offset = Number(body.offset ?? 0);
  return Number.isInteger(limit) && limit > 0 && limit <= POR_PAGINA && Number.isInteger(offset) && offset >= 0;
}

// Forma de uuid (el simulado usa prefijos legibles como «ven00000-…»).
const UUID = /^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/i;
const UUID_RECIBO = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const DOMINIO = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;

function esConsultaContactos(body: Record<string, unknown>) {
  const permitidas = new Set(["action", "ids", "search", "lightweight", "limit"]);
  if (Object.keys(body).some((k) => !permitidas.has(k)) || body.lightweight !== true) return false;
  const limit = body.limit === undefined ? null : Number(body.limit);
  if (Array.isArray(body.ids)) {
    return body.search === undefined && body.ids.length > 0 && body.ids.length <= MAX_REGISTROS && body.ids.every((x) => UUID.test(String(x))) && (limit === null || (Number.isInteger(limit) && limit >= body.ids.length && limit <= MAX_REGISTROS));
  }
  return typeof body.search === "string" && DOMINIO.test(body.search) && Number.isInteger(limit) && limit! > 0 && limit! <= MAX_REGISTROS;
}

function esHistorialDeCarrier(body: Record<string, unknown>) {
  const permitidas = new Set(["action", "vendor_id", "limit", "offset"]);
  if (Object.keys(body).some((k) => !permitidas.has(k)) || !UUID.test(String(body.vendor_id || ""))) return false;
  const limit = Number(body.limit ?? 300), offset = Number(body.offset ?? 0);
  return Number.isInteger(limit) && limit >= 25 && limit <= 300 && Number.isInteger(offset) && offset === 0;
}

export type Servicio = "rateware-api" | "rfx-bid-api";

export interface Respuesta {
  status: number;
  body: any;
  headers: Record<string, string>;
}

export type Enviar = (servicio: Servicio, body: Record<string, unknown>, autorizacion: string | null) => Promise<Respuesta>;

export const LECTURAS: Record<Servicio, Set<string>> = {
  "rateware-api": new Set(["list_rfx_process_projects", "lookup_rfx_award_receipt", "list_carrier_tariff_candidates", "preview_rfx_event_creation", "preview_rfx_event_reopen", "list_rfx_events", "list_rfx_detail", "list_rfx_segment_confirmations", "list_outreach_messages", "list_rfx_condition_catalog", "list_rfx_lane_conditions", "list_rfx_invitation_wave_reviews", "carrier_recommendations", "list_rateware", "list_rfx_carrier_replies", "get_rfx_carrier_reply", "list_rfx_reply_readings", "list_rfx_reply_inbox", "list_outreach_campaigns", "list_outreach_templates", "list_vendors", "list_contact_history", "list_carrier_list_templates", "get_carrier_list_template", "get_rfx_shipper_proposal", "list_fr8bid_pending_approvals"]),
  "rfx-bid-api": new Set(["get_invitation"])
};

export const ESCRITURAS: Record<Servicio, Set<string>> = {
  "rateware-api": new Set([
    "create_fr8bid_pending_approval",
    "decide_fr8bid_pending_approval",
    "create_rfx_event_draft",
    "create_rfx_event",
    "import_rfx_lanes",
    "shortlist_rfx_lane_vendors",
    "update_rfx_event",
    "update_rfx_bid",
    "invite_rfx_lane_vendors",
    "award_rfx_lane_vendor",
    "clear_rfx_award",
    "closeout_awarded_rfx_to_rateware",
    "generate_outreach_drafts",
    "generate_rfx_award_notices",
    "send_outreach_messages",
    "save_rfx_lane_conditions",
    // 2º y 3º intento: solo deja un borrador en la Cola de Rateware (no envía).
    "draft_bid_room_carrier_message",
    // Invitar desde la Mesa: campaña propia de Fr8Bid por evento y la marca
    // «Revisado» que antes se ponía en Bidware.
    "create_outreach_campaign",
    "record_rfx_invitation_wave_review",
    // MCP: escrituras condicionales atómicas (rateware PR #213). Solo escriben si la
    // participación sigue sin tarifa o si el plazo sigue igual al leído; si no, 409.
    "capture_rfx_bid_if_empty",
    "mark_rfx_replied_if_empty",
    "extend_rfx_due_date_if_unchanged",
    "reopen_rfx_event_if_unchanged",
    // MCP: intento/recordatorio por WhatsApp con plantilla de Meta (rateware PR #215). Rateware
    // revalida número, «no contactar», permiso y plantilla APROBADA contra Meta, y no repite
    // el mismo recordatorio; desde el MCP solo lo confirma el propietario.
    "prepare_whatsapp_rfx_reminder",
    "send_whatsapp_outreach_messages",
    // MCP: alta de un carrier en una lista (vendor_segments participant_template). Solo
    // vendor_ids y con expected_version: Rateware la aplica únicamente si la lista sigue
    // en esa versión (409 template_version_conflict si otro la cambió).
    "update_carrier_list_template",
    // Página del evento (bloque C del recorrido 22-nov), antes solo en «Detalle
    // completo»: archivar, borrar un borrador sin actividad (Rateware revisa y
    // borra en un solo paso, rateware #224) y rechazar una oferta no adjudicada.
    "archive_rfx_event",
    "delete_rfx_event",
    "reject_rfx_bid",
    // «Cerrar sin adjudicar» y rutas desiertas desde la página del evento (bloque C).
    "set_rfx_lane_no_award",
    // Corregir una ruta (origen, destino, objetivo…) desde la página del evento.
    "update_rfx_lane",
    // El equipo define el modelo comercial de una oferta «sin elegir» (rateware
    // #229): solo modelo y porcentaje, sobre la versión que se mostró.
    "set_rfx_bid_commercial_model",
    // Propuesta al shipper (rateware #234): tras adjudicar, la tarifa de venta por
    // ruta va a la liga del shipper. La calcula guardaPropuesta con una lectura fresca.
    "publish_rfx_shipper_proposal",
    // Bandeja de respuestas con IA (rateware #235): marca un borrador de la IA como
    // revisado para todo el equipo. No guarda ofertas ni toca invitaciones.
    "mark_rfx_reply_reading"
  ]),
  "rfx-bid-api": new Set(["submit_bid", "save_segment_confirmations", "decline_invitation"])
};

// Con FR8BID_ESCRITURAS_REALES=borradores solo pasan estas: dejan un borrador
// en la Cola de Rateware y no envían, no invitan, no adjudican ni tocan ofertas.
export const SOLO_BORRADORES: Record<Servicio, Set<string>> = {
  "rateware-api": new Set(["draft_bid_room_carrier_message"]),
  "rfx-bid-api": new Set()
};

export type ModoEscrituras = "no" | "borradores" | "si";

export function modoEscrituras(valor: string | undefined): ModoEscrituras {
  return valor === "si" ? "si" : valor === "borradores" ? "borradores" : "no";
}

// rateware-api (b11991f8) devuelve invitation_token ya descifrado en
// list_rfx_detail y bid_link en la metadata de los avisos; las variantes
// _encrypted/_hash las quita Rateware, pero aquí se quitan otra vez por si acaso.
// Acciones cuya forma en Fr8Bid solo está probada contra el simulado. Contra
// Rateware real se hacen en las pantallas de Rateware (Bid Room y Cola) hasta
// alinear cada una con su handler: la preparación del evento, las invitaciones
// y la liga del carrier (las invitaciones reales apuntan al portal de Rateware).
export const SOLO_SIMULADO: Record<Servicio, Set<string>> = {
  "rateware-api": new Set([
    "create_rfx_event",
    "import_rfx_lanes"
    // Preseleccionar carriers y preparar invitaciones ya van contra Rateware
    // real (24-oct-2026): campaña de Fr8Bid con la plantilla en español.
    // Las condiciones de ruta (R1) ya van contra Rateware real: desplegado en
    // rateware-prod el 23-oct-2026 (rateware-api v715, rfx-bid-api v344). Las
    // respuestas por correo y chat (R2) también: rateware-api v716, 24-oct-2026.
  ]),
  "rfx-bid-api": new Set(["get_invitation", "submit_bid", "save_segment_confirmations", "decline_invitation"])
};

// update_rfx_event con status «closed» en rateware-api exige todas las rutas
// decididas y ejecuta closeoutAwardedRfxToRateware sin el operation_id de
// Fr8Bid, además de generar avisos. La entrega solo sale por
// closeout_awarded_rfx_to_rateware; el cierre a ofertas es mover due_date.
const ESTADOS_DE_CIERRE = new Set(["closed", "awarded", "archived"]);
const CAMPOS_EVENTO = new Set(["status", "due_date", "notes", "accepted_commercial_models"]);

const CLAVES_SECRETAS = /^(token|token_digest|token_hash|bid_link|invitation_token(_encrypted|_hash|_ciphertext|_digest)?)$/i;

// Los avisos de Rateware llevan la liga con token dentro del texto
// (text_body, html_body, gmail_compose_url).
const TOKEN_EN_TEXTO = /([?&](?:amp;)?token=)[^&\s"'<>]+/gi;

export function sinSecretos(x: any): any {
  if (typeof x === "string") {
    const directo = ocultarLigasBidRoom(x).replace(TOKEN_EN_TEXTO, "$1[oculto]");
    if (!/[%&]/.test(x)) return directo;
    const normal = normalizarNoReservados(directo);
    const limpio = normal.replace(TOKEN_EN_TEXTO, "$1[oculto]");
    return limpio === normal ? directo : limpio;
  }
  if (Array.isArray(x)) return x.map(sinSecretos);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (!CLAVES_SECRETAS.test(k)) out[k] = sinSecretos(v);
    return out;
  }
  return x;
}

// Para /api/funcion: solo se quitan los tokens de invitación de los carriers. Las ligas
// que el equipo genera (perfil, RFI, hoja web) viajan en `token`/`url` y se copian
// para mandarlas; la del Bid Room dentro de un texto sale con una marca (ver abajo).
const TOKENS_DE_INVITACION = /^(bid_link|invitation_token(_encrypted|_hash|_ciphertext|_digest)?)$/i;
// La liga del Bid Room dentro de un texto (borradores, mensajes) actúa como el carrier:
// el equipo ve una marca estable en su lugar. Misma liga, misma marca, así la revisión
// masiva sigue detectando una liga repetida entre carriers; el token no se puede recuperar.
// También codificada dentro de otra URL (el «body» de un enlace de Gmail: %2F, %3F, %26, %3D, y %25 si va doble).
const LIGA_BID_ROOM = /((?:\/|%(?:25)?2F)rfx-bid(?:\.html)?(?:\/|%(?:25)?2F)?(?:\?|%(?:25)?3F)(?:[^\s"'<>#]*?(?:&|%(?:25)?26)(?:amp;)?)?token(?:=|%(?:25)?3D))((?:[^&#\s"'<>%]|%(?!(?:25)?(?:2[03267]|3[CE]|0[9AD]))(?:25)?[0-9A-Fa-f]{2})+)/gi;
function marca(token: string): string {
  // cyrb53: sin dependencias (este archivo también corre en el navegador en modo simulado).
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `oculto-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}
// Un carácter no reservado codificado (%74 = «t», %2574 si va doble) es la misma URL
// (RFC 3986 §6.2.2.2): se decodifica antes de buscar la liga, así `?%74oken=` no se escapa.
const NO_RESERVADO_CODIFICADO = /%(?:25)?([46][1-9A-F]|[57][0-9A]|3[0-9]|2D|2E|5F|7E)/gi;
// En un html_body el navegador también lee entidades: «&#116;oken», «&#x74;oken», «&amp;#116;oken», «&equals;».
const ENTIDAD_NUMERICA = /&(?:amp;)?#(?:0*(\d{1,7})|[xX]0*([0-9a-fA-F]{1,6}));?/g;
const ENTIDAD_CON_NOMBRE = /&(?:amp;)?(equals|quest|sol|period|lowbar|colon|num|amp);/gi;
const ENTIDADES: Record<string, string> = { equals: "=", quest: "?", sol: "/", period: ".", lowbar: "_", colon: ":", num: "#", amp: "&" };
function normalizarNoReservados(texto: string): string {
  let antes = "";
  let ahora = texto;
  for (let i = 0; i < 3 && ahora !== antes; i++) {
    antes = ahora;
    ahora = ahora
      .replace(NO_RESERVADO_CODIFICADO, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(ENTIDAD_NUMERICA, (todo, dec: string | undefined, hex: string | undefined) => {
        const c = dec !== undefined ? parseInt(dec, 10) : parseInt(hex as string, 16);
        // Solo ASCII visible, y nunca < > " ' (no se arma marcado nuevo dentro de un html_body).
        return c >= 0x21 && c <= 0x7e && !"<>\"'".includes(String.fromCharCode(c)) ? String.fromCharCode(c) : todo;
      })
      .replace(ENTIDAD_CON_NOMBRE, (todo, nombre: string) => ENTIDADES[nombre.toLowerCase()] ?? todo);
  }
  return ahora;
}
// La misma credencial escrita distinto (abc, %61bc, %2561bc) lleva la misma marca, así la
// revisión masiva sigue viendo una liga repetida entre carriers.
function tokenCanonico(token: string): string {
  let t = token;
  for (let i = 0; i < 3; i++) {
    let siguiente: string;
    try {
      siguiente = decodeURIComponent(t);
    } catch {
      break;
    }
    if (siguiente === t) break;
    t = siguiente;
  }
  return t;
}
function reemplazarLigas(texto: string): string {
  return texto.replace(LIGA_BID_ROOM, (_, antes: string, token: string) => `${antes}${token.startsWith("oculto-") ? token : marca(tokenCanonico(token))}`);
}
export function ocultarLigasBidRoom(texto: string): string {
  const directo = reemplazarLigas(texto);
  if (!/[%&]/.test(texto)) return directo;
  // Con codificación: se normaliza y, si ahí aparece una liga que el texto original no mostraba, sale la versión normalizada.
  const normal = normalizarNoReservados(directo);
  const limpio = reemplazarLigas(normal);
  return limpio === normal ? directo : limpio;
}

export function sinTokensDeInvitacion(x: any): any {
  if (typeof x === "string") return ocultarLigasBidRoom(x);
  if (Array.isArray(x)) return x.map(sinTokensDeInvitacion);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (!TOKENS_DE_INVITACION.test(k)) out[k] = sinTokensDeInvitacion(v);
    return out;
  }
  return x;
}

function filtrarProtegidos(body: any): any {
  if (body?.event && esProtegido(body.event.id)) return null;
  if (!body) return body;
  let limpio = body;
  for (const k of ["rows", "events", "readings", "approvals"]) {
    if (Array.isArray(body[k])) limpio = { ...limpio, [k]: body[k].filter((e: any) =>
      k === "approvals" ? !mencionaProtegido(e) : !esProtegido(e?.id) && !esProtegido(e?.rfx_event_id) && !esProtegido(e?.event_id) && !esProtegido(e?.bid_room_event_id) && !esProtegido(e?.linked_rfx_event_id)) };
  }
  return sinClavesProtegidas(limpio);
}

export interface OpcionesProxy {
  enviar: Enviar;
  permitirEscrituras: boolean;
  // FR8BID_ESCRITURAS_REALES=borradores: solo las acciones de SOLO_BORRADORES.
  soloBorradores?: boolean;
  // true cuando el destino es rateware-prod (funciones /api de Vercel).
  real?: boolean;
  hoy?: () => string;
  timeoutMs?: number;
  pausarCorreoRfx?: boolean;
  // Proveedor de correo configurado en el servidor (VITE_FR8BID_OUTREACH_PROVIDER): el envío
  // tiene que pedir el mismo que se le mostró al aprobar en la página, la Cola o el MCP.
  proveedorCorreo?: "gmail" | "resend";
  // /api/funcion (Cola de Bidware): solo invitaciones e intentos; los avisos de
  // adjudicación salen únicamente desde la página del evento (regla 6).
  sinAvisosDeAdjudicacion?: boolean;
}

const error = (status: number, code: string, mensaje: string, extra: Record<string, unknown> = {}): Respuesta => ({
  status,
  body: { error: mensaje, code, ...extra },
  headers: {}
});

// /api/funcion (módulos de Bidware): candados con lectura fresca para lo que esos
// módulos sí usan. Publicar (status «open») solo desde borrador; los datos del
// evento (cliente, nombre, plazo…) solo se editan mientras sigue en borrador, y
// preparar invitaciones exige el evento abierto.
export async function candadosDeFuncion(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const action = String(body.action || "");
  if (action === "generate_outreach_drafts") {
    // La Cola de Bidware prepara por campaña: el evento se toma de la campaña, nunca del cliente.
    const evento = await eventoDeLaCampana(body, autorizacion, op);
    if ("status" in evento) return evento;
    // El lanzamiento prepara los borradores antes de publicar: en borrador también se vale
    // (preparar no envía; enviar exige el evento abierto).
    return guardaEventoAbierto({ ...body, event_id: evento.id }, autorizacion, op, { tambienBorrador: true });
  }
  if (action === "send_whatsapp_outreach_messages") return guardaWhatsappDeLaCola(body, autorizacion, op);
  if (action !== "update_rfx_event") return null;
  const patch = body.patch && typeof body.patch === "object" ? (body.patch as Record<string, unknown>) : null;
  if (body.id != null && body.event_id != null && String(body.id) !== String(body.event_id))
    return error(400, "EVENTO_CONTRADICTORIO", "La solicitud trae dos eventos distintos.");
  const eventId = body.id ?? body.event_id;
  if (!patch || !eventId) return error(400, "FALTA_EVENTO", "update_rfx_event necesita el evento y patch.");
  const lectura = await leerDetalle(eventId, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se cambió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (String(lectura.body?.event?.status || "").trim().toLowerCase() !== "draft")
    return error(409, "EVENTO_NO_BORRADOR", "El evento ya se publicó: cámbialo desde la página del evento.");
  // En borrador el plazo se puede quitar (null), pero lo que se escriba es una fecha completa.
  if ("due_date" in patch && patch.due_date !== null && !esFecha(patch.due_date))
    return error(400, "PLAZO_INVALIDO", "El plazo debe ser una fecha AAAA-MM-DD.");
  // El lanzamiento de Bidware publica por aquí: el mismo candado de plazo que la página del evento.
  if (String(patch.status ?? "").trim().toLowerCase() === "open") {
    const plazo = candadoPlazoAlPublicar(patch, lectura.body?.event, op);
    if (plazo) return plazo;
  }
  // La lectura no basta (otra sesión puede publicarlo entretanto): Rateware lo vuelve a comprobar al escribir.
  if (body.expected_status != null && body.expected_status !== "draft")
    return error(400, "ESTADO_ESPERADO_INVALIDO", "Desde aquí el evento solo se cambia en borrador.");
  body.expected_status = "draft";
  return null;
}

// Sin plazo o con el plazo vencido no se publica (A1 y C1): quedaría abierto para
// siempre o cerrado al instante. Si la misma escritura trae plazo, manda ese, y
// tiene que ser una fecha completa (nada de «2026-12-11basura» recortado).
function candadoPlazoAlPublicar(patch: Record<string, unknown>, evento: any, op: OpcionesProxy): Respuesta | null {
  if ("due_date" in patch && !esFecha(patch.due_date)) {
    return patch.due_date == null || patch.due_date === ""
      ? error(409, "SIN_PLAZO", TEXTO_PLAZO_PUBLICAR.sin_plazo)
      : error(400, "PLAZO_INVALIDO", "El plazo debe ser una fecha AAAA-MM-DD.");
  }
  const plazo = "due_date" in patch ? patch.due_date : evento?.due_date;
  const motivo = plazoParaPublicar(plazo, op.hoy?.() ?? hoyMexico());
  return motivo ? error(409, motivo === "vencido" ? "PLAZO_VENCIDO" : "SIN_PLAZO", TEXTO_PLAZO_PUBLICAR[motivo]) : null;
}

// La campaña se busca en la lectura completa del evento (el catálogo global se corta en 100).
async function eventoDeLaCampana(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<{ id: string } | Respuesta> {
  if (!body.campaign_id) return error(400, "FALTA_CAMPANA", "Preparar invitaciones necesita la campaña.");
  if (body.event_id != null && body.rfx_event_id != null && String(body.event_id) !== String(body.rfx_event_id))
    return error(400, "EVENTO_CONTRADICTORIO", "La solicitud trae dos eventos distintos.");
  const pedido = body.rfx_event_id ?? body.event_id;
  if (!pedido) return error(400, "FALTA_EVENTO", "Preparar invitaciones necesita el evento de la campaña.");
  if (esProtegido(pedido)) return error(404, "NOT_FOUND", "No encontrado.");
  let campanas: Respuesta;
  try {
    campanas = await conLimite(op.enviar("rateware-api", { action: "list_outreach_campaigns", rfx_event_id: pedido }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar la campaña. No se preparó nada.");
  }
  if (campanas.status !== 200) return { ...campanas, body: sinSecretos(campanas.body) };
  const b = campanas.body ?? {};
  if (b.complete !== true || b.has_more === true || String(b.rfx_event_id ?? "") !== String(pedido))
    return error(409, "CAMPANA_NO_VERIFICADA", "No pude leer completas las campañas del evento. No se preparó nada.");
  const c = ((b.rows || []) as any[]).find((x) => x?.id === body.campaign_id);
  if (!c) return error(409, "CAMPANA_DE_OTRO_EVENTO", "La campaña no es de este evento. No se preparó nada.");
  if (String(c.rfx_event_id ?? "") !== String(pedido)) return error(409, "CAMPANA_DE_OTRO_EVENTO", "La campaña es de otro evento. No se preparó nada.");
  return { id: String(pedido) };
}

// WhatsApp de la Cola: cada mensaje del evento indicado, por WhatsApp, con su versión y
// su aprobación, y el evento abierto. Rateware además exige la aprobación firmada.
async function guardaWhatsappDeLaCola(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const eventId = body.rfx_event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Enviar WhatsApp necesita el evento.");
  const ids: unknown[] = Array.isArray(body.ids) ? body.ids : [];
  const versiones = new Map<unknown, any>((Array.isArray(body.expected_versions) ? body.expected_versions : []).map((v: any) => [v?.id, v]));
  if (!ids.length || ids.some((id) => !id || !versiones.get(id)?.updated_at || !versiones.get(id)?.whatsapp_approval))
    return error(400, "SIN_VERSION", "Cada WhatsApp necesita su versión y su aprobación.");
  if (body.confirmed !== true || body.confirmation_action !== "send_whatsapp_outreach_messages") return error(400, "SIN_CONFIRMAR", "Enviar requiere confirmación explícita.");
  let mensajes: Respuesta;
  try {
    mensajes = await conLimite(leerMensajes(eventId, ids, autorizacion, op), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudieron comprobar los mensajes. No se envió nada.");
  }
  if (mensajes.status !== 200) return { ...mensajes, body: sinSecretos(mensajes.body) };
  const porId = new Map(((mensajes.body?.rows || []) as any[]).map((m) => [m?.id, m]));
  for (const id of ids) {
    const m = porId.get(id);
    if (!m || m.channel !== "whatsapp" || String(m.rfx_event_id ?? "") !== String(eventId))
      return error(409, "MENSAJE_AJENO", "Un mensaje no es un WhatsApp de este evento. No se envió nada.");
    if (m.updated_at !== versiones.get(id).updated_at)
      return error(409, "VERSION_CAMBIO", "Un mensaje cambió desde que lo revisaste. Revísalo otra vez; no se envió nada.");
  }
  const lectura = await leerDetalle(eventId, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se envió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() }).evento.estado !== "abierto")
    return error(409, "EVENTO_CERRADO", "El evento ya no recibe ofertas: no se envían WhatsApp.");
  // El carrier tiene que seguir invitado: una invitación retirada no recibe recordatorios.
  const vigentes = invitacionesVigentes(lectura.body);
  for (const id of ids) {
    const m = porId.get(id);
    const vendor = String(m?.vendor_id || "");
    const invitado = m?.rfx_lane_vendor_id ? vigentes.get(String(m.rfx_lane_vendor_id)) === vendor : [...vigentes.values()].includes(vendor);
    if (!vendor || !invitado) return error(409, "CARRIER_NO_INVITADO", "Un carrier ya no está invitado a este evento. No se envió nada.");
  }
  // La marca «Revisado» pudo quitarse después de aprobar el mensaje.
  return comprobarRevisados(eventId, ids.map((id) => String(porId.get(id)?.vendor_id || "")), autorizacion, op, "No se envió nada.");
}

export async function manejar(
  servicio: Servicio,
  body: Record<string, unknown> | null,
  autorizacion: string | null,
  op: OpcionesProxy
): Promise<Respuesta> {
  const action = String(body?.action || "");
  const esLectura = LECTURAS[servicio].has(action);
  const esEscritura = ESCRITURAS[servicio].has(action);
  if (!esLectura && !esEscritura) return error(400, "ACCION_NO_PERMITIDA", `Fr8Bid no usa la acción «${action || "vacía"}».`);
  if (servicio === "rateware-api" && !autorizacion) return error(401, "SIN_SESION", "Inicia sesión para continuar.");
  if (servicio === "rfx-bid-api" && !body?.token) return error(404, "NOT_FOUND", "La liga no es válida.");

  // HDships en cualquier parte del cuerpo (ids[], lane_ids[], mayúsculas, espacios).
  if (mencionaProtegido(body)) return error(404, "NOT_FOUND", "No encontrado.");

  // Antes de exigir permiso de escritura: una petición antigua completa solo puede consultar su recibo.
  if (servicio === "rateware-api" && (action === "lookup_rfx_award_receipt" ||
      (action === "award_rfx_lane_vendor" && body!.expected_updated_at == null && body!.operation_id))) {
    const legacy = action === "award_rfx_lane_vendor";
    const faltaVersion = () => error(409, "VERSION_REQUERIDA", "No se pudo confirmar una adjudicación anterior con estos datos. Recarga el evento y revisa la oferta antes de confirmar una decisión nueva.");
    const b = body!;
    if (!UUID.test(String(b.event_id)) || !UUID.test(String(b.rfx_lane_vendor_id)) || !UUID_RECIBO.test(String(b.operation_id)) ||
        !["primary", "backup"].includes(String(b.award_role)) || typeof b.award_reason !== "string" || !b.award_reason.trim() ||
        (b.award_notes != null && typeof b.award_notes !== "string") ||
        [b.id, b.invitation_id].some(id => id !== undefined && id !== b.rfx_lane_vendor_id) ||
        (b.rfx_event_id !== undefined && b.rfx_event_id !== b.event_id) || (b.notes !== undefined && b.notes !== b.award_notes))
      return legacy ? faltaVersion() : error(400, "INVALID_INPUT", "Indica el evento, la participación y los datos de la operación original.");
    const versionada = b.expected_updated_at != null;
    if ((!legacy && !versionada && b.confirma_sin_vigencia !== undefined) || versionada && (typeof b.expected_updated_at !== "string" || !Number.isFinite(Date.parse(b.expected_updated_at)) ||
        typeof b.confirma_sin_vigencia !== "boolean"))
      return error(400, "INVALID_INPUT", "Indica la versión y la confirmación de vigencia originales.");
    const evidencia = versionada ? { expected_updated_at: b.expected_updated_at, confirma_sin_vigencia: b.confirma_sin_vigencia } : {};
    const consulta = {
      ...evidencia,
      action: "lookup_rfx_award_receipt", event_id: String(b.event_id).toLowerCase(), rfx_lane_vendor_id: String(b.rfx_lane_vendor_id).toLowerCase(),
      operation_id: String(b.operation_id).toLowerCase(), award_role: b.award_role, award_reason: b.award_reason.trim(),
      ...(typeof b.award_notes === "string" ? { award_notes: b.award_notes.trim() } : {})
    };
    let lectura: Respuesta;
    try {
      lectura = await conLimite(op.enviar(servicio, consulta, autorizacion), op.timeoutMs ?? 25000);
    } catch {
      return legacy ? faltaVersion() : error(504, "SIN_RESPUESTA", "No se pudo consultar el recibo en Rateware.");
    }
    if (lectura.status !== 200) {
      if (legacy && ![401, 403, 404, 409].includes(lectura.status)) return faltaVersion();
      return { ...lectura, body: sinSecretos(lectura.body) };
    }
    const r = lectura.body;
    const headers = { "Cache-Control": "private, no-store" };
    if (r?.found === false) return legacy ? faltaVersion() : { status: 200, body: { found: false }, headers };
    if (r?.found !== true || r.event_id !== consulta.event_id || r.rfx_lane_vendor_id !== consulta.rfx_lane_vendor_id ||
        r.operation_id !== consulta.operation_id || r.award_role !== consulta.award_role ||
        (versionada && (r.expected_updated_at !== b.expected_updated_at || r.confirma_sin_vigencia !== b.confirma_sin_vigencia)))
      return legacy ? faltaVersion() : error(502, "RECIBO_INCIERTO", "Rateware no devolvió un recibo verificable.");
    return { status: 200, headers, body: {
      found: true, event_id: r.event_id, rfx_lane_vendor_id: r.rfx_lane_vendor_id, operation_id: r.operation_id,
      ...evidencia, award_role: r.award_role, ...(legacy ? { idempotent: true, row: { id: r.rfx_lane_vendor_id } } : {})
    } };
  }

  if (action === "carrier_recommendations") {
    // Solo el «Carrier fit» de un evento: la consulta acotada del Bid Room, no
    // el motor completo de inteligencia de Rateware.
    const config = body?.config && typeof body.config === "object" ? (body.config as Record<string, unknown>) : null;
    if (!config || config.rfx_carrier_fit !== true || !config.rfx_event_id)
      return error(400, "SOLO_CARRIER_FIT", "Fr8Bid solo consulta el Carrier fit de un evento.");
    if (esProtegido(config.rfx_event_id)) return error(404, "NOT_FOUND", "No encontrado.");
  }

  if (action === "list_rateware" && !esConsultaSegmento(body!)) {
    // Solo la consulta del historial del segmento: caja y operación, sin
    // búsqueda libre ni otros filtros (no es una puerta al tarifario).
    return error(400, "SOLO_HISTORIAL_SEGMENTO", "Fr8Bid solo consulta el historial del segmento de una ruta.");
  }

  if (action === "list_carrier_tariff_candidates" && !paginaTarifario.safeParse(body).success) {
    return error(400, "CONSULTA_TARIFARIO_INVALIDA", "Indica ciudades de origen y destino y una página válida del tarifario.");
  }

  if (action === "list_vendors" && !esConsultaContactos(body!)) {
    // Solo los contactos de carriers concretos (por id) o de su dominio: no es
    // una puerta al directorio completo de carriers.
    return error(400, "SOLO_CONTACTOS", "Fr8Bid solo consulta el contacto de carriers concretos o de su dominio.");
  }

  if (action === "list_contact_history" && !esHistorialDeCarrier(body!)) {
    return error(400, "SOLO_HISTORIAL_CARRIER", "Fr8Bid solo consulta el historial de contacto de un carrier.");
  }

  if (op.real && SOLO_SIMULADO[servicio].has(action)) {
    return error(501, "PASO_EN_RATEWARE", "Este paso todavía se hace en Rateware (Bid Room o Cola). Fr8Bid solo lo ejecuta en modo simulado.", { action });
  }

  if (action === "update_rfx_lane") {
    const bloqueo = await guardaRuta(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "update_rfx_event") {
    const patch = body?.patch && typeof body.patch === "object" ? (body.patch as Record<string, unknown>) : null;
    if (!patch) return error(400, "FALTA_PATCH", "update_rfx_event necesita patch.");
    if (body?.id != null && body?.event_id != null && String(body.id) !== String(body.event_id))
      return error(400, "EVENTO_CONTRADICTORIO", "La solicitud trae dos eventos distintos.");
    // Solo lo que cambia la página del evento: publicar o restaurar, cerrar a
    // ofertas (plazo y nota) y los modelos que acepta. Nada de shipper, rutas ni dueño.
    const ajenos = Object.keys(patch).filter((k) => !CAMPOS_EVENTO.has(k));
    if (ajenos.length) return error(400, "CAMPOS_NO_PERMITIDOS", `Desde Fr8Bid no se cambia ${ajenos.join(", ")} del evento.`);
    // El plazo que se escribe es una fecha AAAA-MM-DD completa (cerrar a ofertas la
    // manda así): nada de «2026-12-11basura» que el candado del plazo recortaría.
    if ("due_date" in patch && !esFecha(patch.due_date)) return error(400, "PLAZO_INVALIDO", "El plazo debe ser una fecha AAAA-MM-DD.");
    if ("status" in patch && !["open", "draft"].includes(String(patch.status ?? "").trim().toLowerCase()) && !ESTADOS_DE_CIERRE.has(String(patch.status ?? "").trim().toLowerCase()))
      return error(400, "ESTADO_INVALIDO", "El evento solo se publica o se restaura desde aquí.");
    if (ESTADOS_DE_CIERRE.has(String(patch.status ?? "").trim().toLowerCase())) {
      return error(409, "CIERRE_POR_ENTREGA", "Cerrar el evento en Rateware es la entrega: usa «Entregar a Rateware», que lleva su operation_id.");
    }
    if (String(patch.status ?? "").trim().toLowerCase() === "draft") {
      const bloqueo = await guardaRestaurar(body!, patch, autorizacion, op);
      if (bloqueo) return bloqueo;
    }
    if (String(patch.status ?? "").trim().toLowerCase() === "open") {
      // Publicar es solo desde borrador: «open» sobre un archivado o adjudicado lo reabriría sin candados.
      const lectura = await leerDetalle(body!.event_id ?? body!.id, autorizacion, op);
      if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se publicó.");
      if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
      if (String(lectura.body?.event?.status || "").trim().toLowerCase() !== "draft")
        return error(409, "EVENTO_NO_BORRADOR", "Solo se publica un evento en borrador. Para reabrir uno cerrado usa «Reabrir».");
      const plazo = candadoPlazoAlPublicar(patch, lectura.body?.event, op);
      if (plazo) return plazo;
      // Y en la misma escritura: si otra sesión lo publicó o archivó entretanto, Rateware no aplica el cambio.
      body!.expected_status = "draft";
    }
    // Los modelos que acepta el evento: solo la lista de claves o null (todos).
    // Rateware decide si todavía se pueden cambiar (bloqueo, adjudicaciones, estado).
    if ("accepted_commercial_models" in patch && "code" in parseAcceptedCommercialModels(patch.accepted_commercial_models)) {
      return error(400, "MODELOS_INVALIDOS", "Los modelos comerciales del evento son una lista de brokerage, cost_plus, sell_share o fee_plus (vacía o null = todos).");
    }
  }

  if (action === "extend_rfx_due_date_if_unchanged") {
    // Solo mover el plazo, con el plazo leído: nunca estado, notas ni otra cosa.
    const patch = body?.patch && typeof body.patch === "object" ? (body.patch as Record<string, unknown>) : null;
    if (!body?.event_id) return error(400, "FALTA_EVENTO", "Extender el plazo necesita event_id.");
    if (!patch || Object.keys(patch).join(",") !== "due_date" || !("expected_due_date" in body!))
      return error(400, "SOLO_PLAZO", "Solo se extiende el plazo y con el plazo leído (expected_due_date).");
    // La misma regla que la página: solo abierto o en borrador y hacia adelante
    // (bloqueoCambioPlazo). Uno cerrado se reabre con la reapertura atómica.
    const bloqueo = await guardaPlazo(body!, String(patch.due_date ?? ""), autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "reopen_rfx_event_if_unchanged" &&
      (Object.keys(body ?? {}).sort().join(",") !== "action,approval_expires_at,approval_signature,approval_text,event_id,expected_version,new_due_date,operation_id,reason" ||
        !UUID_RATEWARE.test(String(body?.event_id || "")) || !UUID_RATEWARE.test(String(body?.operation_id || "")) ||
        !/^[a-f0-9]{64}$/.test(String(body?.expected_version || "")) ||
        !/^[a-f0-9]{64}$/.test(String(body?.approval_signature || "")) ||
        !Number.isSafeInteger(body?.approval_expires_at))) {
    return error(400, "SOLO_REAPERTURA", "La reapertura requiere la aprobación firmada del MCP para el cambio exacto.");
  }

  if (action === "update_carrier_list_template") {
    // Solo membresía, con la versión leída: nunca nombre, descripción ni estado (archivar o
    // restaurar es del Administrador en Rateware).
    const patch = body?.patch && typeof body.patch === "object" ? (body.patch as Record<string, unknown>) : null;
    const claves = Object.keys(body ?? {}).filter(k => k !== "action").sort().join(",");
    if (claves !== "expected_version,patch,template_id" || !patch || Object.keys(patch).join(",") !== "vendor_ids" || !Array.isArray(patch.vendor_ids) || !Number.isSafeInteger(body?.expected_version))
      return error(400, "SOLO_MIEMBROS", "Desde Fr8Bid solo se cambia la membresía de una lista, con expected_version.");
  }

  if (esEscritura && !op.permitirEscrituras && op.soloBorradores && !SOLO_BORRADORES[servicio].has(action)) {
    return error(423, "SOLO_BORRADORES", "Fr8Bid está en modo «solo borradores»: este paso se hace en Rateware o con la aprobación del propietario.", { action });
  }

  if (esEscritura && !op.permitirEscrituras && !(op.soloBorradores && SOLO_BORRADORES[servicio].has(action))) {
    return error(423, "ESCRITURA_NO_AUTORIZADA", "Escribir en Rateware real requiere la aprobación del propietario para esta acción.", { action });
  }

  if (action === "closeout_awarded_rfx_to_rateware" && !UUID_RATEWARE.test(String(body?.operation_id || ""))) {
    return error(400, "OPERACION_INVALIDA", "La entrega necesita un operation_id generado antes del primer intento.");
  }

  if (action === "closeout_awarded_rfx_to_rateware" || action === "clear_rfx_award") {
    const bloqueo = await guardaEntrega(action, body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "draft_bid_room_carrier_message") {
    const texto = String(body?.body || "").trim();
    if (!texto || texto.length > 600) return error(400, "TEXTO_INVALIDO", "El texto del intento debe tener entre 1 y 600 caracteres.");
    if (!String(body?.idempotency_key || "").startsWith("fr8bid-intento-")) return error(400, "FALTA_CLAVE", "El intento necesita su clave para no duplicar borradores.");
  }

  if (action === "shortlist_rfx_lane_vendors" || action === "record_rfx_invitation_wave_review") {
    const bloqueo = await guardaPreparacion(action, body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "archive_rfx_event" || action === "delete_rfx_event") {
    // Un texto, nunca un arreglo: el candado de eventos protegidos compara el id tal cual.
    if (typeof body?.id !== "string" || !UUID.test(body.id)) return error(400, "FALTA_EVENTO", "Indica el evento.");
    if (body?.confirmed !== true || body?.confirmation_action !== action) return error(400, "SIN_CONFIRMAR", "Esta acción requiere confirmación explícita.");
    if (action === "archive_rfx_event") {
      // Un evento adjudicado ya se entregó a Rateware: archivarlo lo sacaría de la vista sin deshacer la entrega.
      const lectura = await leerDetalle(body.id, autorizacion, op);
      if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se archivó.");
      if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
      if (String(lectura.body?.event?.status || "").toLowerCase() === "awarded")
        return error(409, "EVENTO_ADJUDICADO", MOTIVO_ARCHIVAR_ENTREGADO);
      const lanes = rutasCompletas(lectura.body);
      if (!lanes) return error(504, "SIN_RESPUESTA", "No se pudieron comprobar las rutas del evento. No se archivó.");
      // Con una ruta ya adjudicada (aún sin entregar) tampoco: la adjudicación quedaría huérfana.
      if (lanes.some(rutaAdjudicadaCruda))
        return error(409, "EVENTO_CON_ADJUDICACION", MOTIVO_ARCHIVAR_ADJUDICADO);
      // Ni con una ruta desierta: restaurado quedaría sin salida (ver bloqueoArchivar).
      if (lanes.some(rutaDesiertaCruda))
        return error(409, "EVENTO_CON_DESIERTAS", MOTIVO_ARCHIVAR_DESIERTA);
    }
  }

  if (action === "reject_rfx_bid") {
    const bloqueo = await guardaRechazo(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "set_rfx_bid_commercial_model") {
    const bloqueo = await guardaModelo(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "set_rfx_lane_no_award") {
    const bloqueo = await guardaDesierta(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "create_outreach_campaign") {
    const bloqueo = await guardaCampana(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "update_rfx_bid" || action === "invite_rfx_lane_vendors" || action === "draft_bid_room_carrier_message" || action === "capture_rfx_bid_if_empty" || action === "mark_rfx_replied_if_empty") {
    const bloqueo = await guardaParticipaciones(action, body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "award_rfx_lane_vendor") {
    const bloqueo = await guardaAdjudicacion(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "save_rfx_lane_conditions") {
    const bloqueo = await guardaCondiciones(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  if (action === "generate_outreach_drafts") {
    const bloqueo = (await guardaCampanaDeEnvio(body!, autorizacion, op)) ?? (await guardaEventoAbierto(body!, autorizacion, op)) ?? (await guardaRevisados(body!, autorizacion, op));
    if (bloqueo) return bloqueo;
  }

  if (action === "send_outreach_messages" && op.pausarCorreoRfx)
    return error(423, "OUTREACH_EMAIL_PAUSED", "El correo RFx está pausado. Consulta la Cola para conciliar los envíos pendientes.");
  const avisosYaEnviados: string[] = [];
  if (action === "generate_rfx_award_notices" || action === "send_outreach_messages") {
    const bloqueo = await guardaAvisos(action, body!, autorizacion, op, avisosYaEnviados);
    if (bloqueo) return bloqueo;
  }
  if (action === "publish_rfx_shipper_proposal") {
    const bloqueo = await guardaPropuesta(body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }
  if (action === "prepare_whatsapp_rfx_reminder" || action === "send_whatsapp_outreach_messages") {
    const bloqueo = await guardaWhatsapp(action, body!, autorizacion, op);
    if (bloqueo) return bloqueo;
  }

  let respuesta: Respuesta;
  try {
    respuesta = await conLimite(op.enviar(servicio, body!, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "Rateware no respondió. El resultado es incierto: no se reintenta solo.", {
      incierta: esEscritura,
      operation_id: body?.operation_id ?? null
    });
  }
  const filtrado = filtrarProtegidos(respuesta.body);
  if (filtrado === null) return error(404, "NOT_FOUND", "No encontrado.");
  if (avisosYaEnviados.length && respuesta.status >= 200 && respuesta.status < 300 && Number.isSafeInteger(filtrado?.sent) && filtrado.sent >= 0) {
    return { ...respuesta, body: sinSecretos({ ...filtrado, sent: filtrado.sent + avisosYaEnviados.length, already_sent: avisosYaEnviados }) };
  }
  return { status: respuesta.status, body: sinSecretos(filtrado), headers: respuesta.headers };
}

// Entregar a Rateware: cada participación adjudicada tiene que seguir en la versión
// que se adjudicó (si el carrier o el equipo cambió la tarifa después, se entregaría
// otro precio). Quitar una adjudicación: nunca después de la entrega.
async function guardaEntrega(action: string, body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const eventId = body.event_id ?? body.rfx_event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Esta acción necesita event_id.");
  const lectura = await leerDetalle(eventId, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const estadoCrudo = String(lectura.body?.event?.status || "").trim().toLowerCase();
  if (action === "clear_rfx_award") {
    // Rateware toma `id` antes que `rfx_lane_vendor_id`: se valida uno solo y se manda ese mismo en los dos.
    const participacion = body.rfx_lane_vendor_id ?? body.id;
    if (!participacion) return error(400, "FALTA_PARTICIPACION", "Indica la participación.");
    if (body.id !== undefined && body.rfx_lane_vendor_id !== undefined && String(body.id) !== String(body.rfx_lane_vendor_id))
      return error(400, "PARTICIPACION_CONTRADICTORIA", "Llegaron dos participaciones distintas. No se quitó nada.");
    const participantes = ((lectura.body?.lanes || []) as any[]).flatMap((l) => l.invitations || []);
    const fila = participantes.find(v => String(v?.id) === String(participacion));
    if (!fila) return error(404, "NOT_FOUND", "La participación no pertenece a este evento.");
    if (["awarded", "closed", "archived"].includes(estadoCrudo) || participantes.some(v => v?.rateware_closeout_at))
      return error(409, "EVENTO_ENTREGADO", "El evento ya se entregó a Rateware: la adjudicación no se quita desde Fr8Bid.");
    if (fila.award_role != null && !coincideRetiroVisto(body, fila))
      return error(409, "RFX_AWARD_DECISION_CHANGED", "La adjudicación cambió o falta la versión que revisaste. Recarga el evento antes de anularla.");
    body.rfx_lane_vendor_id = participacion;
    body.id = participacion;
    return null;
  }
  // Reintento de una entrega ya hecha: Rateware devuelve el recibo guardado por operation_id.
  if (estadoCrudo === "awarded") return null;
  const d = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() });
  for (const ruta of d.rutas) {
    if (ruta.desiertaMotivo) continue;
    if (!primario(ruta)) return error(409, "RFX_AWARD_INCOMPLETE", `La ruta ${ruta.numero} necesita un primario activo antes de entregar.`);
    for (const p of activas(ruta)) {
      if (!p.rol) continue;
      const bloqueo = bloqueoVersionEntrega(p);
      if (bloqueo === "sin_moneda")
        return error(409, "OFERTA_SIN_MONEDA", "Confirma la moneda de la oferta y revalida la adjudicación antes de entregar.", { rfx_lane_vendor_id: p.id });
      if (bloqueo)
        return error(409, "OFERTA_CAMBIO_TRAS_ADJUDICAR", "Una oferta adjudicada cambió después de adjudicarla. Revalida la oferta desde la página del evento antes de entregar.", { rfx_lane_vendor_id: p.id });
    }
  }
  return null;
}

// I3/I4/D4 del lado del servidor: la interfaz muestra los candados, pero aquí
// se vuelven a comprobar con una lectura fresca antes de adjudicar. El rol lo
// comprueba Rateware (403), por eso aquí no cuenta.
async function guardaAdjudicacion(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.event_id) return error(400, "FALTA_EVENTO", "Adjudicar necesita event_id para comprobar los candados.");
  if (!String(body.award_reason || "").trim()) return error(400, "MOTIVO", "El motivo es obligatorio.");
  if (typeof body.expected_updated_at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(body.expected_updated_at) || !Number.isFinite(Date.parse(body.expected_updated_at)))
    return error(409, "VERSION_REQUERIDA", "Falta la versión de la oferta que revisaste. Recarga la página del evento y consulta el estado antes de confirmar otra decisión.");
  if (!UUID_RATEWARE.test(String(body.operation_id)) || !["primary", "backup"].includes(String(body.award_role)))
    return error(400, "ADJUDICACION_INVALIDA", "Indica la operación y el rol de la adjudicación que confirmaste.");
  if (!body.rfx_lane_vendor_id || [body.id, body.invitation_id].some((id) => id !== undefined && id !== body.rfx_lane_vendor_id))
    return error(400, "PARTICIPACION_CONTRADICTORIA", "Indica una sola participación para esta adjudicación.");
  let lectura: Respuesta;
  let rubros: Respuesta;
  let condiciones: Respuesta;
  const sinCondiciones = op.real && SOLO_SIMULADO["rateware-api"].has("list_rfx_lane_conditions");
  try {
    [lectura, rubros, condiciones] = await conLimite(
      Promise.all([
        op.enviar("rateware-api", { action: "list_rfx_detail", event_id: body.event_id }, autorizacion),
        op.enviar("rateware-api", { action: "list_rfx_segment_confirmations", event_id: body.event_id }, autorizacion),
        sinCondiciones
          ? Promise.resolve({ status: 200, body: { rows: [] }, headers: {} })
          : op.enviar("rateware-api", { action: "list_rfx_lane_conditions", event_id: body.event_id }, autorizacion)
      ]),
      op.timeoutMs ?? 25000
    );
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudieron comprobar los candados. No se adjudicó nada.");
  }
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (rubros.status !== 200) return { ...rubros, body: sinSecretos(rubros.body) };
  if (condiciones.status !== 200) return { ...condiciones, body: sinSecretos(condiciones.body) };
  const hoy = op.hoy?.() ?? hoyMexico();
  const d = detalle(lectura.body, [], null, { hoy, rubros: rubros.body?.rows || [], condiciones: condiciones.body?.rows || [] });
  for (const ruta of d.rutas) {
    const p = ruta.participaciones.find((x) => x.id === body.rfx_lane_vendor_id);
    if (!p) continue;
    const rol = body.award_role === "backup" ? "respaldo" : "primario";
    const candados = candadosAdjudicacion(d, ruta, p, { rol: "admin", hoy, entrega: { estado: "sin_preparar", operationId: null, error: null } }, rol);
    if (puedeAdjudicar(candados, body.confirma_sin_vigencia === true)) return null;
    return error(409, "CANDADO", "La adjudicación no cumple los candados.", { candados: candados.filter((c) => !c.ok) });
  }
  return error(404, "NOT_FOUND", "La participación no pertenece a este evento.");
}

// La captura del equipo y «marcar invitadas» llevan ids de participación, no
// de evento: se exige event_id y se comprueba con una lectura fresca que cada id
// es de ese evento (así un id ajeno, p. ej. de HDships, no pasa).
// Rechazar una oferta: la participación tiene que ser de este evento, tener
// oferta y no estar adjudicada; el evento, abierto o cerrado (no adjudicado ni
// archivado). Rateware vuelve a negar la adjudicada.
async function guardaRechazo(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.event_id) return error(400, "FALTA_EVENTO", "Esta acción necesita event_id.");
  if (!body.id) return error(400, "FALTA_PARTICIPACION", "Indica la participación.");
  if (!String(body.reason || "").trim()) return error(400, "FALTA_MOTIVO", "Rechazar una oferta necesita el motivo.");
  if (body.confirmed !== true || body.confirmation_action !== "reject_rfx_bid") return error(400, "SIN_CONFIRMAR", "Rechazar una oferta requiere confirmación explícita.");
  const lectura = await leerDetalle(body.event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const estado = String(lectura.body?.event?.status || "").toLowerCase();
  // «Cerrado a ofertas» es un evento abierto con el plazo vencido; «closed» en
  // Rateware ya es un evento cerrado y sus ofertas no se tocan.
  if (!["open", "live", "published"].includes(estado)) return error(409, "EVENTO_NO_PERMITE", "Solo se rechazan ofertas en un evento abierto o cerrado a ofertas.");
  const fila = ((lectura.body?.lanes || []) as any[]).flatMap((l) => l.invitations || []).find((v: any) => v.id === body.id);
  if (!fila) return error(404, "NOT_FOUND", "La participación no pertenece a este evento.");
  if (fila.bid_rate === null || fila.bid_rate === undefined) return error(409, "SIN_OFERTA", "Esta participación no tiene oferta.");
  if (["primary", "backup"].includes(String(fila.award_role || "").toLowerCase())) return error(409, "ADJUDICADA", "Una oferta adjudicada no se rechaza: primero quita la decisión.");
  // Solo la versión que se mostró: la petición la trae y la lectura fresca debe
  // tener la misma (rateware #225 lo vuelve a comprobar al escribir).
  const vista = Date.parse(String(body.expected_updated_at || ""));
  const actual = Date.parse(String(fila.updated_at || ""));
  if (!Number.isFinite(vista) || !Number.isFinite(actual) || actual !== vista)
    return error(409, "OFERTA_CAMBIO", "La oferta cambió desde que la viste o no se pudo comprobar su versión. No se rechazó nada; revísala otra vez.");
  return null;
}

// Definir el modelo comercial de una oferta: la participación tiene que ser de
// este evento, tener oferta y no estar adjudicada; el modelo, uno que el evento
// acepta; y la versión, la que se mostró. Solo viajan el modelo y su porcentaje:
// la tarifa, la vigencia y la fuente de la oferta no se pueden tocar por aquí.
// Rateware vuelve a comprobar todo al escribir (rateware #229).
const CAMPOS_MODELO = new Set(["action", "event_id", "id", "commercial_model", "marksman_margin_pct", "carrier_share_pct", "expected_updated_at", "confirmed", "confirmation_action"]);

async function guardaModelo(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.event_id) return error(400, "FALTA_EVENTO", "Esta acción necesita event_id.");
  if (!body.id) return error(400, "FALTA_PARTICIPACION", "Indica la participación.");
  if (Object.keys(body).some((k) => !CAMPOS_MODELO.has(k))) return error(400, "SOLO_MODELO", "Aquí solo se define el modelo comercial y su porcentaje.");
  if (body.confirmed !== true || body.confirmation_action !== "set_rfx_bid_commercial_model") return error(400, "SIN_CONFIRMAR", "Definir el modelo comercial requiere confirmación explícita.");
  for (const clave of ["marksman_margin_pct", "carrier_share_pct"]) {
    const pct = body[clave];
    if (pct !== null && pct !== undefined && !(typeof pct === "number" && Number.isFinite(pct) && pct >= 0 && pct <= 100))
      return error(400, "PORCENTAJE_INVALIDO", "El porcentaje va de 0 a 100.");
  }
  const lectura = await leerDetalle(body.event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const estado = String(lectura.body?.event?.status || "").toLowerCase();
  if (!["open", "live", "published"].includes(estado)) return error(409, "EVENTO_NO_PERMITE", "El modelo comercial de una oferta solo se define en un evento abierto o cerrado a ofertas.");
  const fila = ((lectura.body?.lanes || []) as any[]).flatMap((l) => l.invitations || []).find((v: any) => v.id === body.id);
  if (!fila) return error(404, "NOT_FOUND", "La participación no pertenece a este evento.");
  if (fila.bid_rate === null || fila.bid_rate === undefined) return error(409, "SIN_OFERTA", "Esta participación no tiene oferta.");
  if (["primary", "backup"].includes(String(fila.award_role || "").toLowerCase())) return error(409, "ADJUDICADA", "La oferta ya está adjudicada: quita la decisión antes de cambiar su modelo comercial.");
  const definido = teamDefinedCommercialModel(body.commercial_model, lectura.body?.event);
  if ("code" in definido) {
    return definido.code === "COMMERCIAL_MODEL_NOT_ACCEPTED"
      ? error(409, "MODELO_NO_ACEPTADO", `Este evento no acepta ese modelo comercial. Acepta: ${textoModelosAceptados(definido.accepted_models)}.`)
      : error(400, "MODELO_INVALIDO", "El modelo comercial es brokerage, cost_plus, sell_share o fee_plus.");
  }
  const vista = Date.parse(String(body.expected_updated_at || ""));
  const actual = Date.parse(String(fila.updated_at || ""));
  if (!Number.isFinite(vista) || !Number.isFinite(actual) || actual !== vista)
    return error(409, "OFERTA_CAMBIO", "La oferta cambió desde que la viste o no se pudo comprobar su versión. No se escribió nada; revísala otra vez.");
  return null;
}

// Propuesta al shipper: la pantalla solo dice qué evento y la vigencia. Las rutas y
// la tarifa de venta salen de una lectura fresca (versión adjudicada al primario y su
// modelo comercial), así lo publicado no depende de lo que mande el navegador.
// Sin notas: la liga del shipper no las muestra, así que no se publican.
const CAMPOS_PROPUESTA = new Set(["action", "event_id", "valid_through", "confirmed", "confirmation_action", "proposal_fingerprint", "base_proposal_id"]);
async function guardaPropuesta(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (typeof body.event_id !== "string" || !UUID.test(body.event_id)) return error(400, "FALTA_EVENTO", "Indica el evento.");
  if (Object.keys(body).some((k) => !CAMPOS_PROPUESTA.has(k))) return error(400, "SOLO_PROPUESTA", "La propuesta se calcula en el servidor: solo se indica el evento y la vigencia.");
  if (body.confirmed !== true || body.confirmation_action !== "publish_rfx_shipper_proposal") return error(400, "SIN_CONFIRMAR", "Publicar la propuesta requiere confirmación explícita.");
  if (body.valid_through != null && body.valid_through !== "" && !(typeof body.valid_through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.valid_through)))
    return error(400, "VIGENCIA_INVALIDA", "La vigencia es una fecha.");
  if (typeof body.valid_through === "string" && body.valid_through && body.valid_through < (op.hoy?.() ?? hoyMexico()))
    return error(400, "VIGENCIA_PASADA", "La vigencia ya pasó.");
  // La versión publicada que el Administrador tenía a la vista (null si no había). Rateware
  // solo publica si sigue siendo la vigente: un envío viejo que llega tarde, o uno que
  // salió antes de ver otra publicación, no sustituye lo publicado después.
  if (!("base_proposal_id" in body) || !(body.base_proposal_id === null || (typeof body.base_proposal_id === "string" && body.base_proposal_id.length > 0 && body.base_proposal_id.length <= 100)))
    return error(400, "FALTA_BASE", "Indica qué propuesta publicada tenías a la vista (o ninguna).");
  const lectura = await leerDetalle(body.event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se publicó nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const d = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() });
  const propuesta = propuestaDelEvento(d);
  if (propuesta.faltan.length) return error(409, "PROPUESTA_INCOMPLETA", `Antes de publicar: ${textoFaltan(propuesta.faltan)}.`);
  if (!propuesta.lineas.length) return error(409, "PROPUESTA_VACIA", "No hay rutas adjudicadas que publicar.");
  // Lo que se publica es lo que el Administrador revisó: si la adjudicación o sus
  // términos cambiaron desde que abrió la confirmación, no se publica.
  if (body.proposal_fingerprint !== huellaPropuesta(propuesta))
    return error(409, "PROPUESTA_CAMBIO", "La propuesta cambió desde que la revisaste. Vuelve a cargar la página y revísala antes de publicar.");
  body.lanes = lanesParaRateware(propuesta, lectura.body);
  body.event_lanes = rutasDelEvento(lectura.body);
  body.currency = propuesta.moneda;
  delete body.confirmed;
  delete body.confirmation_action;
  delete body.proposal_fingerprint;
  return null;
}

// Restaurar a borrador (deshacer «Archivar»): solo un evento archivado y solo el
// estado, nada más. Una lectura fresca comprueba el estado actual.
// Campos de una ruta que se corrigen desde la página del evento.
export const CAMPOS_RUTA = new Set([
  "origin", "destination", "origin_city", "origin_state", "origin_country",
  "destination_city", "destination_state", "destination_country",
  "equipment", "trailer", "config", "operation", "service",
  "weekly_volume", "annual_volume", "target_rate", "currency",
  "incumbent_vendor", "carrier_requirements", "notes"
]);

// Corregir una ruta: con el evento a la vista (borrador o abierto), solo campos de la lista,
// y una ruta que de verdad pertenezca a ese evento.
async function guardaRuta(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const evento = body.event_id, ruta = body.id;
  if (typeof evento !== "string" || !UUID.test(evento)) return error(400, "FALTA_EVENTO", "Indica el evento.");
  if (typeof ruta !== "string" || !UUID.test(ruta)) return error(400, "FALTA_RUTA", "Indica la ruta.");
  if (Object.keys(body).some((k) => !["action", "id", "event_id", "patch", "expected_updated_at"].includes(k))) return error(400, "CAMPO_EXTRA", "Corregir una ruta solo lleva id, event_id, patch y la versión opcional.");
  if ("expected_updated_at" in body && (typeof body.expected_updated_at !== "string" || !Number.isFinite(Date.parse(body.expected_updated_at))))
    return error(400, "VERSION_INVALIDA", "La versión de la ruta no es válida.");
  const patch = body.patch && typeof body.patch === "object" && !Array.isArray(body.patch) ? (body.patch as Record<string, unknown>) : null;
  const claves = patch ? Object.keys(patch) : [];
  if (!patch || !claves.length || claves.some((k) => !CAMPOS_RUTA.has(k))) return error(400, "CAMPOS_NO_PERMITIDOS", "Solo se corrigen datos de la ruta (origen, destino, caja, volumen, objetivo, notas).");
  // Valores: números finitos y no negativos (o null) en los numéricos; texto (o null) en el resto.
  const NUMERICOS = new Set(["weekly_volume", "annual_volume", "target_rate"]);
  for (const [k, v] of Object.entries(patch)) {
    const bien = NUMERICOS.has(k) ? v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0) : v === null || (typeof v === "string" && v.length <= 2000);
    if (!bien) return error(400, "VALOR_INVALIDO", `El valor de «${k}» no es válido.`);
  }
  if ((patch.origin !== undefined && !String(patch.origin ?? "").trim()) || (patch.destination !== undefined && !String(patch.destination ?? "").trim()))
    return error(400, "VALOR_INVALIDO", "Origen y destino no pueden quedar vacíos.");
  const lectura = await leerDetalle(evento, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se corrigió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (!["draft", "open"].includes(String(lectura.body?.event?.status || "").toLowerCase())) return error(409, "EVENTO_NO_PERMITE", "Solo se corrigen rutas de un evento en borrador o abierto.");
  const lanes: any[] = Array.isArray(lectura.body?.lanes) ? lectura.body.lanes : [];
  const fila = lanes.find((l) => l?.id === ruta);
  if (!fila) return error(404, "NOT_FOUND", "La ruta no pertenece a este evento.");
  if ("expected_updated_at" in body && body.expected_updated_at !== fila.updated_at)
    return error(409, "RFX_LANE_STATE_CHANGED", "La ruta cambió desde la vista previa. Recárgala antes de corregirla.");
  if (fila.no_award_at) return error(409, "RUTA_DESIERTA", "La ruta está declarada desierta; reábrela antes de corregirla.");
  // Sin la lista de invitaciones no se puede comprobar que la ruta no esté adjudicada.
  if (!Array.isArray(fila.invitations)) return error(504, "SIN_RESPUESTA", "No se pudo comprobar la ruta. No se corrigió nada.");
  const adjudicada = fila.invitations.some((v: any) => v?.award_role);
  if (adjudicada) return error(409, "RUTA_ADJUDICADA", "La ruta ya tiene primario o respaldo; quita la adjudicación antes de corregirla.");
  return null;
}

// Mover el plazo (extend_rfx_due_date_if_unchanged) con la misma regla que la
// página del evento: abierto o en borrador y hacia adelante. El MCP ya la cumple.
async function guardaPlazo(body: Record<string, unknown>, nueva: string, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const lectura = await leerDetalle(body.event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se movió el plazo.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  // Falla cerrado: el evento leído es este y su estado crudo es abierto o borrador
  // (el mapeo convierte un estado desconocido en «borrador»).
  const ev = lectura.body?.event;
  if (!ev || String(ev.id ?? "").toLowerCase() !== String(body.event_id).toLowerCase() || !["open", "draft"].includes(ev.status))
    return error(409, "PLAZO_NO_CAMBIA", "Solo se mueve el plazo de un evento abierto o en borrador.");
  // Falla cerrado: sin rutas e invitaciones completas no se puede descartar una adjudicación.
  const rutas = lectura.body?.lanes;
  if (!Array.isArray(rutas) || rutas.some((r: any) => !r || !Array.isArray(r.invitations)))
    return error(409, "PLAZO_NO_CAMBIA", "No se pudo leer el evento completo. No se movió el plazo.");
  const hoy = op.hoy?.() ?? hoyMexico();
  const motivo = bloqueoCambioPlazo(detalle(lectura.body, [], null, { hoy }), nueva, hoy);
  return motivo ? error(409, "PLAZO_NO_CAMBIA", motivo) : null;
}

async function guardaRestaurar(body: Record<string, unknown>, patch: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const id = body.event_id;
  if (typeof id !== "string" || !UUID.test(id)) return error(400, "FALTA_EVENTO", "Indica el evento.");
  if (Object.keys(patch).join(",") !== "status") return error(400, "SOLO_ESTADO", "Restaurar un evento solo cambia su estado a borrador.");
  // Rateware da prioridad a «id» sobre «event_id»: un id extra o distinto cambiaría otro evento.
  if (Object.keys(body).some((k) => !["action", "event_id", "patch", "expected_status"].includes(k))) return error(400, "IDENTIFICADOR_EXTRA", "Restaurar solo lleva event_id y el cambio de estado.");
  // Rateware escribe solo si el evento sigue archivado (condicional atómico).
  if (body.expected_status !== "archived") return error(400, "FALTA_ESTADO_ESPERADO", "Restaurar necesita expected_status «archived».");
  const lectura = await leerDetalle(id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se restauró.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (String(lectura.body?.event?.status || "").toLowerCase() !== "archived") return error(409, "NO_ARCHIVADO", "Solo se restaura un evento archivado.");
  // Con rutas decididas, el borrador no podría mover su plazo ni publicarse (bloqueoRestaurar).
  const lanes = rutasCompletas(lectura.body);
  if (!lanes) return error(504, "SIN_RESPUESTA", "No se pudieron comprobar las rutas del evento. No se restauró.");
  if (lanes.some((l) => rutaDesiertaCruda(l) || rutaAdjudicadaCruda(l)))
    return error(409, "RESTAURAR_CON_DECISIONES", MOTIVO_RESTAURAR_DECIDIDO);
  return null;
}
// Lo mismo que lee mapear.ts como ruta desierta.
const rutaDesiertaCruda = (l: any) => Boolean(l?.no_award_reason || l?.no_award_at);
const rutaAdjudicadaCruda = (l: any) => (l.invitations as any[]).some((v) => v?.award_role === "primary" || v?.award_role === "backup");
// Archivar y restaurar deciden por las rutas: sin la lista de rutas, o sin la de
// invitaciones de alguna, no se sabe si hay decisiones y se falla cerrado.
function rutasCompletas(detalle: any): any[] | null {
  const lanes = detalle?.lanes;
  if (!Array.isArray(lanes) || lanes.some((l) => !l || typeof l !== "object" || !Array.isArray(l.invitations))) return null;
  return lanes;
}

// Ruta desierta o reabierta: rutas de este evento, confirmación explícita, motivo al
// declarar, y las mismas reglas que la página del evento (evento cerrado a ofertas,
// ruta sin primario ni respaldo). Rateware no rechaza un evento ya adjudicado: aquí sí.
async function guardaDesierta(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!UUID.test(String(body.rfx_event_id || ""))) return error(400, "FALTA_EVENTO", "Indica el evento.");
  const ids = Array.isArray(body.lane_ids) ? body.lane_ids.map(String) : [];
  if (!ids.length || ids.length > 500 || ids.some((x) => !UUID.test(x)) || new Set(ids).size !== ids.length) return error(400, "FALTA_RUTA", "Indica entre 1 y 500 rutas válidas.");
  if (body.confirmed !== true || body.confirmation_action !== "set_rfx_lane_no_award") return error(400, "SIN_CONFIRMAR", "Esta acción requiere confirmación explícita.");
  const declarar = body.no_award !== false;
  if (declarar && !String(body.reason || "").trim()) return error(400, "FALTA_MOTIVO", "Declarar una ruta desierta necesita el motivo.");
  const lectura = await leerDetalle(body.rfx_event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  if (["closed", "archived", "awarded"].includes(String(lectura.body?.event?.status || "").toLowerCase())) return error(409, "EVENTO_NO_PERMITE", "El evento ya está cerrado; sus rutas ya no cambian.");
  const d = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() });
  for (const id of ids) {
    const ruta = d.rutas.find((r) => r.id === id);
    if (!ruta) return error(404, "NOT_FOUND", "Alguna ruta no pertenece a este evento.");
    const motivo = declarar ? bloqueoDesierta(d, ruta) : bloqueoReabrirRuta(d, ruta);
    if (motivo) return error(409, "NO_PERMITIDO", motivo);
  }
  return null;
}

async function guardaParticipaciones(action: string, body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.event_id) return error(400, "FALTA_EVENTO", "Esta acción necesita event_id.");
  const porId = action === "update_rfx_bid" || action === "capture_rfx_bid_if_empty" || action === "mark_rfx_replied_if_empty";
  const ids = porId ? [body.id] : action === "draft_bid_room_carrier_message" ? [body.rfx_lane_vendor_id] : Array.isArray(body.ids) ? body.ids : [];
  if (!ids.length || ids.some((x) => !x)) return error(400, "FALTA_PARTICIPACION", "Indica la participación.");
  if (porId && (!body.patch || typeof body.patch !== "object")) return error(400, "FALTA_PATCH", `${action} necesita patch.`);
  const patchCondicional = body.patch as Record<string, unknown> | undefined;
  if (action === "capture_rfx_bid_if_empty" && !(typeof patchCondicional?.bid_rate === "number" && patchCondicional.bid_rate > 0))
    return error(400, "SIN_TARIFA", "La captura necesita una tarifa mayor que cero.");
  if (action === "mark_rfx_replied_if_empty" && ("bid_rate" in (patchCondicional ?? {}) || !["responded", "declined"].includes(String(patchCondicional?.invitation_status || ""))))
    return error(400, "SIN_TARIFA", "«Ya respondió» solo marca respondió o rechazó, sin tarifa.");
  if (action === "invite_rfx_lane_vendors" && (body.confirmed !== true || body.confirmation_action !== "invite_rfx_lane_vendors"))
    return error(400, "SIN_CONFIRMAR", "Marcar como invitadas requiere confirmación explícita.");
  if (action === "draft_bid_room_carrier_message" && (body.confirmed !== true || body.confirmation_action !== "draft_bid_room_carrier_message"))
    return error(400, "SIN_CONFIRMAR", "Preparar el intento requiere confirmación explícita.");
  let lectura: Respuesta;
  try {
    lectura = await conLimite(op.enviar("rateware-api", { action: "list_rfx_detail", event_id: body.event_id }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  }
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const propias = new Set(((lectura.body?.lanes || []) as any[]).flatMap((l) => (l.invitations || []).map((v: any) => v.id)));
  if (ids.some((x) => !propias.has(x))) return error(404, "NOT_FOUND", "La participación no pertenece a este evento.");
  const estado = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() }).evento.estado;
  // Invitar o insistir solo con el evento recibiendo ofertas: con el plazo vencido
  // el carrier recibiría una liga que ya no deja cotizar.
  if ((action === "invite_rfx_lane_vendors" || action === "draft_bid_room_carrier_message") && estado !== "abierto")
    return error(409, "EVENTO_CERRADO", "El evento ya no recibe ofertas. Reábrelo o extiende el plazo antes de invitar o insistir.");
  // Una tarifa nueva sobre una participación adjudicada cambiaría el precio que se
  // entrega a Rateware sin volver a adjudicar.
  const filaDe = (id: unknown) => ((lectura.body?.lanes || []) as any[]).flatMap((l) => l.invitations || []).find((v: any) => v.id === id);
  const conTarifa = (action === "update_rfx_bid" || action === "capture_rfx_bid_if_empty") && (body.patch as any)?.bid_rate !== null && (body.patch as any)?.bid_rate !== undefined;
  if (conTarifa) {
    const fila = filaDe(body.id);
    if (fila?.award_role === "primary" || fila?.award_role === "backup")
      return error(409, "OFERTA_ADJUDICADA", "Esta oferta ya está adjudicada. Para cambiar la tarifa, quita primero la adjudicación.");
    if (estado === "adjudicado" || estado === "archivado")
      return error(409, "EVENTO_ENTREGADO", "El evento ya se entregó o se archivó: no se capturan ofertas nuevas.");
  }
  // update_rfx_bid sin tarifa reescribe bid_rate a null en rateware-api: solo se
  // usa para marcar «respondió» o «rechazó», y nunca sobre una oferta existente.
  const patch = body.patch as Record<string, unknown> | undefined;
  if (action === "update_rfx_bid" && (patch?.bid_rate === null || patch?.bid_rate === undefined)) {
    if (!["responded", "declined"].includes(String(patch?.invitation_status || "")))
      return error(400, "SIN_TARIFA", "Sin tarifa solo se puede marcar que el carrier respondió o rechazó.");
    const fila = ((lectura.body?.lanes || []) as any[]).flatMap((l) => l.invitations || []).find((v: any) => v.id === body.id);
    if (fila && fila.bid_rate !== null && fila.bid_rate !== undefined)
      return error(409, "YA_OFERTO", "Esta participación ya tiene oferta; no se marca como respuesta sin tarifa.");
  }
  return null;
}

// I8 y D3 del lado del servidor: generate_rfx_award_notices de rateware-api no
// exige el evento «awarded» y send_outreach_messages tampoco distingue avisos.
// Aquí, con lecturas frescas: avisos solo tras el recibo, solo mensajes de este
// evento y solo la versión que el Administrador vio. Desde el 24-oct-2026 los
// avisos de no adjudicación y de respaldo también salen desde la Mesa.
// WhatsApp por plantilla de Meta (rateware PR #215): solo el recordatorio de RFx y un mensaje por envío,
// con su versión y aprobación; el mensaje debe ser un recordatorio de WhatsApp de ese evento (lectura fresca).
// Rateware vuelve a revisar número, «no contactar», permiso, plantilla APROBADA y duplicados.
async function guardaWhatsapp(action: string, body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const eventId = body.rfx_event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Esta acción necesita el evento.");
  if (action === "prepare_whatsapp_rfx_reminder") {
    if (body.purpose !== "rfx_reminder" || !body.vendor_id || !body.reminder_window) return error(400, "SOLO_RECORDATORIO", "Solo el recordatorio de RFx por WhatsApp.");
    return null;
  }
  const ids: unknown[] = Array.isArray(body.ids) ? body.ids : [];
  const versiones = Array.isArray(body.expected_versions) ? body.expected_versions as any[] : [];
  if (ids.length !== 1 || !ids[0] || versiones.length !== 1 || versiones[0]?.id !== ids[0] || !versiones[0]?.updated_at || !versiones[0]?.whatsapp_approval)
    return error(400, "UN_WHATSAPP", "Un WhatsApp a la vez, con su versión y su aprobación.");
  if (body.confirmed !== true || body.confirmation_action !== "send_whatsapp_outreach_messages") return error(400, "SIN_CONFIRMAR", "Enviar requiere confirmación explícita.");
  let mensajes: Respuesta;
  try {
    mensajes = await conLimite(op.enviar("rateware-api", { action: "list_outreach_messages", rfx_event_id: eventId, channel: "whatsapp", limit: 200 }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar el mensaje. No se envió nada.");
  }
  if (mensajes.status !== 200) return { ...mensajes, body: sinSecretos(mensajes.body) };
  const filas: any[] = mensajes.body?.rows ?? mensajes.body?.messages ?? [];
  const m = filas.find((x) => x?.id === ids[0]);
  if (!m || m.channel !== "whatsapp" || m.rfx_event_id !== eventId || m.metadata?.whatsapp_purpose !== "rfx_reminder")
    return error(409, "MENSAJE_AJENO", "El mensaje no es un recordatorio de WhatsApp de este evento. No se envió nada.");
  return null;
}

async function guardaAvisos(action: string, body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy, yaEnviados: string[]): Promise<Respuesta | null> {
  const eventId = action === "send_outreach_messages" ? body.rfx_event_id : body.event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Esta acción necesita el evento.");
  const ids: unknown[] = Array.isArray(body.ids) ? body.ids : [];
  const versiones = new Map<unknown, unknown>(
    (Array.isArray(body.expected_versions) ? body.expected_versions : []).map((v: any) => [v?.id, v?.updated_at])
  );
  if (action === "send_outreach_messages") {
    if (!ids.length || ids.some((x) => typeof x !== "string" || !x) || new Set(ids).size !== ids.length) return error(400, "FALTA_MENSAJE", "Indica los avisos.");
    if (ids.some((x) => !versiones.get(x))) return error(400, "FALTA_VERSION", "Cada aviso necesita la versión exacta aprobada.");
    if (body.confirmed !== true || body.confirmation_action !== "send_outreach_messages")
      return error(400, "SIN_CONFIRMAR", "Enviar requiere confirmación explícita.");
    if ((body.provider !== "gmail" && body.provider !== "resend") || body.channel !== "email")
      return error(400, "CANAL", "Indica un proveedor de correo admitido para los avisos.");
    if (ids.length > MAXIMO_POR_LLAMADA) return error(400, "TANDA_GRANDE", `Se envía en tandas de hasta ${MAXIMO_POR_LLAMADA} avisos.`);
  }
  let lectura: Respuesta;
  let mensajes: Respuesta | null = null;
  try {
    [lectura, mensajes] = await conLimite(
      Promise.all([
        op.enviar("rateware-api", { action: "list_rfx_detail", event_id: eventId }, autorizacion),
        action === "send_outreach_messages" ? leerMensajes(eventId, ids, autorizacion, op) : Promise.resolve(null)
      ]),
      op.timeoutMs ?? 25000
    );
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se generó ni envió nada.");
  }
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const adjudicado = String(lectura.body?.event?.status || "") === "awarded";
  if (action === "generate_rfx_award_notices") {
    return adjudicado ? null : error(409, "RFX_NOT_CLOSED_OUT", "Los avisos de adjudicación se generan después del recibo de Rateware.");
  }
  if (!mensajes || mensajes.status !== 200) return mensajes ? { ...mensajes, body: sinSecretos(mensajes.body) } : null;
  const filas: any[] = mensajes.body?.rows || mensajes.body?.messages || [];
  const porId = new Map(filas.map((m) => [m.id, m]));
  const invitaciones: any[] = [];
  for (const id of ids) {
    const m = porId.get(id);
    if (!m) return error(404, "NOT_FOUND", "El aviso no pertenece a este evento.");
    const meta = m.metadata || {};
    if (meta.notice_type === "rfx_award_closeout" && op.sinAvisosDeAdjudicacion)
      return error(409, "EN_LA_MESA", "Los avisos de adjudicación se envían desde la página del evento.");
    // Prior acceptance may only be replayed when its completed receipt can be
    // verified below. Never forward a failed or inconsistent prior delivery.
    const registrado = aviso(m);
    if (registrado.estado === "incierto" && (m.status || m.delivery_status || m.send_result?.outcome || m.suppressed_at))
      return error(409, "OUTREACH_RECEIPT_UNCERTAIN", "Conciliar el intento previo en Rateware antes de volver a enviar.", { incierta: true });
    if (registrado.estado === "rebotado")
      return error(409, "OUTREACH_BOUNCED", "El mensaje tiene un rebote registrado. Revisa la entrega antes de continuar.");
    if ((registrado.reciboProveedor || registrado.envioPrevio || registrado.enviadoEn || registrado.entregaConfirmada) &&
        (registrado.entregaContradictoria || !["sent", "delivered"].includes(m.status) ||
          m.delivery_status === "failed" || m.delivery_status === "bounced")) {
      return error(409, "OUTREACH_RECEIPT_UNCERTAIN", "Conciliar el intento previo en Rateware antes de volver a enviar.", { incierta: true });
    }
    if (meta.notice_type !== "rfx_award_closeout") {
      // Invitaciones e intentos: solo a carriers con «Revisado» vigente (abajo).
      // La versión exacta la exige Rateware (expected_versions), y repetir la
      // misma tanda con su operation_id devuelve el resultado guardado.
      invitaciones.push(m);
      continue;
    }
    if (!adjudicado) return error(409, "RFX_NOT_CLOSED_OUT", "Sin recibo de Rateware no hay aviso de adjudicación.");

  }
  // Un estado manual o el recibo de otra operación no acredita la tanda actual.
  const enviadas = [];
  for (const id of ids) {
    const mensaje = porId.get(id);
    const comprobante = mensaje.send_result;
    const estadoEnviado = ["sent", "delivered"].includes(String(mensaje.status || "").toLowerCase());
    if (!estadoEnviado && !mensaje.provider_message_id && comprobante?.outcome !== "accepted") {
      if (mensaje.metadata?.notice_type === "rfx_award_closeout" && String(mensaje.updated_at) !== String(versiones.get(id)))
        return error(409, "OUTREACH_VERSION_CONFLICT", "El texto cambió desde que lo viste. Revísalo otra vez.");
      continue;
    }
    if (!estadoEnviado || mensaje.send_error || mensaje.delivery_error || mensaje.error ||
        !UUID_RECIBO.test(String(body.operation_id)) || comprobante?.operation_id !== String(body.operation_id).toLowerCase() ||
        comprobante.approval_contract !== "outreach-version-v1" || comprobante.approved_updated_at !== versiones.get(mensaje.id) ||
        comprobante.stage !== "completed" || comprobante.channel !== "email" || comprobante.provider !== body.provider ||
        comprobante.outcome !== "accepted" || !UUID_RECIBO.test(String(mensaje.send_attempt_id)) ||
        comprobante.attempt_id !== mensaje.send_attempt_id || !mensaje.provider_message_id ||
        comprobante.provider_message_id !== mensaje.provider_message_id)
      return error(409, "OUTREACH_RECEIPT_UNCERTAIN", "Hay un envío previo que no acredita la versión y la operación aprobadas. Revisa su recibo antes de continuar.", { incierta: true });
    enviadas.push(mensaje);
  }
  if (enviadas.length) {
    const fuera = new Set(enviadas.map((m) => m.id));
    if (enviadas.length === ids.length)
      return { status: 200, headers: {}, body: { sent: enviadas.length, duplicate: true, already_sent: [...fuera], message: "Estos mensajes ya se habían enviado; no se volvió a mandar nada." } };
    yaEnviados.push(...fuera);
    body.ids = ids.filter((x) => !fuera.has(x));
    if (Array.isArray(body.expected_versions)) body.expected_versions = (body.expected_versions as any[]).filter((v) => !fuera.has(v?.id));
    invitaciones.splice(0, invitaciones.length, ...invitaciones.filter((m) => !fuera.has(m.id)));
  }
  // Lo ya enviado se acredita con el proveedor original (arriba); solo lo nuevo exige el configurado.
  if (op.proveedorCorreo && body.provider !== op.proveedorCorreo)
    return error(409, "PROVEEDOR_DISTINTO", `Fr8Bid envía los avisos por ${op.proveedorCorreo === "resend" ? "Resend" : "Gmail"}. Recarga la página y vuelve a aprobar el envío.`);
  try {
    const pendientes = body.ids as string[];
    const detalles = await conLimite(Promise.all(pendientes.map(id =>
      op.enviar("rateware-api", { action: "get_outreach_message", id, rfx_event_id: eventId }, autorizacion)
    )), op.timeoutMs ?? 25000);
    for (const [i, respuesta] of detalles.entries()) {
      const id = pendientes[i];
      const row = respuesta.body?.row;
      if (respuesta.status !== 200 || !row || row.id !== id || row.rfx_event_id !== eventId || row.updated_at !== versiones.get(id))
        return error(409, "OUTREACH_VERSION_CONFLICT", "Revisa el detalle vigente del mensaje antes de aprobar.");
      if (!avisoEnviable(aviso(row)))
        return error(409, "OUTREACH_RECEIPT_UNCERTAIN", "Conciliar el intento previo en Rateware antes de volver a enviar.", { incierta: true });
    }
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar el detalle del mensaje.");
  }
  if (!invitaciones.length) return null;
  const estado = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() }).evento.estado;
  if (estado !== "abierto")
    return error(409, "EVENTO_CERRADO", "El evento no está recibiendo ofertas (en borrador o cerrado): no se envían invitaciones ni intentos.");
  // La invitación pudo retirarse o archivarse después de preparar el borrador.
  const vigentes = invitacionesVigentes(lectura.body);
  const vendorIds: string[] = [];
  for (const m of invitaciones) {
    const vendor = m.rfx_lane_vendor_id ? vigentes.get(String(m.rfx_lane_vendor_id)) : [...vigentes.values()].find((v) => v === String(m.vendor_id || ""));
    if (!vendor || (m.vendor_id && String(m.vendor_id) !== vendor))
      return error(409, "CARRIER_NO_INVITADO", "Un carrier ya no está invitado a este evento. No se envió nada.");
    vendorIds.push(vendor);
  }
  // La revisión pudo revocarse después de preparar el borrador.
  return comprobarRevisados(eventId, vendorIds, autorizacion, op, "No se envió nada.");
}

// Invitaciones que siguen vigentes en el detalle del evento: id de participación → carrier.
function invitacionesVigentes(detalleEvento: any): Map<string, string> {
  const vigentes = new Map<string, string>();
  for (const l of detalleEvento?.lanes || []) for (const lv of l.invitations || [])
    if (lv?.id && lv?.vendor_id && !["archived", "declined", "removed"].includes(String(lv?.invitation_status || "").toLowerCase()))
      vigentes.set(String(lv.id), String(lv.vendor_id));
  return vigentes;
}

export async function guardaEventoAbierto(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy, { tambienBorrador = false } = {}): Promise<Respuesta | null> {
  const eventId = body.event_id ?? body.rfx_event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Preparar invitaciones necesita el evento.");
  const lectura = await leerDetalle(eventId, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se preparó nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const estado = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() }).evento.estado;
  if (estado !== "abierto" && !(tambienBorrador && estado === "borrador"))
    return error(409, "EVENTO_CERRADO", "El evento ya no recibe ofertas: no se preparan invitaciones. Reábrelo o extiende el plazo.");
  return null;
}

// Los mensajes del evento en páginas de 200 hasta encontrar los que se van a enviar
// (un evento grande pasa de 200). Si Rateware ignora offset, la página se repite y se para.
async function leerMensajes(eventId: unknown, ids: unknown[], autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta> {
  const filas: any[] = [];
  const vistos = new Set<unknown>();
  let ultima: Respuesta | null = null;
  for (let pagina = 0; pagina < 10; pagina++) {
    const r = await op.enviar("rateware-api", { action: "list_outreach_messages", rfx_event_id: eventId, limit: 200, offset: pagina * 200 }, autorizacion);
    if (r.status !== 200) return r;
    ultima = r;
    const nuevas = ((r.body?.rows || r.body?.messages || []) as any[]).filter((m) => !vistos.has(m?.id));
    for (const m of nuevas) {
      vistos.add(m?.id);
      filas.push(m);
    }
    if (nuevas.length < 200 || ids.every((id) => vistos.has(id))) return { ...(ultima as Respuesta), body: { rows: filas } };
  }
  // Pasó de 2 000 mensajes sin encontrarlos todos: se dice, no se toma como «no es de este evento».
  return error(413, "DEMASIADOS_MENSAJES", "El evento tiene más de 2 000 mensajes y no se encontraron todos los seleccionados. No se envió nada; archiva borradores viejos y vuelve a intentarlo.");
}

async function leerDetalle(eventId: unknown, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | "sin_respuesta"> {
  try {
    return await conLimite(op.enviar("rateware-api", { action: "list_rfx_detail", event_id: eventId }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return "sin_respuesta";
  }
}

// Sumar un carrier y marcarlo «Revisado»: solo en un evento propio, abierto o
// en borrador, y sobre rutas o carriers de ese evento.
async function guardaPreparacion(action: string, body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const eventId = body.event_id || body.rfx_event_id;
  if (!eventId) {
    // Las pruebas del simulado preseleccionan antes de tener evento a la vista.
    if (!op.real && action === "shortlist_rfx_lane_vendors") return null;
    return error(400, "FALTA_EVENTO", "Esta acción necesita event_id.");
  }
  if (action === "shortlist_rfx_lane_vendors") {
    const ids = body.vendor_ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 25 || ids.some((x) => !x)) return error(400, "FALTA_CARRIER", "Indica entre 1 y 25 carriers.");
  } else {
    if (!body.vendor_id) return error(400, "FALTA_CARRIER", "Indica el carrier.");
    if (body.reviewed !== true) return error(400, "SOLO_REVISADO", "Fr8Bid solo marca «Revisado»; revocar se hace en Bidware.");
    if (body.confirmed !== true || body.confirmation_action !== "record_rfx_invitation_wave_review")
      return error(400, "SIN_CONFIRMAR", "Marcar «Revisado» requiere confirmación explícita.");
  }
  const lectura = await leerDetalle(eventId, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se escribió nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const d = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() });
  if (!["borrador", "abierto"].includes(d.evento.estado)) return error(409, "EVENTO_CERRADO", "El evento ya no acepta carriers nuevos.");
  if (action === "shortlist_rfx_lane_vendors") {
    if (!d.rutas.some((r) => r.id === body.lane_id)) return error(404, "NOT_FOUND", "La ruta no pertenece a este evento.");
    return null;
  }
  if (!d.rutas.some((r) => r.participaciones.some((p) => p.carrierId === body.vendor_id))) return error(404, "NOT_FOUND", "El carrier no está en este evento.");
  return null;
}

async function leerPlantillas(autorizacion: string | null, op: OpcionesProxy): Promise<Record<string, any>[] | null> {
  try {
    const r = await conLimite(op.enviar("rateware-api", { action: "list_outreach_templates" }, autorizacion), op.timeoutMs ?? 25000);
    return r.status === 200 ? r.body?.rows || [] : null;
  } catch {
    return null;
  }
}

// La campaña de Fr8Bid: una por evento, plantilla en español, audiencia «todos
// los elegibles» (la reduce reviewed_vendor_ids) y canal Gmail.
async function guardaCampana(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const c = body.campaign && typeof body.campaign === "object" ? (body.campaign as Record<string, any>) : null;
  if (!body.event_id || !c || c.rfx_event_id !== body.event_id) return error(400, "FALTA_EVENTO", "La campaña debe ser del evento.");
  if (c.idempotency_key !== claveCampana(String(body.event_id))) return error(400, "CAMPANA_FR8BID", "Fr8Bid solo crea su propia campaña del evento.");
  if (String(c.channel) !== "email" || c.audience_policy?.mode !== "all_eligible") return error(400, "CAMPANA_FR8BID", "La campaña de Fr8Bid es por Gmail y para todos los elegibles.");
  const lectura = await leerDetalle(body.event_id, autorizacion, op);
  if (lectura === "sin_respuesta") return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se creó nada.");
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const plantillas = await leerPlantillas(autorizacion, op);
  if (!plantillas) return error(503, "PLANTILLAS_NO_DISPONIBLES", "No se pudieron leer las plantillas. No se creó nada.");
  if (!esPlantillaInvitacion(plantillas.find((t) => t.id === c.template_id))) return error(409, "PLANTILLA", "La invitación sale solo con la plantilla en español.");
  return null;
}

// Preparar invitaciones: la campaña tiene que ser la de Fr8Bid de este evento y
// la plantilla, la de invitación en español (nunca la de PRUEBA).
async function guardaCampanaDeEnvio(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.campaign_id) return op.real ? error(400, "FALTA_CAMPANA", "Preparar invitaciones necesita la campaña de Fr8Bid del evento.") : null;
  if (!body.event_id) return error(400, "FALTA_EVENTO", "Esta acción necesita el evento.");
  if (String(body.channel || "") !== "email") return error(400, "CANAL", "Las invitaciones salen por Gmail.");
  let campanas: Respuesta;
  try {
    campanas = await conLimite(op.enviar("rateware-api", { action: "list_outreach_campaigns" }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar la campaña. No se preparó nada.");
  }
  if (campanas.status !== 200) return { ...campanas, body: sinSecretos(campanas.body) };
  const c = ((campanas.body?.rows || []) as any[]).find((x) => x.id === body.campaign_id);
  if (c && (c.rfx_event_id !== body.event_id || c.idempotency_key !== claveCampana(String(body.event_id))))
    return error(409, "CAMPANA_FR8BID", "La campaña no es la de Fr8Bid para este evento. No se preparó nada.");
  // El catálogo global trae solo las 100 más recientes y la lectura del evento no
  // trae idempotency_key: si la campaña no aparece, no se adivina por nombre.
  if (!c) return error(409, "CAMPANA_NO_VERIFICADA", "No pude comprobar que la campaña sea la de Fr8Bid para este evento. No se preparó nada.");
  const plantillas = await leerPlantillas(autorizacion, op);
  if (!plantillas) return error(503, "PLANTILLAS_NO_DISPONIBLES", "No se pudieron leer las plantillas. No se preparó nada.");
  if (!esPlantillaInvitacion(plantillas.find((t) => t.id === body.template_id))) return error(409, "PLANTILLA", "La invitación sale solo con la plantilla en español.");
  return null;
}

// Solo carriers con la marca «Revisado» vigente reciben invitación. Se lee la
// revisión en el momento; si la lectura falla, no se prepara ni envía nada.
async function guardaRevisados(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  const eventId = body.event_id || body.rfx_event_id;
  if (!eventId) return error(400, "FALTA_EVENTO", "Esta acción necesita el evento.");
  const ids = body.reviewed_vendor_ids;
  if (!Array.isArray(ids) || !ids.length || ids.some((x) => !x))
    return error(409, "REVISADOS_REQUERIDOS", "Las invitaciones se preparan solo para carriers marcados como «Revisado».");
  return comprobarRevisados(eventId, ids.map(String), autorizacion, op, "No se preparó nada.");
}

async function comprobarRevisados(eventId: unknown, vendorIds: string[], autorizacion: string | null, op: OpcionesProxy, nada: string): Promise<Respuesta | null> {
  let lectura: Respuesta;
  try {
    lectura = await conLimite(op.enviar("rateware-api", { action: "list_rfx_invitation_wave_reviews", rfx_event_id: eventId }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", `No se pudo comprobar la revisión de los carriers. ${nada}`);
  }
  if (lectura.status !== 200) return error(503, "REVISION_NO_DISPONIBLE", `No se pudo comprobar la revisión de los carriers. ${nada}`);
  const vigentes = revisionesVigentes(lectura.body?.rows || []);
  const faltan = [...new Set(vendorIds)].filter((v) => !v || vigentes[v]?.revisado !== true);
  if (faltan.length) return error(409, "CARRIER_SIN_REVISION", `${faltan.length} carrier(s) sin la marca «Revisado» vigente. ${nada}`, { vendor_ids: faltan });
  return null;
}

// R1 (biddingClosed) ya rechaza cambiar condiciones con el plazo vencido; el
// proxy lo comprueba antes con una lectura fresca y además valida la ruta.
async function guardaCondiciones(body: Record<string, unknown>, autorizacion: string | null, op: OpcionesProxy): Promise<Respuesta | null> {
  if (!body.event_id || !body.lane_id) return error(400, "FALTA_RUTA", "Indica el evento y la ruta.");
  let lectura: Respuesta;
  try {
    lectura = await conLimite(op.enviar("rateware-api", { action: "list_rfx_detail", event_id: body.event_id }, autorizacion), op.timeoutMs ?? 25000);
  } catch {
    return error(504, "SIN_RESPUESTA", "No se pudo comprobar el evento. No se guardó nada.");
  }
  if (lectura.status !== 200) return { ...lectura, body: sinSecretos(lectura.body) };
  const d = detalle(lectura.body, [], null, { hoy: op.hoy?.() ?? hoyMexico() });
  if (!["borrador", "abierto"].includes(d.evento.estado))
    return error(409, "EVENTO_CERRADO", "El evento ya está cerrado a ofertas: las condiciones ya no cambian.");
  if (!d.rutas.some((r) => r.id === body.lane_id)) return error(404, "NOT_FOUND", "La ruta no pertenece a este evento.");
  return null;
}

function conLimite<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

// Envío real: Edge Functions de rateware-prod, servidor a servidor.
export function enviarAEdgeFunctions(baseUrl: string, anonKey: string): Enviar {
  return async (servicio, body, autorizacion) => {
    const headers: Record<string, string> = { "content-type": "application/json", apikey: anonKey };
    if (autorizacion) headers.authorization = autorizacion;
    if (body.operation_id) headers["x-operation-id"] = String(body.operation_id);
    const r = await fetch(`${baseUrl.replace(/\/$/, "")}/functions/v1/${servicio}`, { method: "POST", headers, body: JSON.stringify(body) });
    const texto = await r.text();
    let json: unknown = null;
    try {
      json = texto ? JSON.parse(texto) : null;
    } catch {
      json = { error: "Respuesta no JSON de Rateware", code: "RESPUESTA_INVALIDA" };
    }
    const salida: Record<string, string> = {};
    for (const h of ["x-request-id", "x-operation-id"]) {
      const v = r.headers.get(h);
      if (v) salida[h] = v;
    }
    return { status: r.status, body: json, headers: salida };
  };
}
