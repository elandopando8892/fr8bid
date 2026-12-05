// Traduce la forma cruda de rateware-api al modelo de la Mesa. Los nombres de
// columna salen de rfx_lanes / rfx_lane_vendors (migraciones de Rateware) y de
// submit_bid en rfx-bid-api b11991f8. Campos marcados «sin verificar» se leyeron
// del código, no de una respuesta real.

import { conditionKeyFromRubric } from "../dominio/condiciones-r1.js";
import { huellaAviso, huellaOferta } from "../dominio/huella.js";
import { modeloEfectivo, modelosAceptados, modelosBloqueados } from "../dominio/modelo.js";
import { esProtegido } from "../dominio/protegidos.js";
import { hoyMexico } from "../dominio/recorrido.js";
import { revisionesVigentes } from "../dominio/revision.js";
import { cierreVigente } from "../dominio/cierre.js";
import type {
  AperturaCorreo,
  Aviso,
  CondicionRuta,
  Detalle,
  EstadoAviso,
  EstadoEvento,
  EstadoParticipacion,
  ModeloComercial,
  OfertaVersion,
  Participacion,
  Recibo,
  RespuestaCarrier,
  AvanceEvento,
  ResumenEvento,
  RubroEstado,
  Ruta
} from "../dominio/tipos.js";

type Fila = Record<string, any>;

const ESTADO_EVENTO: Record<string, EstadoEvento> = {
  draft: "borrador",
  open: "abierto",
  closed: "cerrado",
  awarded: "adjudicado",
  archived: "archivado"
};

const ESTADO_PARTICIPACION: Record<string, EstadoParticipacion> = {
  drafted: "preseleccionada",
  shortlisted: "preseleccionada",
  invited: "invitada",
  viewed: "vista",
  responded: "respondio",
  quoted: "respondio",
  bid_submitted: "respondio",
  declined: "declino",
  withdrawn: "declino",
  archived: "excluida"
};

// rfx_segment_confirmations.answer (rfx-bid-api SEGMENT_CONFIRMATION_ANSWERS);
// «disagree» es la negativa expresa que bloquea la entrega.
const RUBRO: Record<string, RubroEstado> = {
  pending: "sin_respuesta",
  agree: "de_acuerdo",
  exception: "excepcion",
  disagree: "no_puedo",
  not_applicable: "no_aplica"
};

// Estado de la Mesa a partir de Rateware. «abierto» con el plazo vencido es
// «cerrado a ofertas»: la liga ya no acepta versiones (rfx-bid-api dueState).
function estadoEvento(e: Fila, hoy: string): EstadoEvento {
  const base = ESTADO_EVENTO[e.status] || "borrador";
  if (base === "abierto" && e.due_date && String(e.due_date).slice(0, 10) < hoy) return "cerrado";
  return base;
}

// Estados de outreach_messages (OUTREACH_MANUAL_STATUSES de rateware-api).
// queued permite reanudar una tanda pausada; sending sigue pendiente de conciliación.
const ESTADO_AVISO: Record<string, EstadoAviso> = {
  drafted: "borrador",
  approved: "por_verificar",
  queued: "en_cola",
  sending: "incierto",
  sent: "aceptado",
  delivered: "aceptado",
  read: "aceptado",
  manual_sent: "aceptado",
  replied: "aceptado",
  delivery_unknown: "incierto",
  failed: "fallido",
  bounced: "rebotado"
};

const num = (x: unknown): number | null => (x === null || x === undefined || x === "" ? null : Number(x));
const moneda = (x: unknown): string | null => typeof x === "string" && /^[a-z]{3}$/i.test(x.trim()) ? x.trim().toUpperCase() : null;
const lugar = (ciudad: unknown, estado: unknown, libre: unknown) =>
  [ciudad, estado].filter(Boolean).join(", ") || String(libre || "—");

export const esPrueba = (nombre: unknown) => /PRUEBA CONTROLADA/i.test(String(nombre || ""));

// Una oferta sin modelo ya no se lee como cost plus: cuenta con el único modelo
// que acepta el evento o queda «sin elegir» (null). La huella lleva ese modelo.
function version(r: Fila, numero: number, aceptados: ModeloComercial[] | null): OfertaVersion {
  const propio = r.commercial_model ? String(r.commercial_model) : null;
  const base = {
    tarifaAllIn: Number(r.bid_rate),
    // La moneda operativa de la fila puede ser un valor por defecto de Rateware.
    moneda: moneda(r.bid_currency),
    modeloComercial: propio ?? modeloEfectivo(null, aceptados),
    carrierSharePct: num(r.carrier_share_pct),
    margenPct: num(r.marksman_margin_pct),
    capacidadSemanal: num(r.weekly_capacity),
    transitoDias: num(r.transit_days),
    vigenteHasta: r.valid_through ? String(r.valid_through).slice(0, 10) : null,
    esFinal: r.best_final === true
  };
  const fuente = r.response_source === "carrier_portal" ? "portal_carrier" : r.response_source === "import" ? "importacion" : "captura_equipo";
  return {
    ...base,
    numero,
    fuente,
    actor: String(r.actor || (fuente === "portal_carrier" ? "portal del carrier" : "equipo")),
    nota: r.notes || null,
    creadaEn: String(r.created_at || r.responded_at || ""),
    huella: huellaOferta(base),
    ...(!propio && base.modeloComercial ? { modeloDelEvento: true } : {})
  };
}

function instante(fecha: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(fecha)) return NaN;
  const dia = fecha.slice(0, 10);
  const medianoche = Date.parse(`${dia}T00:00:00Z`);
  // Date.parse normaliza ciertos días inexistentes, como el 30 de febrero.
  if (!Number.isFinite(medianoche) || new Date(medianoche).toISOString().slice(0, 10) !== dia) return NaN;
  return Date.parse(fecha);
}

const UUID_EVIDENCIA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function participacion(lv: Fila, confirmaciones: Fila[], aceptados: ModeloComercial[] | null): Participacion {
  // Rateware real: solo la versión vigente (columnas de rfx_lane_vendors).
  // Simulado: además `bid_revisions`, el historial que Rateware no expone.
  // Sin tarifa vigente (p. ej., una oferta rechazada) no hay versión que mostrar.
  const conTarifa = lv.bid_rate !== null && lv.bid_rate !== undefined;
  const revisiones: Fila[] = conTarifa && Array.isArray(lv.bid_revisions) ? lv.bid_revisions : [];
  const versiones = revisiones.length
    ? revisiones.map((r) => version(r, Number(r.revision), aceptados))
    : conTarifa
      ? [version({ ...lv, created_at: lv.responded_at }, 1, aceptados)]
      : [];
  const rol = lv.award_role === "primary" ? "primario" : lv.award_role === "backup" ? "respaldo" : null;
  let adjudicada: Participacion["adjudicada"] = null;
  if (rol && versiones.length) {
    // La cronología solo identifica una revisión cuando las fechas son coherentes.
    // La referencia a la evidencia de Rateware se conserva por separado.
    const corte = String(lv.awarded_at || "");
    const limite = instante(corte);
    const ordenadas = [...versiones].sort((a, b) => a.numero - b.numero);
    const fechas = ordenadas.map((v) => instante(v.creadaEn));
    const coherente = Number.isFinite(limite) && ordenadas.every((v, i) =>
      Number.isInteger(v.numero) && v.numero > 0 && Number.isFinite(fechas[i]) &&
      (i === 0 || (v.numero > ordenadas[i - 1].numero && fechas[i] > fechas[i - 1]))
    );
    const v = coherente ? ordenadas.filter((_v, i) => fechas[i] <= limite).at(-1) : undefined;
    if (v) adjudicada = { numero: v.numero, huella: v.huella, por: String(lv.awarded_by || ""), en: corte };
  }
  const rubros: Record<string, RubroEstado> = {};
  const condiciones: Participacion["condiciones"] = {};
  for (const c of confirmaciones) {
    if (c.rfx_lane_vendor_id !== lv.id) continue;
    const clave = conditionKeyFromRubric(c.rubric_key);
    const estado = RUBRO[c.answer] || "sin_respuesta";
    if (!clave) rubros[c.rubric_key] = estado;
    else condiciones[clave] = { estado, valor: c.value ?? null, comentario: c.comment || null, revision: num(c.condition_revision) };
  }
  const vendor = lv.vendors || {};
  return {
    id: lv.id,
    carrierId: lv.vendor_id,
    carrier: String(vendor.vendor_name || vendor.domain || "Carrier"),
    correo: vendor.primary_email || null,
    carrierBloqueado: String(vendor.status || "").toLowerCase() === "blocked",
    estado: ESTADO_PARTICIPACION[lv.invitation_status] || "invitada",
    rubros,
    condiciones,
    versiones,
    actualizadaEn: lv.updated_at ? String(lv.updated_at) : null,
    rol,
    operacionEvidencia: rol && typeof lv.award_evidence_operation_id === "string" && UUID_EVIDENCIA.test(lv.award_evidence_operation_id) ? lv.award_evidence_operation_id : null,
    motivo: lv.award_reason || null,
    adjudicada,
    entregadaEn: lv.rateware_closeout_at || null,
    vistaEn: lv.viewed_at || null,
    respondioEn: lv.responded_at || null
  };
}

// list_rfx_lane_conditions (R1): publicLaneCondition + rfx_lane_id.
export function condicion(c: Fila): CondicionRuta {
  return {
    clave: String(c.condition_key),
    grupo: String(c.group || ""),
    etiqueta: String(c.label_es || c.condition_key),
    tipo: c.kind,
    unidad: c.unit || null,
    comparador: c.comparator || null,
    opciones: c.choices || null,
    obligatoria: c.importance !== "preferred",
    objetivo: c.target ?? null,
    nota: c.note || null,
    revision: Number(c.revision || 1)
  };
}

function ruta(l: Fila, confirmaciones: Fila[], condiciones: Fila[] = [], aceptados: ModeloComercial[] | null = null): Ruta {
  return {
    id: l.id,
    numero: Number(l.lane_number || 1),
    origen: lugar(l.origin_city, l.origin_state, l.origin),
    destino: lugar(l.destination_city, l.destination_state, l.destination),
    equipo: [l.equipment, l.trailer].filter(Boolean).map(String).join(" · ") || "—",
    volumenSemanal: num(l.weekly_volume),
    objetivo: num(l.target_rate),
    moneda: moneda(l.currency),
    desiertaMotivo: l.no_award_reason || (l.no_award_at ? "Ruta desierta" : null),
    segmento: {
      operacion: String(l.operation || ""),
      caja: String(l.trailer || l.equipment || ""),
      paisOrigen: l.origin_country ? String(l.origin_country).toUpperCase() : null,
      paisDestino: l.destination_country ? String(l.destination_country).toUpperCase() : null,
      estadoOrigen: l.origin_state ? String(l.origin_state) : null,
      estadoDestino: l.destination_state ? String(l.destination_state) : null
    },
    condiciones: condiciones.filter((c) => c.rfx_lane_id === l.id).map(condicion),
    participaciones: (l.invitations || []).map((lv: Fila) => participacion(lv, confirmaciones, aceptados)),
    cruda: Object.fromEntries(Object.entries(l).filter(([k]) => k !== "invitations"))
  };
}

// generate_rfx_award_notices: metadata.notice_type «rfx_award_closeout», un
// mensaje por carrier (metadata.rfx_lane_vendor_ids) y award_summary con el
// conteo awarded/backup/not_awarded/no_award.
// list_rfx_carrier_replies.opens (píxel de Rateware): un renglón por mensaje que
// salió con píxel. Sin renglón, el correo salió antes del cambio.
export function aperturas(filas: Fila[] = []): Map<string, AperturaCorreo> {
  return new Map(
    filas
      .filter((f) => f && f.outreach_message_id)
      .map((f) => [String(f.outreach_message_id), { abiertoEn: f.first_opened_at || null, posibleEn: f.first_possible_at || null }])
  );
}

export function aviso(m: Fila, abiertos: Map<string, AperturaCorreo> = new Map()): Aviso {
  const meta: Fila = m.metadata && typeof m.metadata === "object" ? m.metadata : {};
  const base = { destinatario: String(m.recipient_email || ""), asunto: String(m.subject || ""), cuerpo: String(m.text_body || "") };
  const esAdjudicacion = meta.notice_type === "rfx_award_closeout";
  const estados = [m.status, m.delivery_status];
  const entregado = Boolean(m.delivered_at || m.read_at || estados.includes("delivered"));
  const incierto = estados.includes("sending") || estados.includes("delivery_unknown") || m.send_result?.outcome === "delivery_unknown";
  const bloqueado = m.suppressed_at || estados.includes("suppressed") || estados.includes("archived");
  const fallo = m.bounce_status || estados.includes("bounced") ? "rebotado" : estados.includes("failed") ? "fallido" : null;
  const conteo: Fila = meta.award_summary || {};
  const resultado = !esAdjudicacion ? null : conteo.awarded ? "adjudicado" : conteo.backup ? "respaldo" : "no_adjudicado";
  const vendor: Fila = m.vendors && typeof m.vendors === "object" ? m.vendors : {};
  const participaciones = Array.isArray(meta.rfx_lane_vendor_ids) && meta.rfx_lane_vendor_ids.length ? meta.rfx_lane_vendor_ids.map(String) : [String(m.rfx_lane_vendor_id)];
  return {
    id: m.id,
    tipo: esAdjudicacion ? "adjudicacion" : "invitacion",
    participacionId: String(m.rfx_lane_vendor_id),
    participaciones,
    resultado,
    canal: "gmail",
    ...base,
    huella: huellaAviso(base),
    version: String(m.updated_at || ""),
    estado: incierto || bloqueado ? "incierto" : fallo ?? ESTADO_AVISO[String(m.status)] ?? "incierto",
    reciboProveedor: m.provider_message_id || m.send_result?.provider_message_id || null,
    envioPrevio: Boolean(m.delivered_at || m.read_at || m.manual_sent_at || m.send_result?.outcome === "accepted" ||
      ["sent", "delivered", "read", "replied", "manual_sent"].includes(m.status) ||
      ["sent", "delivered", "read", "replied"].includes(m.delivery_status)),
    proveedorCorreo: m.provider === "resend" || m.send_result?.provider === "resend" ? "resend" : "gmail",
    entregaConfirmada: entregado && !fallo,
    entregaContradictoria: entregado && Boolean(fallo),
    motivo: m.delivery_error || m.last_error || null,
    enviadoEn: m.sent_at || null,
    whatsapp: vendor.whatsapp_phone ? String(vendor.whatsapp_phone) : null,
    whatsappNoContactar: vendor.whatsapp_do_not_contact === true,
    intento: meta.source === "bid_room_carrier_ask",
    enHilo: meta.gmail_reply_mode === "thread_reply",
    ...(abiertos.has(String(m.id)) ? { apertura: abiertos.get(String(m.id))! } : {})
  };
}

export function recibo(r: Fila): Recibo {
  return {
    operationId: String(r.receipt_operation_id),
    insertados: Number(r.inserted || 0),
    enlazados: Number(r.linked || 0),
    enRevision: Number(r.queued_for_review || 0),
    conservadosAprobados: Number(r.preserved_approved || 0),
    stagingIds: (r.existing_rate_staging_ids || []).map(String),
    estadoDestino: "pending_review",
    momento: String(r.committed_at || new Date().toISOString())
  };
}

export function detalle(
  crudo: Fila,
  mensajes: Fila[] = [],
  reciboCrudo: Fila | null = null,
  extra: { hoy?: string; rubros?: Fila[]; condiciones?: Fila[]; revisiones?: Fila[] | null; respuestas?: Fila[] | null; aperturas?: Fila[] } = {}
): Detalle {
  const abiertos = aperturas(extra.aperturas);
  const hoy = extra.hoy ?? hoyMexico();
  const e = crudo.event || {};
  if (esProtegido(e.id)) throw new Error("Evento protegido");
  const aceptados = modelosAceptados(e.rfx_master_package);
  return {
    evento: {
      id: e.id,
      folio: String(e.rfx_id || e.id),
      nombre: String(e.name || ""),
      shipper: String(e.customer || "—"),
      estado: estadoEvento(e, hoy),
      plazo: e.due_date || null,
      prueba: esPrueba(e.name),
      // Si en Rateware se reabrió con otro plazo, la marca vieja no aplica.
      cierre: ["cerrado", "adjudicado", "archivado"].includes(estadoEvento(e, hoy)) ? cierreVigente(e.notes, e.due_date) : null
    },
    rutas: (crudo.lanes || []).map((l: Fila) => ruta(l, extra.rubros || [], extra.condiciones || [], aceptados)).sort((a: Ruta, b: Ruta) => a.numero - b.numero),
    avisos: mensajes.filter((m) => !m.channel || m.channel === "email" || m.channel === "gmail").map((m) => aviso(m, abiertos)),
    recibo: reciboCrudo ? recibo(reciboCrudo) : null,
    paqueteMaestro: e.rfx_master_package ?? null,
    modelosAceptados: aceptados,
    modelosBloqueados: modelosBloqueados(e.rfx_master_package),
    revisiones: extra.revisiones ? revisionesVigentes(extra.revisiones) : null,
    ...(extra.respuestas === undefined ? {} : { respuestas: extra.respuestas === null ? null : respuestas(extra.respuestas) })
  };
}

// list_rfx_carrier_replies (R2): un renglón por rfx_lane_vendor con los
// canales donde el carrier contestó (email, bid_room_chat, whatsapp de Meta).
export function respuestas(filas: Fila[]): Record<string, RespuestaCarrier> {
  const salida: Record<string, RespuestaCarrier> = {};
  for (const f of filas) {
    const id = String(f.rfx_lane_vendor_id || "");
    if (!id) continue;
    const canales = (Array.isArray(f.channels) ? f.channels : [])
      .map((c: string) => (c === "email" ? "correo" : c === "bid_room_chat" ? "chat" : c === "whatsapp" ? "whatsapp" : null))
      .filter((c: string | null): c is "correo" | "chat" | "whatsapp" => Boolean(c));
    const correos = (Array.isArray(f.messages) ? f.messages : [])
      .filter((m: Fila) => typeof m?.gmail_message_id === "string" && m.gmail_message_id)
      .map((m: Fila) => ({ id: String(m.gmail_message_id), en: String(m.at || ""), de: m.from ? String(m.from) : null }));
    salida[id] = { participacionId: id, canales, primeraEn: String(f.first_reply_at || ""), ultimaEn: String(f.last_reply_at || f.first_reply_at || ""), correos };
  }
  return salida;
}

export function filasListado(crudo: Fila, anterior: "events" | "messages"): Fila[] {
  const filas = crudo?.rows !== undefined ? crudo.rows : crudo?.[anterior] ?? [];
  if (!Array.isArray(filas)) throw new Error("La respuesta del listado no contiene una lista válida.");
  return filas;
}

// Campos nuevos del listado de Rateware (rateware #253). Si falta alguno, el
// listado es el de antes: la lista no inventa ceros (null = «no se sabe»).
const numeroONull = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
export function avanceDelListado(e: Fila): AvanceEvento | null {
  const declinaron = numeroONull(e.declined_count);
  const sinResponder = numeroONull(e.pending_response_count);
  const invitados = numeroONull(e.invited_carrier_count);
  const sinInvitar = numeroONull(e.uninvited_carrier_count);
  if (declinaron === null || sinResponder === null || invitados === null || sinInvitar === null || typeof e.can_close !== "boolean") return null;
  return {
    declinaron,
    sinResponder,
    puedeCerrar: e.can_close,
    invitados,
    sinInvitar,
    sinInvitarRevisados: numeroONull(e.uninvited_reviewed_carrier_count),
    entregado: typeof e.handoff_confirmed === "boolean" ? e.handoff_confirmed : null,
    avisosPendientes: numeroONull(e.award_notice_pending_count)
  };
}

export function resumenes(crudo: Fila, hoy: string = hoyMexico()): ResumenEvento[] {
  // rateware-api devuelve `rows`; sin `lanes_preview`, solo `lane_count`.
  return filasListado(crudo, "events")
    .filter((e: Fila) => !esProtegido(e.id))
    .map((e: Fila) => ({
      id: e.id,
      folio: String(e.rfx_id || e.id),
      nombre: String(e.name || ""),
      shipper: String(e.customer || "—"),
      estado: estadoEvento(e, hoy),
      plazo: e.due_date || null,
      prueba: esPrueba(e.name),
      rutas: e.lanes_preview || [],
      numRutas: Number(e.lane_count ?? (Array.isArray(e.lanes_preview) ? e.lanes_preview.length : 0)) || 0,
      ofertas: Number(e.bid_count || 0),
      participaciones: Number(e.invitation_count || 0),
      cierre: estadoEvento(e, hoy) === "cerrado" ? cierreVigente(e.notes, e.due_date) : null,
      avance: avanceDelListado(e)
    }));
}
