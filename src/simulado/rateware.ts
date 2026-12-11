// Rateware simulado. Responde con la forma cruda de rateware-api y rfx-bid-api
// (b11991f8) para las acciones que usa la rebanada, con sus reglas: tenencia
// por owner_email (404), roles del servidor (403), liga cerrada (409), guardas
// de cierre y entrega atómica con recibo por operation_id.
//
// Lo que NO es Rateware real y está marcado: `bid_revisions` (Rateware no
// expone el historial de versiones por acción; ver contratos §4, I1) y las
// fallas inyectables de `fallas`.

import {
  checkConditionAnswer,
  conditionKeyFromRubric,
  normalizeLaneConditions,
  publicLaneCondition,
  RFX_CONDITION_CATALOG,
  RFX_CONDITION_CATALOG_VERSION,
  sameRequirement
} from "../dominio/condiciones-r1.js";
import { coincideRetiroVisto, UUID_RATEWARE } from "../dominio/operacion.js";
import { aviso } from "../cliente/mapear.js";
import {
  acceptedCommercialModels,
  acceptedCommercialModelsChangeDenial,
  capturedCommercialModel,
  commercialTermsPatch,
  effectiveCommercialModel,
  parseAcceptedCommercialModels,
  resolveCarrierCommercialModel,
  teamDefinedCommercialModel,
  withAcceptedCommercialModels
} from "../dominio/modelosAceptados.js";

export type Servicio = "rateware-api" | "rfx-bid-api";

export interface RespuestaSimulada {
  status: number;
  body: any;
  headers: Record<string, string>;
}

export interface UsuarioSimulado {
  clave: string;
  email: string;
  ownerEmail: string;
  roles: string[];
}

type Fila = Record<string, any>;

const ADMIN_ACTIONS = new Set([
  "award_rfx_lane_vendor",
  "clear_rfx_award",
  "set_rfx_lane_no_award",
  "closeout_awarded_rfx_to_rateware",
  "generate_rfx_award_notices",
  "send_outreach_messages",
  "reject_rfx_bid",
  "archive_rfx_event",
  "delete_rfx_event",
  "publish_rfx_shipper_proposal"
]);
const WRITE_ACTIONS = new Set([
  ...ADMIN_ACTIONS,
  "mark_rfx_reply_reading",
  "create_rfx_event",
  "import_rfx_lanes",
  "shortlist_rfx_lane_vendors",
  "invite_rfx_lane_vendors",
  "update_rfx_event",
  "update_rfx_bid",
  "generate_outreach_drafts",
  "save_rfx_lane_conditions",
  "update_rfx_lane",
  "draft_bid_room_carrier_message",
  "create_outreach_campaign",
  "record_rfx_invitation_wave_review",
  "capture_rfx_bid_if_empty",
  "mark_rfx_replied_if_empty",
  "extend_rfx_due_date_if_unchanged",
  "prepare_whatsapp_rfx_reminder",
  "send_whatsapp_outreach_messages",
  "set_rfx_bid_commercial_model"
]);

export class ErrorRed extends Error {
  constructor() {
    super("Sin respuesta de Rateware (simulado)");
  }
}

let contador = 0;
const nuevoId = (prefijo: string) => {
  contador += 1;
  const n = contador.toString(16).padStart(12, "0");
  return `${prefijo.padEnd(8, "0").slice(0, 8)}-0000-4000-8000-${n}`;
};

export class RatewareSimulado {
  usuarios = new Map<string, UsuarioSimulado>();
  vendors: Fila[] = [];
  // Historial que Rateware usa para «Carrier fit» (carrier_recommendations).
  fitCarrier = new Map<string, { score: number; evidence: string[]; gaps?: string[]; linked_rates?: number }>();
  // contact_history: rebotes de Gmail, ligas entregadas, envíos fallidos…
  historialContacto: Fila[] = [];
  // Tarifas aprobadas de rate_staging (list_rateware), para el historial del segmento.
  tarifas: Fila[] = [];
  events: Fila[] = [];
  lanes: Fila[] = [];
  laneVendors: Fila[] = [];
  // El registro privado de Rateware no forma parte de la fila enviada a la página.
  private rolesRevalidados = new Map<string, string>();
  private recibosAdjudicacion = new Map<string, { evento: string; participacion: string; payload: string; version: string | null; confirmaSinVigencia: boolean | null }>();
  // Propuestas al shipper (rateware #234): una vigente por evento, con versión.
  propuestas: Fila[] = [];
  aceptaciones: Fila[] = [];
  revisiones = new Map<string, Readonly<Fila>[]>();
  confirmaciones = new Map<string, Record<string, string>>();
  // Parche R1: condiciones por ruta y respuestas del carrier con dato.
  condicionesRuta: Fila[] = [];
  respuestasCondicion = new Map<string, Record<string, { answer: string; comment: string | null; value: unknown; condition_revision: number }>>();
  staging: Fila[] = [];
  recibos: Fila[] = [];
  mensajes: Fila[] = [];
  bitacora: Fila[] = [];
  llamadas: { servicio: Servicio; action: string }[] = [];
  // Marca «Revisado» de Bidware (saas_audit_log rfx.invitation_carrier.reviewed).
  revisionesCarrier: Fila[] = [];
  // outreach_campaigns y outreach_templates (plantillas globales de Rateware).
  campanas: Fila[] = [];
  plantillas: Fila[] = [
    { id: "tpl00000-0000-4000-8000-000000000001", owner_email: null, name: "SPRINT 15 · RFx carrier invitation (PRUEBA)", channel: "email", is_default: true, active: true },
    { id: "tpl00000-0000-4000-8000-000000000002", owner_email: null, name: "RFx carrier invitation - Spanish", channel: "multi", is_default: false, active: true }
  ];
  // Lo que list_rfx_carrier_replies (R2) encontraría en Gmail y en el chat.
  respuestasCarrier: Fila[] = [];
  // Contenido de cada correo de respuesta (get_rfx_carrier_reply) por gmail_message_id.
  correosCarrier = new Map<string, Fila>();
  // Borradores de la lectura automática (rfx_carrier_reply_readings, rateware #216 y la bandeja).
  lecturasIA: Fila[] = [];
  /** Bandeja «Por aprobar» (fr8bid_pending_approvals): solo guarda; nada se ejecuta al dejarla. */
  porAprobar: Fila[] = [];
  // outreach_email_opens: aperturas del píxel por mensaje (7-nov-2026).
  aperturasCorreo: Fila[] = [];
  // Resultado de send_outreach_messages por operation_id (repetirlo no reenvía).
  operacionesEnvio = new Map<string, Fila>();
  // cuotaGmail: cuántos mensajes más acepta Gmail hoy (null = sin límite).
  fallas = { perderRespuestaDe: new Set<string>(), sinResponder: new Set<string>(), cuotaGmail: null as number | null, fallarRevisiones: false, fallarRespuestas: false };
  // Plantilla de Meta del recordatorio (rateware PR #215) en los mappings: null = no registrada.
  plantillaRecordatorio: "APPROVED" | "PENDING" | "REJECTED" | null = null;
  // Acciones que este Rateware «todavía no tiene» (p. ej. sin desplegar): responden 400 «Unknown action.».
  sinDesplegar = new Set<string>();
  hoy: () => string = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());
  ahora: () => string = () => new Date().toISOString();

  agregarUsuario(u: UsuarioSimulado) {
    this.usuarios.set(u.clave, u);
    return u;
  }

  agregarVendor(ownerEmail: string, nombre: string, extra: Fila = {}) {
    const v = { id: nuevoId("ven"), owner_email: ownerEmail, vendor_name: nombre, primary_email: "sales@heymarksman.com", status: "active", ...extra };
    this.vendors.push(v);
    return v;
  }

  revisar(eventId: string, vendorId: string, revisado = true, por = "sales@heymarksman.com") {
    this.revisionesCarrier.push({ rfx_event_id: eventId, vendor_id: vendorId, reviewed: revisado, reviewed_at: this.ahora(), reviewed_by: por, channel: "email" });
  }

  tokenDe(laneVendorId: string) {
    return this.laneVendors.find((lv) => lv.id === laneVendorId)?.invitation_token as string;
  }

  // ——— Entrada única, igual que una Edge Function ———
  async llamar(servicio: Servicio, body: Fila, autorizacion: string | null): Promise<RespuestaSimulada> {
    const action = String(body?.action || "");
    this.llamadas.push({ servicio, action });
    if (this.fallas.sinResponder.has(action)) {
      this.fallas.sinResponder.delete(action);
      throw new ErrorRed();
    }
    try {
      const r = servicio === "rateware-api" ? this.ratewareApi(action, body, autorizacion) : this.rfxBidApi(action, body);
      if (this.fallas.perderRespuestaDe.has(action)) {
        this.fallas.perderRespuestaDe.delete(action);
        // El COMMIT ya ocurrió; la respuesta se pierde en el camino.
        throw new ErrorRed();
      }
      return r;
    } catch (e: any) {
      if (e instanceof ErrorRed) throw e;
      if (e instanceof Falla) return { status: e.status, body: { error: e.message, code: e.code }, headers: {} };
      throw e;
    }
  }

  private usuario(autorizacion: string | null): UsuarioSimulado {
    const clave = (autorizacion || "").replace(/^Bearer\s+sim:/i, "");
    const u = this.usuarios.get(clave);
    if (!u) throw new Falla(401, "Unauthorized", "UNAUTHORIZED");
    return u;
  }

  private evento(u: UsuarioSimulado, id: unknown): Fila {
    const e = this.events.find((x) => x.id === id && x.owner_email === u.ownerEmail);
    if (!e) throw new Falla(404, "RFx event not found", "NOT_FOUND");
    return e;
  }

  // Como accept_rfx_shipper_proposal (rateware #234), detrás de la liga del shipper:
  // solo la propuesta publicada y vigente, solo sus rutas, idempotente por ruta.
  aceptarPropuesta(proposalId: string, laneIds: string[], nombre: string | null = null) {
    const p = this.propuestas.find((x) => x.id === proposalId);
    if (!p) throw new Falla(404, "Proposal not found.", "NOT_FOUND");
    if (p.status !== "published") throw new Falla(409, "This proposal was updated. Reload the page to see the current one.", "RFX_PROPOSAL_REPLACED");
    if (p.valid_through && String(p.valid_through) < this.hoy()) throw new Falla(409, "The proposal is past its validity.", "RFX_PROPOSAL_EXPIRED");
    const suyas = new Set((p.lanes as Fila[]).map((l) => l.rfx_lane_id));
    if (!laneIds.length || laneIds.some((id) => !suyas.has(id))) throw new Falla(400, "One of the lanes is not part of this proposal.", "RFX_PROPOSAL_LANE_INVALID");
    for (const id of new Set(laneIds))
      if (!this.aceptaciones.some((a) => a.proposal_id === p.id && a.rfx_lane_id === id))
        this.aceptaciones.push({ proposal_id: p.id, rfx_lane_id: id, created_at: this.ahora(), accepted_by_name: nombre });
    return this.propuestaVigente(String(p.rfx_event_id));
  }

  private propuestaVigente(eventId: string) {
    const p = this.propuestas.find((x) => x.rfx_event_id === eventId && x.status === "published");
    if (!p) return null;
    const { rfx_event_id: _e, status: _s, ...resto } = p;
    return { ...resto, accepted: this.aceptaciones.filter((a) => a.proposal_id === p.id).map((a) => ({ rfx_lane_id: a.rfx_lane_id, accepted_at: a.created_at, accepted_by_name: a.accepted_by_name ?? null })) };
  }

  private laneVendor(u: UsuarioSimulado, id: unknown): Fila {
    const lv = this.laneVendors.find((x) => x.id === id);
    if (!lv) throw new Falla(404, "Carrier bid not found", "NOT_FOUND");
    this.evento(u, lv.rfx_event_id);
    return lv;
  }

  private bitacorar(u: string, accion: string, entidad: string, id: string, de: unknown, a: unknown, detalle: Fila = {}) {
    this.bitacora.push(Object.freeze({ actor: u, accion, entidad, entidad_id: id, de_estado: de ?? null, a_estado: a ?? null, momento: this.ahora(), ...detalle }));
  }

  private ratewareApi(action: string, body: Fila, autorizacion: string | null): RespuestaSimulada {
    const u = this.usuario(autorizacion);
    const roles = u.roles.length ? u.roles : ["viewer"];
    if ((ADMIN_ACTIONS.has(action) || action === "lookup_rfx_award_receipt") && !roles.includes("admin")) throw new Falla(403, "Esta acción es del Administrador.", "TEAM_ROLE_REQUIRED");
    if (WRITE_ACTIONS.has(action) && roles.includes("viewer") && !roles.includes("admin") && !roles.includes("operator"))
      throw new Falla(403, "Tu rol es de consulta.", "TEAM_ROLE_REQUIRED");
    const ok = (b: unknown, headers: Record<string, string> = {}) => ({ status: 200, body: b, headers });
    if (this.sinDesplegar.has(action)) throw new Falla(400, "Unknown action.", "UNKNOWN_ACTION");

    switch (action) {
      case "list_rfx_events": {
        const events = this.events.filter((e) => e.owner_email === u.ownerEmail).map((e) => ({
          ...e,
          lane_count: this.lanes.filter((l) => l.rfx_event_id === e.id).length,
          invitation_count: this.laneVendors.filter((lv) => lv.rfx_event_id === e.id).length,
          bid_count: this.laneVendors.filter((lv) => lv.rfx_event_id === e.id && lv.bid_rate !== null).length,
          lanes_preview: this.lanes.filter((l) => l.rfx_event_id === e.id).map((l) => `${l.origin_city} → ${l.destination_city} · ${l.equipment}`),
          ...(this.sinCamposDeAvance ? {} : this.avanceDelListado(e))
        }));
        return ok({ rows: events });
      }
      case "list_rfx_detail": {
        const event = this.evento(u, body.event_id || body.id);
        const lanes = this.lanes.filter((l) => l.rfx_event_id === event.id).map((l) => ({
          ...l,
          invitations: this.laneVendors.filter((lv) => lv.rfx_lane_id === l.id).map((lv) => this.invitacionCruda(lv))
        }));
        return ok({ event: { ...event }, lanes });
      }
      case "list_rfx_segment_confirmations": {
        const event = this.evento(u, body.event_id);
        const rows = this.laneVendors
          .filter((lv) => lv.rfx_event_id === event.id)
          .flatMap((lv) =>
            [
              ...Object.entries(this.confirmaciones.get(lv.id) || {}).map(([rubric_key, answer]) => ({
                rfx_lane_vendor_id: lv.id,
                vendor_id: lv.vendor_id,
                segment_key: this.lanes.find((l) => l.id === lv.rfx_lane_id)?.rfx_segment_key || "general",
                rubric_key,
                answer,
                comment: null,
                value: null,
                condition_revision: null
              })),
              ...Object.entries(this.respuestasCondicion.get(lv.id) || {}).map(([rubric_key, r]) => ({
                rfx_lane_vendor_id: lv.id,
                vendor_id: lv.vendor_id,
                segment_key: "lane",
                rubric_key,
                ...r
              }))
            ]
          );
        return ok({ rows });
      }
      case "list_rfx_condition_catalog":
        return ok({ version: RFX_CONDITION_CATALOG_VERSION, conditions: RFX_CONDITION_CATALOG });
      case "list_rfx_lane_conditions": {
        const event = this.evento(u, body.event_id);
        const rows = this.condicionesRuta
          .filter((c) => c.rfx_event_id === event.id)
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((c) => ({ rfx_lane_id: c.rfx_lane_id, updated_at: c.updated_at, ...publicLaneCondition(c) }));
        return ok({ version: RFX_CONDITION_CATALOG_VERSION, rows });
      }
      case "save_rfx_lane_conditions": {
        // Como R1: reemplaza el juego de la ruta; un cambio de importancia,
        // objetivo o nota sube la revisión y deja vieja la respuesta anterior.
        const event = this.evento(u, body.event_id);
        // biddingClosed de R1: status de cierre o plazo vencido.
        if (["closed", "awarded", "archived"].includes(event.status) || (event.due_date && event.due_date < this.hoy()))
          throw new Falla(409, "This bid event is closed. Route conditions cannot change.", "CONFLICT");
        const lane = this.lanes.find((l) => l.id === body.lane_id && l.rfx_event_id === event.id);
        if (!lane) throw new Falla(404, "RFx lane not found in this event.", "NOT_FOUND");
        let next: ReturnType<typeof normalizeLaneConditions>;
        try {
          next = normalizeLaneConditions(body.conditions);
        } catch (e) {
          throw new Falla(400, e instanceof Error ? e.message : "Invalid route conditions.", "BAD_REQUEST");
        }
        const actuales = new Map(this.condicionesRuta.filter((c) => c.rfx_lane_id === lane.id).map((c) => [c.condition_key, c]));
        const filas = next.map((row) => {
          const antes = actuales.get(row.condition_key);
          const revision = !antes ? 1 : sameRequirement(antes, row) ? antes.revision : antes.revision + 1;
          return { ...row, rfx_event_id: event.id, rfx_lane_id: lane.id, revision, updated_at: this.ahora() };
        });
        const quitadas = [...actuales.keys()].filter((k) => !next.some((r) => r.condition_key === k));
        this.condicionesRuta = [...this.condicionesRuta.filter((c) => c.rfx_lane_id !== lane.id), ...filas];
        this.bitacorar(u.email, "bid_room.lane.conditions", "rfx_lanes", lane.id, null, null, { keys: filas.map((f) => f.condition_key), removed: quitadas });
        return ok({ version: RFX_CONDITION_CATALOG_VERSION, rows: filas.map((f) => ({ rfx_lane_id: f.rfx_lane_id, ...publicLaneCondition(f) })), removed: quitadas });
      }
      case "list_rfx_invitation_wave_reviews": {
        const event = this.evento(u, body.rfx_event_id || body.event_id);
        if (this.fallas.fallarRevisiones) throw new Falla(500, "Review log unavailable", "REVIEWS_UNAVAILABLE");
        return ok({ rows: this.revisionesCarrier.filter((r) => r.rfx_event_id === event.id).map((r) => ({ ...r })) });
      }
      case "record_rfx_invitation_wave_review": {
        // Como rateware-api: la marca «Revisado» de Bidware (saas_audit_log).
        const event = this.evento(u, body.rfx_event_id || body.event_id);
        const vendorId = String(body.vendor_id || "");
        if (!this.laneVendors.some((lv) => lv.rfx_event_id === event.id && lv.vendor_id === vendorId))
          throw new Falla(409, "This carrier is not part of the selected RFx.", "NOT_PARTICIPATING");
        const fila = { rfx_event_id: event.id, vendor_id: vendorId, reviewed: body.reviewed !== false, reviewed_at: this.ahora(), reviewed_by: u.ownerEmail, channel: body.channel || null, contact_snapshot: body.contact_snapshot || {} };
        this.revisionesCarrier.push(fila);
        return ok({ row: { ...fila } });
      }
      case "list_outreach_templates": {
        const rows: Fila[] = this.plantillas.filter((t) => t.active && (!t.owner_email || t.owner_email === u.ownerEmail)).map((t) => ({ ...t, whatsapp_meta: null }));
        // Como rateware-api: cada plantilla con su mapping de Meta (whatsapp_meta).
        if (this.plantillaRecordatorio) rows.push({ id: "tpl00000-0000-4000-8000-000000000003", owner_email: u.ownerEmail, name: "Recordatorio RFx WhatsApp", channel: "whatsapp", is_default: false, active: true,
          meta_template_name: "rateware_rfx_reminder_es", whatsapp_meta: { meta_template_name: "rateware_rfx_reminder_es", meta_template_language: "es_MX", meta_template_category: "UTILITY", meta_template_status: this.plantillaRecordatorio } });
        return ok({ rows });
      }
      case "list_outreach_campaigns": {
        const propias = this.campanas.filter((c) => c.owner_email === u.ownerEmail && c.status !== "archived");
        // Como rateware-api: con rfx_event_id, lectura completa y acotada al evento.
        if (Object.prototype.hasOwnProperty.call(body, "rfx_event_id")) {
          const ev = this.evento(u, body.rfx_event_id);
          // Mismas columnas que rateware-api: sin idempotency_key ni remitente.
          const rows = propias
            .filter((c) => c.rfx_event_id === ev.id)
            .map((c) => ({ id: c.id, organization_id: "org-simulada", owner_email: c.owner_email, rfx_event_id: c.rfx_event_id, template_id: c.template_id, name: c.name, status: c.status, audience_policy: c.audience_policy, created_at: c.created_at, updated_at: c.updated_at }));
          return ok({ rows, total: rows.length, complete: true, has_more: false, campaign_read_version: 1, rfx_event_id: ev.id, organization_id: "org-simulada" });
        }
        // Como rateware-api: el catálogo global trae solo las 100 más recientes.
        return ok({ rows: [...propias].reverse().slice(0, 100).map((c) => ({ ...c })) });
      }
      case "create_outreach_campaign": {
        const c: Fila = body.campaign && typeof body.campaign === "object" ? body.campaign : {};
        if (!c.name) throw new Falla(400, "Campaign name is required.", "NAME_REQUIRED");
        if (c.rfx_event_id) this.evento(u, c.rfx_event_id);
        const previa = c.idempotency_key ? this.campanas.find((x) => x.owner_email === u.ownerEmail && x.idempotency_key === c.idempotency_key) : null;
        if (previa) return ok({ row: { ...previa }, reused: true });
        const fila = { id: nuevoId("cmp"), owner_email: u.ownerEmail, status: "draft", channel: "email", audience_policy: { mode: "all_eligible" }, ...c };
        this.campanas.push(fila);
        return ok({ row: { ...fila } });
      }
      case "list_rfx_carrier_replies": {
        const event = this.evento(u, body.event_id);
        if (this.fallas.fallarRespuestas) throw new Falla(500, "Gmail reply lookup failed", "REPLIES_UNAVAILABLE");
        const ids = new Set(this.laneVendors.filter((lv) => lv.rfx_event_id === event.id).map((lv) => lv.id));
        const mensajes = new Set(this.mensajes.filter((m) => m.rfx_event_id === event.id).map((m) => m.id));
        return ok({
          event_id: event.id,
          checked_at: this.ahora(),
          email_status: "checked",
          rows: this.respuestasCarrier.filter((r) => ids.has(r.rfx_lane_vendor_id)).map((r) => ({ ...r })),
          opens_status: "checked",
          opens: this.aperturasCorreo.filter((a) => mensajes.has(a.outreach_message_id)).map((a) => ({ ...a }))
        });
      }
      case "create_fr8bid_pending_approval": {
        const event = this.evento(u, body.event_id);
        const previa = this.porAprobar.find((x) => x.request_key === body.request_key && x.requested_by_email === u.email);
        if (previa) return ok({ approval: { ...previa }, already: true });
        const fila = { id: `aprob-${this.porAprobar.length + 1}`, rfx_event_id: event.id, tool: body.tool, args: body.args, reason: body.reason, request_key: body.request_key,
          preview: body.preview ?? null, preview_hash: body.preview_hash ?? null, client: body.client ?? null, status: "pending",
          requested_by_email: u.email, requested_by: u.email, version: 1, event_name: event.name, event_rfx_id: event.rfx_id, created_at: this.ahora(), expires_at: new Date(Date.parse(this.ahora()) + 72 * 3600_000).toISOString() };
        this.porAprobar.push(fila);
        return ok({ approval: { ...fila }, already: false });
      }
      case "list_fr8bid_pending_approvals":
        return ok({ approvals: this.porAprobar.filter((x) => this.events.some((e) => e.id === x.rfx_event_id && e.owner_email === u.ownerEmail)).map((x) => ({ ...x })), has_more: false });
      case "list_rfx_reply_readings": {
        const event = this.evento(u, body.event_id);
        const filas = this.lecturasIA.filter((l) => l.rfx_event_id === event.id).sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)));
        return ok({
          event_id: event.id,
          readings: filas.slice(0, 200).map(({ gmail_message_id, vendor_id, received_at, status, reading, error, created_at, reviewed_at, review_outcome }) => ({ gmail_message_id, vendor_id, received_at, status, reading, error, created_at, reviewed_at: reviewed_at ?? null, review_outcome: review_outcome ?? null }))
        });
      }
      // Bandeja (rateware #235): lo pendiente de los eventos abiertos de la cuenta, lo más reciente primero.
      case "list_rfx_reply_inbox": {
        const abiertos = new Map(this.events.filter((e) => e.owner_email === u.ownerEmail && e.status === "open").map((e) => [e.id, e]));
        const filas = this.lecturasIA
          .filter((l) => !l.reviewed_at && abiertos.has(l.rfx_event_id))
          .sort((a, b) => String(b.received_at ?? "").localeCompare(String(a.received_at ?? "")));
        return ok({
          readings: filas.slice(0, 200).map((l) => {
            const e = abiertos.get(l.rfx_event_id)!;
            const v = this.vendors.find((x) => x.id === l.vendor_id);
            return { rfx_event_id: l.rfx_event_id, event_name: e.name ?? null, event_rfx_id: e.rfx_id ?? null, event_due_date: e.due_date ?? null, gmail_message_id: l.gmail_message_id, vendor_id: l.vendor_id ?? null, vendor_name: v?.vendor_name ?? null, received_at: l.received_at ?? null, status: l.status, reading: l.reading ?? null, error: l.error ?? null, created_at: l.created_at };
          }),
          has_more: filas.length > 200
        });
      }
      case "mark_rfx_reply_reading": {
        const event = this.evento(u, body.event_id);
        const id = String(body.gmail_message_id || "");
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw new Falla(400, "gmail_message_id is required.", "400");
        const outcome = String(body.outcome || "");
        if (!["captured", "declined", "answered", "dismissed"].includes(outcome)) throw new Falla(400, "outcome must be captured, declined, answered or dismissed.", "400");
        const l = this.lecturasIA.find((x) => x.rfx_event_id === event.id && x.gmail_message_id === id);
        if (!l) return ok({ event_id: event.id, reading: null, already: false, missing: true });
        const ya = Boolean(l.reviewed_at);
        if (!ya) Object.assign(l, { reviewed_at: this.ahora(), reviewed_by: u.ownerEmail, review_outcome: outcome });
        return ok({ event_id: event.id, reading: { gmail_message_id: id, reviewed_at: l.reviewed_at, reviewed_by: l.reviewed_by, review_outcome: l.review_outcome }, already: ya });
      }
      case "get_rfx_carrier_reply": {
        const event = this.evento(u, body.event_id);
        const correo = this.correosCarrier.get(String(body.gmail_message_id || ""));
        if (!correo || correo.event_id !== event.id) throw new Falla(404, "This email is not a carrier reply to this RFx.", "404");
        return ok({ ...correo });
      }
      case "list_vendors": {
        // Como list_vendors con lightweight: por ids o búsqueda (nombre o dominio).
        const ids = Array.isArray(body.ids || body.vendor_ids) ? (body.ids || body.vendor_ids).map(String) : null;
        const buscar = String(body.search || "").trim().toLowerCase();
        const limit = Math.min(Math.max(Number(body.limit) || 75, 1), 1000);
        const rows = this.vendors
          .filter((v) => v.owner_email === u.ownerEmail)
          .filter((v) => !ids || ids.includes(v.id))
          .filter((v) => !buscar || [v.vendor_name, v.domain, v.primary_email].some((x) => String(x || "").toLowerCase().includes(buscar)))
          .slice(0, limit)
          .map(({ owner_email: _o, ...resto }) => ({ secondary_emails: [], whatsapp_phone: null, whatsapp_do_not_contact: false, contact_name: null, domain: null, ...resto }));
        return ok({ rows, total: rows.length, limit, offset: 0 });
      }
      case "list_contact_history": {
        const limit = Math.min(Math.max(Number(body.limit) || 300, 25), 1000);
        const todas = this.historialContacto.filter((h) => h.owner_email === u.ownerEmail && (!body.vendor_id || h.vendor_id === body.vendor_id));
        const rows = todas.slice(0, limit).map(({ owner_email: _o, ...resto }) => ({ ...resto }));
        return ok({ rows, total: todas.length, offset: 0, limit, has_more: rows.length < todas.length });
      }
      case "list_rateware": {
        // Como list_rateware con column_filters: arreglo = coincidencia exacta;
        // solo status approved y de la misma organización, con vendors(...).
        const filtros: Fila = body.column_filters && typeof body.column_filters === "object" ? body.column_filters : {};
        const limit = Math.min(Math.max(Number(body.limit) || 500, 1), 1000);
        const offset = Math.max(Number(body.offset) || 0, 0);
        const todas = this.tarifas
          .filter((t) => t.owner_email === u.ownerEmail && t.status === "approved")
          .filter((t) => Object.entries(filtros).every(([k, v]) => (Array.isArray(v) ? v.map(String).includes(String(t[k])) : String(t[k] || "").toLowerCase().includes(String(v).toLowerCase()))));
        const rows = todas.slice(offset, offset + limit).map((t) => {
          const v = this.vendors.find((x) => x.id === t.vendor_id);
          const { owner_email: _o, ...resto } = t;
          return { ...resto, vendors: v ? { vendor_name: v.vendor_name, domain: v.domain || null, primary_email: v.primary_email, base_stage: v.base_stage || null, status: v.status } : null };
        });
        return ok({ rows, total: todas.length, limit, offset, has_more: offset + rows.length < todas.length });
      }
      case "carrier_recommendations": {
        // Como buildCarrierRecommendations en modo rfx_carrier_fit: vendors de
        // la organización ordenados por fit_score, con evidencia y huecos.
        const config: Fila = body.config && typeof body.config === "object" ? body.config : {};
        if (config.rfx_event_id) this.evento(u, config.rfx_event_id);
        const limit = Math.min(Math.max(Number(config.limit) || 30, 1), 100);
        const recommendations = this.vendors
          .filter((v) => v.owner_email === u.ownerEmail)
          .map((v) => {
            const f = this.fitCarrier.get(v.id) || { score: 10, evidence: [], gaps: ["Sin cotizaciones en rutas parecidas"], linked_rates: 0 };
            return {
              vendor_id: v.id,
              vendor_name: v.vendor_name,
              primary_email: v.primary_email,
              base_stage: v.base_stage || "procurement",
              status: v.status,
              duplicate_vendor_ids: [],
              fit_score: f.score,
              why: f.evidence.slice(0, 3).join("; "),
              evidence: f.evidence,
              gaps: f.gaps || [],
              metrics: { linked_rates: f.linked_rates || 0 }
            };
          })
          .sort((a, b) => b.fit_score - a.fit_score)
          .slice(0, limit)
          .map((r, i) => ({ ...r, rank: i + 1 }));
        return ok({ recommendations, warnings: [], evidence_mode: config.rfx_carrier_fit ? "bounded_rfx_fit" : "full_recommendation", model_status: "deterministic" });
      }
      case "get_outreach_message": {
        const event = this.evento(u, body.rfx_event_id);
        const row = this.mensajes.find(m => m.rfx_event_id === event.id && m.id === body.id);
        return ok({ row: row ? structuredClone(row) : null });
      }
      case "list_outreach_messages": {
        const event = this.evento(u, body.rfx_event_id || body.event_id);
        // Como OUTREACH_MESSAGE_SELECT de rateware-api: cada mensaje con vendors(...).
        const rows = this.mensajes
            .filter((m) => m.rfx_event_id === event.id && (!body.channel || (m.channel ?? "email") === body.channel))
            .map((m) => {
              const v = this.vendors.find((x) => x.id === m.vendor_id);
              return { ...structuredClone(m), vendors: v ? { vendor_name: v.vendor_name, domain: v.domain || null, primary_email: v.primary_email, whatsapp_phone: v.whatsapp_phone ?? null, whatsapp_do_not_contact: v.whatsapp_do_not_contact === true } : null };
            });
        return ok({ rows, total: rows.length, has_more: false });
      }
      case "create_rfx_event": {
        const datos: Fila = body.event && typeof body.event === "object" ? body.event : body;
        const e = {
          id: nuevoId("evt"),
          owner_email: u.ownerEmail,
          rfx_id: datos.rfx_id || `RFX-${String(this.events.length + 1).padStart(4, "0")}-PRBA`,
          name: datos.name,
          customer: datos.customer,
          due_date: datos.due_date || null,
          status: "draft",
          created_at: this.ahora()
        } as Fila;
        // rateware #229: el evento nace con los modelos comerciales que acepta.
        if (datos.accepted_commercial_models !== undefined) {
          const aceptados = parseAcceptedCommercialModels(datos.accepted_commercial_models);
          if ("code" in aceptados) throw new Falla(400, aceptados.error, aceptados.code);
          if (aceptados.models) e.rfx_master_package = withAcceptedCommercialModels({}, aceptados.models);
        }
        this.events.push(e);
        this.bitacorar(u.email, "rfx.event.create", "rfx_events", e.id, null, "draft");
        return ok({ row: { ...e } });
      }
      case "import_rfx_lanes": {
        const event = this.evento(u, body.event_id);
        if (["closed", "awarded", "archived"].includes(event.status)) throw new Falla(409, "This bid event is closed. New lanes cannot be added.", "RFX_CLOSED");
        const creadas = (body.rows || []).map((l: Fila, i: number) => {
          const lane = {
            id: nuevoId("lan"),
            rfx_event_id: event.id,
            lane_number: this.lanes.filter((x) => x.rfx_event_id === event.id).length + i + 1,
            currency: "USD",
            no_award_reason: null,
            ...l,
            updated_at: this.marca()
          };
          return lane;
        });
        this.lanes.push(...creadas);
        for (const l of creadas) this.bitacorar(u.email, "rfx.lane.import", "rfx_lanes", l.id, null, "open");
        return ok({ inserted: creadas.length, rows: creadas.map((l: Fila) => ({ ...l })) });
      }
      case "shortlist_rfx_lane_vendors": {
        const lane = this.lanes.find((l) => l.id === body.lane_id);
        if (!lane) throw new Falla(404, "Lane not found", "NOT_FOUND");
        this.evento(u, lane.rfx_event_id);
        // Como el upsert de rateware-api (ignoreDuplicates por ruta y carrier).
        const nuevos = [...new Set<string>((body.vendor_ids || []).map(String))].filter(
          (vid) => this.vendors.some((v) => v.id === vid && v.owner_email === u.ownerEmail) && !this.laneVendors.some((lv) => lv.rfx_lane_id === lane.id && lv.vendor_id === vid)
        );
        const filas = nuevos.map((vid: string) => {
          const lv = {
            id: nuevoId("rlv"),
            rfx_event_id: lane.rfx_event_id,
            rfx_lane_id: lane.id,
            vendor_id: vid,
            invitation_status: "drafted",
            invitation_token: `tok_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`,
            award_role: null,
            award_reason: null,
            awarded_by: null,
            awarded_at: null,
            bid_rate: null,
            currency: "USD",
            bid_currency: null,
            weekly_capacity: null,
            transit_days: null,
            valid_through: null,
            commercial_model: null,
            marksman_margin_pct: null,
            carrier_share_pct: null,
            best_final: false,
            responded_at: null,
            viewed_at: null,
            response_source: null,
            notes: null,
            rateware_closeout_at: null
          };
          this.revisiones.set(lv.id, []);
          this.bitacorar(u.email, "rfx.vendor.shortlist", "rfx_lane_vendors", lv.id, null, "drafted");
          return lv;
        });
        this.laneVendors.push(...filas);
        return ok({ rows: filas.map((f: Fila) => this.invitacionCruda(f)) });
      }
      case "generate_outreach_drafts": {
        // Con reviewed_vendor_ids (Bidware) solo se preparan esos carriers; el
        // resto se reporta en skipped_rows con su motivo.
        // rateware-api toma el evento de la campaña (campaign_id); el simulado
        // también acepta event_id para la vista local.
        const campana = body.campaign_id ? this.campanas.find((c) => c.id === body.campaign_id && c.owner_email === u.ownerEmail) : null;
        if (body.campaign_id && !campana) throw new Falla(404, "Outreach campaign not found.", "NOT_FOUND");
        const event = this.evento(u, campana ? campana.rfx_event_id : body.event_id || body.rfx_event_id);
        const revisados = Array.isArray(body.reviewed_vendor_ids) ? new Set(body.reviewed_vendor_ids.map(String)) : null;
        if (revisados && !revisados.size) throw new Falla(409, "Reviewed audience required", "reviewed_audience_required");
        const pendientes = this.laneVendors
          .filter((lv) => lv.rfx_event_id === event.id && lv.invitation_status === "drafted")
          .filter((lv) => !this.mensajes.some((m) => m.rfx_lane_vendor_id === lv.id && m.metadata.notice_type === "rfx_invitation"));
        const omitidos = pendientes.filter((lv) => revisados && !revisados.has(lv.vendor_id));
        // Como rateware-api con O-I: una invitación por carrier, con todas sus
        // rutas del evento (rfx_lane_vendor_ids), no una por ruta.
        const porVendor = new Map<string, Fila[]>();
        for (const lv of pendientes.filter((lv) => !omitidos.includes(lv))) porVendor.set(lv.vendor_id, [...(porVendor.get(lv.vendor_id) || []), lv]);
        const nuevos = [...porVendor.values()].map((grupo) => this.invitacionMensaje(event, grupo));
        return ok({
          generated: nuevos.length,
          skipped: omitidos.length,
          skipped_rows: omitidos.map((lv) => ({ rfx_lane_vendor_id: lv.id, vendor_id: lv.vendor_id, reason: "not_reviewed" })),
          rows: nuevos.map((m) => structuredClone(m))
        });
      }
      case "draft_bid_room_carrier_message": {
        // Como rateware-api: un borrador por clave (la misma clave devuelve el
        // existente), respuesta en el hilo de la invitación; nunca envía.
        if (body.confirmed !== true || body.confirmation_action !== "draft_bid_room_carrier_message") throw new Falla(400, "Confirmation required", "CONFIRMATION_REQUIRED");
        const texto = String(body.body || "").trim();
        if (!texto) throw new Falla(400, "Message body is required.", "BODY_REQUIRED");
        if (texto.length > 600) throw new Falla(400, "Keep a direct carrier question under 600 characters.", "BODY_TOO_LONG");
        const clave = String(body.idempotency_key || "");
        if (!clave) throw new Falla(400, "A message request key is required to prevent duplicate sends.", "KEY_REQUIRED");
        const event = this.evento(u, body.rfx_event_id || body.event_id);
        const previo = this.mensajes.find((m) => m.metadata.bid_room_request_key === clave);
        if (previo) return ok({ reused: true, draft_only: true, outreach_message: structuredClone(previo) });
        const lv = this.laneVendors.find((x) => x.id === body.rfx_lane_vendor_id && x.rfx_event_id === event.id);
        if (!lv) throw new Falla(404, "That carrier invitation does not belong to the selected RFx.", "NOT_FOUND");
        const vendor = this.vendors.find((v) => v.id === lv.vendor_id)!;
        // Como rateware-api: responde en el hilo solo si encuentra un correo
        // del carrier; si no (el caso de quien no ha respondido), sale como
        // correo nuevo. Asunto «Seguimiento <folio> · <origen> → <destino>»
        // (decisión de Jose, 6-nov; el asunto va en español aunque el mensaje vaya en inglés).
        const lane = this.lanes.find((l) => l.id === lv.rfx_lane_id);
        const ruta = [lane?.origin_city, lane?.destination_city].filter(Boolean).join(" → ");
        const m = this.filaMensaje(event, lv, vendor, `Seguimiento ${event.rfx_id}${ruta ? ` · ${ruta}` : ""}`, texto, {
          source: "bid_room_carrier_ask",
          bid_room_request_key: clave,
          rfx_lane_vendor_ids: [lv.id],
          gmail_reply_mode: "new_email"
        });
        this.mensajes.push(m);
        this.bitacorar(u.email, "bid_room.carrier_question.draft", "outreach_messages", m.id, null, "drafted", { request_key: clave });
        return ok({ reused: false, draft_only: true, outreach_message: structuredClone(m) });
      }
      case "generate_rfx_award_notices": {
        // Como rateware-api: no exige el evento «awarded» (eso lo pone el
        // proxy de Fr8Bid), un mensaje por carrier con decisión o
        // participación, y nunca reinicia uno que ya no está en «drafted».
        const event = this.evento(u, body.event_id || body.rfx_event_id);
        const porVendor = new Map<string, Fila[]>();
        for (const lv of this.laneVendors.filter((x) => x.rfx_event_id === event.id)) {
          const participo = lv.bid_rate !== null && lv.bid_rate !== undefined;
          if (!lv.award_role && !participo && !["invited", "viewed", "responded", "quoted"].includes(lv.invitation_status)) continue;
          porVendor.set(lv.vendor_id, [...(porVendor.get(lv.vendor_id) || []), lv]);
        }
        const rows: Fila[] = [];
        for (const grupo of porVendor.values()) rows.push(this.avisoAdjudicacion(event, grupo));
        return ok({ generated: rows.length, rows: rows.map((m) => structuredClone(m)) });
      }
      case "send_outreach_messages": {
        // outreach-version-v1: cada id con su updated_at; solo drafted, queued
        // o failed; con confirmación explícita.
        if (body.confirmed !== true || body.confirmation_action !== "send_outreach_messages") throw new Falla(400, "Confirmation required", "CONFIRMATION_REQUIRED");
        const ids: string[] = Array.isArray(body.ids) ? body.ids : [];
        if (ids.length > 100) throw new Falla(400, "At most 100 messages per call.", "TOO_MANY_MESSAGES");
        const versiones = new Map<string, string>((body.expected_versions || []).map((v: Fila) => [v.id, v.updated_at]));
        const mensajes = ids.map((id) => this.mensaje(u, id));
        const operacion = body.operation_id ? String(body.operation_id).toLowerCase() : null;
        const provider = body.provider === "resend" ? "resend" : "gmail";
        // Tras una aceptación parcial el proxy reenvía solo los ids pendientes con la misma operación.
        const clave = JSON.stringify([u.ownerEmail, operacion, body.rfx_event_id, body.channel, body.provider,
          [...ids].sort().map(id => [id, versiones.get(id)])]);
        const previa = operacion && this.operacionesEnvio.get(clave);
        if (previa) return ok(structuredClone(previa));
        for (const m of mensajes) {
          if (versiones.get(m.id) !== m.updated_at) throw new Falla(409, "The message changed since it was reviewed.", "OUTREACH_VERSION_CONFLICT");
          if (!["drafted", "queued", "failed"].includes(m.status)) throw new Falla(409, "The message is not sendable.", "OUTREACH_NOT_SENDABLE");
        }
        const enviados: Fila[] = [];
        const enCola: Fila[] = [];
        for (const m of mensajes) {
          const antes = m.status;
          if (this.fallas.cuotaGmail !== null && this.fallas.cuotaGmail <= 0) {
            // Gmail respondió dailyLimitExceeded: Rateware pausa y lo deja en cola.
            m.status = "queued";
            m.delivery_error = "dailyLimitExceeded";
            m.updated_at = this.marca();
            this.bitacorar(u.email, "outreach.queue", "outreach_messages", m.id, antes, "queued", { reason: "daily_cap" });
            enCola.push(m);
            continue;
          }
          if (this.fallas.cuotaGmail !== null) this.fallas.cuotaGmail -= 1;
          enviados.push(m);
          m.status = "sent";
          m.delivery_error = null;
          m.provider = provider;
          m.provider_message_id = `${provider === "resend" ? "re" : "gm"}_${m.id.slice(-6)}`;
          if (m.channel === "email" && operacion && UUID_RATEWARE.test(operacion)) {
            m.send_attempt_id = nuevoId("acce");
            m.send_result = {
              approval_contract: "outreach-version-v1", approved_updated_at: versiones.get(m.id),
              operation_id: operacion, attempt_id: m.send_attempt_id, stage: "completed",
              channel: "email", provider, outcome: "accepted", provider_message_id: m.provider_message_id
            };
          }
          m.sent_at = this.ahora();
          m.updated_at = this.marca();
          this.bitacorar(u.email, "outreach.send", "outreach_messages", m.id, antes, "sent", { provider_message_id: m.provider_message_id, version: versiones.get(m.id) });
          if (m.metadata.notice_type === "rfx_invitation") {
            const lv = this.laneVendors.find((x) => x.id === m.rfx_lane_vendor_id)!;
            lv.invitation_status = "invited";
            this.bitacorar(u.email, "rfx.vendor.invite", "rfx_lane_vendors", lv.id, "drafted", "invited");
          }
        }
        const resultado = {
          sent: enviados.length,
          failed: 0,
          skipped: enCola.length,
          delivery_unknown: 0,
          failures: [],
          skipped_rows: enCola.map((m) => ({ id: m.id, reason: "daily_cap" })),
          operation_id: body.operation_id ?? null,
          rows: mensajes.map((m) => structuredClone(m))
        };
        if (operacion) this.operacionesEnvio.set(clave, structuredClone(resultado));
        return ok(resultado);
      }
      case "prepare_whatsapp_rfx_reminder": {
        // rateware PR #215: borrador + aprobación de 15 min; mismos bloqueos y llave por participación + ventana.
        if (body.purpose !== "rfx_reminder") throw new Falla(400, "Only purpose rfx_reminder is supported here.", "PROPOSITO_NO_SOPORTADO");
        const event = this.evento(u, body.rfx_event_id);
        if (["awarded", "archived", "closed"].includes(event.status)) throw new Falla(409, "The event is closed.", "CONDICION_NO_CUMPLIDA");
        const window = String(body.reminder_window || "");
        if (!["attempt_4", "48h", "24h"].includes(window)) throw new Falla(400, "reminder_window is invalid.", "DATOS_INVALIDOS");
        const parts = this.laneVendors.filter((lv) => lv.rfx_event_id === event.id && lv.vendor_id === body.vendor_id);
        const v = this.vendors.find((x) => x.id === body.vendor_id && x.owner_email === u.ownerEmail);
        if (!parts.length || !v) throw new Falla(404, "The carrier is not participating in this RFx.", "NO_ENCONTRADO");
        if (v.whatsapp_do_not_contact) throw new Falla(409, "The carrier is marked do-not-contact for WhatsApp.", "WHATSAPP_NO_CONTACTAR");
        if (!["consent", "contractual", "manual"].includes(String(v.whatsapp_permission_basis ?? ""))) throw new Falla(409, "No WhatsApp permission basis.", "WHATSAPP_SIN_PERMISO");
        if (!/^\+[1-9]\d{7,14}$/.test(String(v.whatsapp_phone ?? ""))) throw new Falla(409, "The WhatsApp number needs an explicit E.164 country code.", "NUMERO_DUDOSO");
        if (this.plantillaRecordatorio !== "APPROVED") throw new Falla(409, "Plantilla de recordatorio pendiente de aprobación en Meta (rateware_rfx_reminder_es).", "PLANTILLA_RECORDATORIO_PENDIENTE");
        const key = `rfx_reminder:${event.id}:${v.id}:${window}`;
        const previo = this.mensajes.find((m) => m.channel === "whatsapp" && m.status !== "archived" && m.metadata?.whatsapp_reminder_key === key);
        if (previo && previo.status !== "drafted") throw new Falla(409, "This reminder was already sent for this carrier and window.", "RECORDATORIO_DUPLICADO");
        const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(event.due_date ?? ""));
        const parametros = [
          { key: "vendor_name", value: String(v.vendor_name) },
          { key: "event_name", value: `${event.name} (${event.rfx_id})` },
          { key: "due_date", value: d ? `${d[3]}/${d[2]}/${d[1]} a las 23:59 (hora CDMX)` : "" },
          { key: "bid_link", value: `https://rateware.example/rfx-bid.html?token=${parts[0].invitation_token}` }
        ];
        const texto = `Hola ${parametros[0].value}, te recordamos que la solicitud de cotización ${parametros[1].value} cierra el ${parametros[2].value}. Si aún no has enviado tu tarifa, puedes hacerlo aquí: ${parametros[3].value}\nGracias, MARKSMAN.`;
        const m: Fila = previo ?? { id: nuevoId("wam"), owner_email: u.ownerEmail, rfx_event_id: event.id, rfx_lane_vendor_id: parts[0].id, vendor_id: v.id, channel: "whatsapp", status: "drafted",
          recipient_phone: v.whatsapp_phone, whatsapp_template_name: "rateware_rfx_reminder_es", metadata: { whatsapp_purpose: "rfx_reminder", whatsapp_reminder_window: window, whatsapp_reminder_key: key } };
        Object.assign(m, { whatsapp_text: texto, updated_at: this.marca() });
        if (!previo) this.mensajes.push(m);
        this.bitacorar(u.email, "outreach.whatsapp.reminder_prepared", "outreach_messages", m.id, null, "drafted", { reminder_key: key });
        const preview = { template_name: "rateware_rfx_reminder_es", language: "es_MX", category: "UTILITY", to: v.whatsapp_phone, text: texto, parameters: parametros, reminder_window: window, reminder_key: key };
        return ok({ listo_para_meta: true, reused: Boolean(previo), preview, row: { id: m.id, updated_at: m.updated_at, status: m.status, rfx_event_id: event.id, vendor_id: v.id },
          whatsapp_approval: { contract: "bidware.whatsapp-approval.v1", fingerprint: `sim-${m.id}-${m.updated_at}`, issued_at: this.ahora(), expires_at: this.ahora(), signature: "sim" }, whatsapp_preview: { kind: "pending", text: texto } });
      }
      case "send_whatsapp_outreach_messages": {
        // Envío por Meta (simulado): versión exacta + aprobación del borrador; nunca reenvía.
        if (body.confirmed !== true || body.confirmation_action !== "send_whatsapp_outreach_messages") throw new Falla(400, "WhatsApp bulk send requires confirmed=true.", "CONFIRMATION_REQUIRED");
        const ids: string[] = Array.isArray(body.ids) ? body.ids : [];
        const versiones = new Map((body.expected_versions || []).map((x: Fila) => [x.id, x]));
        const enviados: Fila[] = [];
        for (const id of ids) {
          const m = this.mensajes.find((x) => x.id === id && x.owner_email === u.ownerEmail && x.channel === "whatsapp");
          if (!m) throw new Falla(404, "Message not found.", "404");
          const esperado = versiones.get(id) as Fila | undefined;
          if (!esperado || esperado.updated_at !== m.updated_at || esperado.whatsapp_approval?.fingerprint !== `sim-${m.id}-${m.updated_at}`) throw new Falla(409, "OUTREACH_APPROVAL_REQUIRED: approve the current version.", "OUTREACH_APPROVAL_REQUIRED");
          if (m.status !== "drafted") throw new Falla(409, "OUTREACH_VERSION_CONFLICT: review the current message again.", "OUTREACH_VERSION_CONFLICT");
          const v = this.vendors.find((x) => x.id === m.vendor_id);
          if (v?.whatsapp_do_not_contact || this.plantillaRecordatorio !== "APPROVED") throw new Falla(409, "OUTREACH_APPROVAL_REQUIRED: Contact permission is missing or excluded.", "OUTREACH_APPROVAL_REQUIRED");
          Object.assign(m, { status: "sent", sent_at: this.ahora(), provider_message_id: `wamid.${m.id.slice(-6)}`, updated_at: this.marca() });
          this.bitacorar(u.email, "outreach.whatsapp.send", "outreach_messages", m.id, "drafted", "sent", { provider_message_id: m.provider_message_id });
          enviados.push(m);
        }
        return ok({ sent: enviados.length, failed: 0, skipped: 0, delivery_unknown: 0, rows: enviados.map((m) => structuredClone(m)), failures: [], skipped_rows: [] });
      }
      case "update_rfx_event": {
        // rateware-api: el cambio llega en body.patch. status «closed» NO es el
        // cierre a ofertas: exige todas las rutas decididas y ejecuta la entrega
        // a Rateware sin operation_id del cliente (y genera avisos). Fr8Bid no
        // lo usa nunca; el proxy lo bloquea. El cierre a ofertas es due_date.
        const event = this.evento(u, body.event_id || body.id);
        const patch: Fila = body.patch && typeof body.patch === "object" ? body.patch : {};
        // Como rateware-api: expected_status se comprueba en la misma escritura.
        if (body.expected_status != null && String(body.expected_status) !== String(event.status))
          throw new Falla(409, `El evento está ${event.status}, no ${body.expected_status}.`, "RFX_STATUS_CHANGED");
        if (patch.status !== undefined) {
          const destino = String(patch.status);
          if (destino === "closed") {
            if (!roles.includes("admin")) throw new Falla(403, "Cerrar es del Administrador.", "TEAM_ROLE_REQUIRED");
            return this.closeout(u, { event_id: event.id });
          }
          const permitidos: Record<string, string[]> = { draft: ["open"], open: ["draft"], archived: ["draft"] };
          if (!(permitidos[event.status] || []).includes(destino)) throw new Falla(409, `Transición no permitida: ${event.status} → ${destino}`, "INVALID_TRANSITION");
          const antes = event.status;
          event.status = destino;
          this.bitacorar(u.email, "rfx.event.status", "rfx_events", event.id, antes, destino);
        }
        if (patch.due_date !== undefined) {
          const antes = event.due_date;
          event.due_date = patch.due_date || null;
          this.bitacorar(u.email, "rfx.event.due_date", "rfx_events", event.id, antes, event.due_date);
        }
        if (patch.notes !== undefined) event.notes = String(patch.notes ?? "").trim() || null;
        // rateware #229: los modelos aceptados viven en el paquete maestro y solo
        // cambian en borrador o abierto, sin adjudicaciones y sin política bloqueada.
        if (patch.accepted_commercial_models !== undefined) {
          const aceptados = parseAcceptedCommercialModels(patch.accepted_commercial_models);
          if ("code" in aceptados) throw new Falla(400, aceptados.error, aceptados.code);
          const antes = acceptedCommercialModels(event);
          if (JSON.stringify(antes) !== JSON.stringify(aceptados.models)) {
            const adjudicado = this.laneVendors.some((lv) => lv.rfx_event_id === event.id && lv.award_role);
            const negativa = acceptedCommercialModelsChangeDenial(event, adjudicado);
            if (negativa) throw new Falla(409, negativa.error, negativa.code);
            event.rfx_master_package = withAcceptedCommercialModels(event.rfx_master_package, aceptados.models);
            this.bitacorar(u.email, "rfx.event.accepted_commercial_models", "rfx_events", event.id, antes, aceptados.models);
          }
        }
        return ok({ row: { ...event } });
      }
      case "update_rfx_bid": {
        // Captura del equipo cuando la oferta llega por otro canal. rateware-api
        // pide `{ id, patch }` (id de rfx_lane_vendors); sin `patch` responde 200
        // y no guarda la tarifa (visto el 22/oct).
        if (!body.id) throw new Falla(400, "RFx invitation id is required.", "BAD_REQUEST");
        const lv = this.laneVendor(u, body.id);
        const e = this.events.find((x) => x.id === lv.rfx_event_id)!;
        // Como la Mesa: nada se captura en un evento entregado o archivado.
        if (e.status === "awarded" || e.status === "archived") throw new Falla(409, "El evento ya se entregó o se archivó.", "RFX_CLOSED");
        if (!body.patch) return ok({ row: this.invitacionCruda(lv) });
        if (body.patch.bid_rate === null || body.patch.bid_rate === undefined) {
          // Igual que rateware-api: sin tarifa queda el estado que se mande.
          const antes = lv.invitation_status;
          Object.assign(lv, { bid_rate: null, bid_currency: null, invitation_status: body.patch.invitation_status || "drafted", notes: body.patch.notes ?? null, responded_at: null });
          this.bitacorar(u.email, "rfx.vendor.status", "rfx_lane_vendors", lv.id, antes, lv.invitation_status);
          return ok({ row: this.invitacionCruda(lv) });
        }
        this.registrarOferta(lv, body.patch, "team_capture", u.email);
        return ok({ row: this.invitacionCruda(lv) });
      }
      // Escrituras condicionales atómicas de rateware-api (PR #213): la condición se evalúa
      // en el mismo paso que la escritura; si no se cumple, 409 y nada cambia.
      case "capture_rfx_bid_if_empty":
      case "mark_rfx_replied_if_empty": {
        if (!body.id) throw new Falla(400, "RFx invitation id is required.", "BAD_REQUEST");
        const lv = this.laneVendor(u, body.id);
        const e = this.events.find((x) => x.id === lv.rfx_event_id)!;
        const patch: Fila = body.patch && typeof body.patch === "object" ? body.patch : {};
        if (action === "capture_rfx_bid_if_empty" && !(Number(patch.bid_rate) > 0)) throw new Falla(400, "Bid rate is required.", "OFERTA_INVALIDA");
        if (action === "mark_rfx_replied_if_empty" && !["responded", "declined"].includes(String(patch.invitation_status))) throw new Falla(400, "invitation_status must be responded or declined.", "ESTADO_INVALIDO");
        if (["awarded", "archived", "closed"].includes(e.status)) throw new Falla(409, `The event is ${e.status}; nothing was written.`, "CONDICION_NO_CUMPLIDA");
        if (lv.bid_rate !== null && lv.bid_rate !== undefined) throw new Falla(409, "This participation already has a bid; nothing was written.", "YA_HAY_OFERTA");
        if (lv.award_role || ["archived", "awarded"].includes(lv.invitation_status)) throw new Falla(409, "The participation is awarded or archived; nothing was written.", "CONDICION_NO_CUMPLIDA");
        if (action === "capture_rfx_bid_if_empty") {
          this.registrarOferta(lv, patch, "team_capture", u.email);
          return ok({ row: this.invitacionCruda(lv) });
        }
        // Nunca escribe bid_rate (tampoco a null).
        const antes = lv.invitation_status;
        Object.assign(lv, { invitation_status: patch.invitation_status, notes: patch.notes ?? lv.notes ?? null, responded_at: this.ahora(), response_source: "manual_operator" });
        this.bitacorar(u.email, "rfx.vendor.status", "rfx_lane_vendors", lv.id, antes, lv.invitation_status, { canal: patch.channel ?? null, condicional: true });
        return ok({ row: this.invitacionCruda(lv) });
      }
      // rateware #229: el equipo define el modelo de una oferta sin reescribirla,
      // solo sobre la versión que se mostró.
      case "set_rfx_bid_commercial_model": {
        if (!body.id) throw new Falla(400, "RFx invitation id is required.", "BAD_REQUEST");
        if (!Number.isFinite(Date.parse(String(body.expected_updated_at || "")))) throw new Falla(400, "expected_updated_at es obligatorio: la versión de la oferta que se mostró.", "VERSION_REQUERIDA");
        const lv = this.laneVendor(u, body.id);
        const e = this.events.find((x) => x.id === lv.rfx_event_id)!;
        if (["awarded", "archived", "closed"].includes(e.status)) throw new Falla(409, `The event is ${e.status}; nothing was written.`, "CONDICION_NO_CUMPLIDA");
        const definido = teamDefinedCommercialModel(body.commercial_model, { ...lv, rfx_events: e });
        if ("code" in definido) throw new Falla(definido.status, definido.error, definido.code);
        if (lv.bid_rate === null || lv.bid_rate === undefined) throw new Falla(409, "La participación no tiene oferta: no hay modelo comercial que definir.", "RFX_BID_REQUIRED");
        if (lv.award_role) throw new Falla(409, "La oferta ya está adjudicada: anula la adjudicación antes de cambiar su modelo comercial.", "RFX_BID_AWARDED");
        if (Date.parse(String(body.expected_updated_at)) !== Date.parse(this.versionLaneVendor(lv)))
          throw new Falla(409, "La oferta cambió desde que se mostró; no se escribió nada. Vuelve a cargar el evento.", "RFX_BID_VERSION_CONFLICT");
        const antes = lv.commercial_model ?? null;
        const pct = (x: unknown) => (x === null || x === undefined || x === "" ? null : Number(x));
        Object.assign(lv, commercialTermsPatch(definido.model, pct(body.marksman_margin_pct), pct(body.carrier_share_pct)), { updated_at: this.marca() });
        // Solo simulado: el historial refleja el modelo en la versión vigente (Rateware real solo tiene la fila).
        const historial = this.revisiones.get(lv.id) || [];
        const ultima = historial.at(-1);
        if (ultima) this.revisiones.set(lv.id, Object.freeze([...historial.slice(0, -1), Object.freeze({ ...ultima, commercial_model: lv.commercial_model, marksman_margin_pct: lv.marksman_margin_pct, carrier_share_pct: lv.carrier_share_pct })]) as Readonly<Fila>[]);
        this.bitacorar(u.email, "rfx.bid.commercial_model", "rfx_lane_vendors", lv.id, antes, lv.commercial_model);
        return ok({ row: this.invitacionCruda(lv) });
      }
      case "extend_rfx_due_date_if_unchanged": {
        const event = this.evento(u, body.event_id || body.id);
        const patch: Fila = body.patch && typeof body.patch === "object" ? body.patch : {};
        const nueva = String(patch.due_date ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(nueva)) throw new Falla(400, "due_date (YYYY-MM-DD) is required.", "PLAZO_INVALIDO");
        if (!("expected_due_date" in body)) throw new Falla(400, "expected_due_date is required.", "PLAZO_INVALIDO");
        const esperado = body.expected_due_date === null ? null : String(body.expected_due_date).slice(0, 10);
        if (nueva <= this.hoy() || (esperado && nueva <= esperado)) throw new Falla(400, "The new deadline must be after today and after the current one.", "PLAZO_INVALIDO");
        if (event.status !== "open" && event.status !== "draft") throw new Falla(409, `The event is ${event.status}.`, "CONDICION_NO_CUMPLIDA");
        const actual = event.due_date ? String(event.due_date).slice(0, 10) : null;
        if (actual !== esperado) return { status: 409, body: { error: "The deadline changed since it was read; nothing was written.", code: "PLAZO_CAMBIO", current_due_date: actual }, headers: {} };
        event.due_date = nueva;
        this.bitacorar(u.email, "rfx.event.due_date", "rfx_events", event.id, actual, nueva, { condicional: true });
        return ok({ row: { ...event } });
      }
      case "invite_rfx_lane_vendors": {
        // «Mark as invited» del Bid Room: solo cambia el estado, no envía nada.
        // rateware-api pide `ids` y la confirmación explícita.
        if (body.confirmed !== true || body.confirmation_action !== "invite_rfx_lane_vendors")
          throw new Falla(400, "Confirmation is required.", "CONFIRMATION_REQUIRED");
        const filas = (Array.isArray(body.ids) ? body.ids : []).map((id: unknown) => this.laneVendor(u, id));
        let updated = 0;
        for (const lv of filas) {
          if (lv.invitation_status !== "drafted") continue;
          lv.invitation_status = "invited";
          updated += 1;
          this.bitacorar(u.email, "rfx.vendor.invite", "rfx_lane_vendors", lv.id, "drafted", "invited", { canal: "fuera_de_fr8bid" });
        }
        return ok({ updated, rows: filas.map((lv: Fila) => this.invitacionCruda(lv)) });
      }
      case "lookup_rfx_award_receipt": {
        const versionada = body.expected_updated_at != null;
        if (versionada !== (body.confirma_sin_vigencia != null) || (versionada && typeof body.confirma_sin_vigencia !== "boolean"))
          throw new Falla(400, "Indica la versión y la confirmación de vigencia originales.", "INVALID_INPUT");
        const evento = this.evento(u, body.event_id);
        const lv = this.laneVendor(u, body.rfx_lane_vendor_id);
        const recibo = this.recibosAdjudicacion.get(JSON.stringify([u.ownerEmail.toLowerCase(), body.operation_id]));
        if (lv.rfx_event_id !== evento.id || (recibo && (recibo.evento !== evento.id || recibo.participacion !== lv.id)))
          throw new Falla(404, "No encontrado.", "NOT_FOUND");
        if (!recibo) return ok({ found: false });
        const motivo = String(body.award_reason || "").trim();
        const notas = String(body.award_notes || "").trim();
        if (JSON.parse(recibo.payload).join("|") !== [lv.id, body.award_role, motivo, notas].join("|"))
          throw new Falla(409, "El recibo corresponde a otra decisión.", "AWARD_RECEIPT_PAYLOAD_MISMATCH");
        if (motivo.includes("|") || notas.includes("|")) throw new Falla(409, "El recibo histórico es ambiguo.", "AWARD_RECEIPT_PAYLOAD_AMBIGUOUS");
        if (recibo.confirmaSinVigencia !== (body.confirma_sin_vigencia ?? null) || (versionada && recibo.version !== body.expected_updated_at))
          throw new Falla(409, "El recibo no acredita esta versión y su vigencia.", "AWARD_RECEIPT_PAYLOAD_MISMATCH");
        return ok({ ...(versionada ? { expected_updated_at: recibo.version, confirma_sin_vigencia: recibo.confirmaSinVigencia } : {}), found: true, event_id: evento.id, rfx_lane_vendor_id: lv.id, operation_id: body.operation_id, award_role: body.award_role });
      }
      case "award_rfx_lane_vendor": {
        const lv = this.laneVendor(u, body.rfx_lane_vendor_id || body.id);
        const lane = this.lanes.find((l) => l.id === lv.rfx_lane_id)!;
        const op = String(body.operation_id || "");
        const clave = JSON.stringify([u.ownerEmail.toLowerCase(), op]);
        const role = body.award_role === "backup" ? "backup" : "primary";
        const motivo = String(body.award_reason || "").trim() || (role === "primary" ? "Primary procurement award" : "Backup carrier");
        const notas = String(body.award_notes || "").trim();
        const payload = JSON.stringify([lv.id, role, motivo, notas]);
        const version = body.expected_updated_at ?? null;
        const confirmaSinVigencia = body.confirma_sin_vigencia ?? null;
        if (confirmaSinVigencia !== null && (typeof confirmaSinVigencia !== "boolean" || version === null))
          throw new Falla(409, "Falta la versión de la oferta o la confirmación de vigencia es inválida.", "409");
        const previo = this.recibosAdjudicacion.get(clave);
        if (previo !== undefined) {
          if (previo.payload !== payload || previo.confirmaSinVigencia !== confirmaSinVigencia || (version !== null && previo.version !== version))
            throw new Falla(409, "La operación ya se usó para otra decisión.", "409");
          return ok({ row: this.invitacionCruda(lv), operation_id: op, award_role: role, idempotent: true });
        }
        if (body.expected_updated_at === undefined && lv.award_role && this.rolesRevalidados.get(lv.id) !== lv.award_role)
          throw new Falla(409, "Recarga el evento y revisa la oferta antes de confirmar.", "409");
        if (body.expected_updated_at !== undefined && body.expected_updated_at !== this.versionLaneVendor(lv))
          throw new Falla(409, "La oferta cambió. Recarga el evento para revisar la versión vigente.", "409");
        if (lv.bid_rate === null) throw new Falla(422, "La participación no tiene oferta.", "RFX_AWARD_REQUIRES_BID");
        // rateware #229 (RFX_COMMERCIAL_MODEL_MISSING): sin modelo propio ni modelo único del evento no se adjudica.
        if (!effectiveCommercialModel(lv.commercial_model, acceptedCommercialModels(this.events.find((x) => x.id === lv.rfx_event_id))))
          throw new Falla(409, "La oferta no tiene modelo comercial: defínelo antes de adjudicar.", "RFX_AWARD_LOCKED");
        if (lane.no_award_reason) throw new Falla(409, "La ruta está desierta.", "RFX_LANE_NO_AWARD");
        if (lv.invitation_status === "archived") throw new Falla(409, "La participación está archivada.", "409");
        const otros = this.laneVendors.filter((x) => x.rfx_lane_id === lane.id && x.id !== lv.id && x.invitation_status !== "archived");
        if (role === "primary" && otros.some((x) => x.award_role === "primary")) throw new Falla(409, "La ruta ya tiene primario.", "RFX_AWARD_CONFLICT");
        if (role === "backup" && !otros.some((x) => x.award_role === "primary")) throw new Falla(409, "El respaldo requiere primario.", "RFX_AWARD_CONFLICT");
        const antes = lv.award_role;
        this.recibosAdjudicacion.set(clave, {
          evento: lv.rfx_event_id, participacion: lv.id, payload, version, confirmaSinVigencia
        });
        if (this.rolesRevalidados.get(lv.id) === role && antes === role && lv.award_reason === motivo && (lv.award_notes || "") === notas)
          return ok({ row: this.invitacionCruda(lv), award_role: role, operation_id: op, idempotent: true });
        lv.award_role = role;
        lv.award_reason = motivo;
        lv.award_notes = notas || null;
        lv.awarded_by = u.email;
        lv.awarded_at = this.marca();
        lv.updated_at = lv.awarded_at;
        lv.award_evidence_operation_id = op || null;
        this.rolesRevalidados.set(lv.id, role);
        this.bitacorar(u.email, "rfx.award", "rfx_lane_vendors", lv.id, antes, role, { operation_id: op || null, bid_rate: lv.bid_rate });
        return ok({ row: this.invitacionCruda(lv), award_role: role, operation_id: op, idempotent: false });
      }
      case "clear_rfx_award": {
        const lv = this.laneVendor(u, body.rfx_lane_vendor_id || body.id);
        const event = this.evento(u, body.event_id);
        if (event.id !== lv.rfx_event_id) throw new Falla(404, "La participación no pertenece al evento.", "NOT_FOUND");
        if (event.status === "awarded" || this.recibos.some(r => r.rfx_event_id === event.id) ||
          this.laneVendors.some(v => v.rfx_event_id === event.id && v.rateware_closeout_at))
          throw new Falla(409, "Una adjudicación entregada no se quita.", "RFX_ALREADY_HANDED_OFF");
        const antes = lv.award_role;
        if (antes == null) return ok({ row: this.invitacionCruda(lv), before: { award_role: null } });
        if (!coincideRetiroVisto(body, lv)) throw new Falla(409, "Recarga la adjudicación antes de anularla.", "RFX_AWARD_DECISION_CHANGED");
        lv.award_role = null;
        lv.award_reason = null;
        lv.awarded_by = null;
        lv.awarded_at = null;
        lv.award_evidence_operation_id = null;
        lv.updated_at = this.marca();
        this.rolesRevalidados.delete(lv.id);
        this.bitacorar(u.email, "rfx.award.clear", "rfx_lane_vendors", lv.id, antes, null);
        return ok({ row: this.invitacionCruda(lv), before: { award_role: antes } });
      }
      // Como publish_rfx_shipper_proposal (rateware #234): cada ruta del evento y con
      // primario; guarda solo datos de la ruta y la venta; una versión nueva conserva lo
      // aceptado si las rutas aceptadas vuelven iguales. En el simulado todo evento viene de una solicitud del shipper.
      case "get_rfx_shipper_proposal": {
        const event = this.evento(u, body.event_id || body.id);
        return ok({ has_shipper_request: true, proposal: this.propuestaVigente(event.id) });
      }
      case "publish_rfx_shipper_proposal": {
        const event = this.evento(u, body.event_id || body.id);
        if (["draft", "archived"].includes(String(event.status))) throw new Falla(409, "A draft or archived RFx event cannot publish a proposal.", "RFX_PROPOSAL_EVENT_NOT_READY");
        const pedidas = Array.isArray(body.lanes) ? body.lanes : [];
        if (!pedidas.length) throw new Falla(400, "Add at least one lane with its sell rate.", "RFX_PROPOSAL_LANES_REQUIRED");
        // Como Rateware: todas las rutas del evento y cuáles son desiertas, como se revisaron.
        const clave = (xs: { id: string; no_award: boolean }[]) => JSON.stringify([...xs].sort((a, b) => a.id.localeCompare(b.id)));
        const revisadas = Array.isArray(body.event_lanes) ? body.event_lanes.map((x: Fila) => ({ id: String(x?.id), no_award: x?.no_award })) : null;
        const hoyRutas = this.lanes.filter((l) => l.rfx_event_id === event.id).map((l) => ({ id: l.id, no_award: Boolean(l.no_award_reason || l.no_award_at) }));
        if (!revisadas || clave(revisadas) !== clave(hoyRutas))
          throw new Falla(409, "The event lanes changed after the proposal was reviewed.", "RFX_PROPOSAL_STALE");
        const vistas = new Set<string>();
        const lineas = pedidas.map((x: Fila) => {
          const lane = this.lanes.find((l) => l.id === x.rfx_lane_id && l.rfx_event_id === event.id);
          const venta = Number(x.sell_rate);
          if (!lane || !(venta > 0)) throw new Falla(400, "Each lane needs to belong to the event and have a sell rate above zero.", "RFX_PROPOSAL_LANE_INVALID");
          if (vistas.has(lane.id)) throw new Falla(400, "A lane appears twice in the proposal.", "RFX_PROPOSAL_LANE_DUPLICATE");
          vistas.add(lane.id);
          const prim = this.laneVendors.filter((lv) => lv.rfx_lane_id === lane.id && lv.award_role === "primary");
          if (prim.length !== 1)
            throw new Falla(409, "Every lane in the proposal needs a primary carrier.", "RFX_PROPOSAL_LANE_NOT_AWARDED");
          // Como Rateware: lo revisado (primario, su tarifa y modelo, términos de la ruta,
          // modelos aceptados) debe seguir igual; si no, RFX_PROPOSAL_STALE.
          const esp = (x.expected ?? {}) as Fila;
          const mismo = (a: unknown, b: unknown) => (a ?? null) === (b ?? null) || (typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) && a != null && b != null : false);
          const vigenteIgual =
            esp.primary_id === prim[0].id &&
            ["bid_rate", "currency", "commercial_model", "carrier_share_pct", "marksman_margin_pct", "awarded_at"].every((k) => esp.primary && k in esp.primary && mismo(esp.primary[k], prim[0][k])) &&
            ["lane_number", "origin", "destination", "origin_city", "origin_state", "origin_country", "destination_city", "destination_state", "destination_country", "equipment", "trailer", "service", "weekly_volume"].every((k) => esp.lane && k in esp.lane && mismo(esp.lane[k], lane[k])) &&
            "master_package" in esp && JSON.stringify(esp.master_package ?? null) === JSON.stringify(event.rfx_master_package ?? null);
          if (!vigenteIgual) throw new Falla(409, "The award or the lanes changed after the proposal was reviewed.", "RFX_PROPOSAL_STALE");
          // rateware #252: como la entrega, la tarifa de venta solo sale de una moneda que el carrier declaró.
          if (!prim[0].bid_currency)
            throw new Falla(409, "The currency of a primary bid is not confirmed by the carrier. Confirm it before publishing the proposal.", "RFX_PROPOSAL_BID_CURRENCY_UNCONFIRMED");
          const lugar = (lado: "origin" | "destination") => String(lane[lado] ?? "").trim() || [lane[`${lado}_city`], lane[`${lado}_state`]].map((v) => String(v ?? "").trim()).filter(Boolean).join(", ") || null;
          return { rfx_lane_id: lane.id, lane_number: lane.lane_number, origin: lugar("origin"), destination: lugar("destination"), equipment: lane.equipment, trailer: lane.trailer ?? null, service: lane.service ?? null, weekly_volume: lane.weekly_volume ?? null, sell_rate: Math.round(venta * 100) / 100 };
        });
        const vigente = this.propuestas.find((x) => x.rfx_event_id === event.id && x.status === "published");
        const moneda = String(body.currency || "USD");
        // Como Rateware: publicar lo mismo otra vez (un reintento) devuelve la versión vigente.
        if (vigente && JSON.stringify(vigente.lanes) === JSON.stringify(lineas) && vigente.currency === moneda && (vigente.valid_through ?? null) === (body.valid_through || null) && (vigente.notes ?? null) === (body.notes || null))
          return ok({ proposal: this.propuestaVigente(event.id) });
        // Como Rateware: solo se publica sobre la versión que se tenía a la vista.
        if ((vigente?.id ?? null) !== (body.base_proposal_id ?? null))
          throw new Falla(409, "Another version of the proposal was published after this one was reviewed.", "RFX_PROPOSAL_STALE");
        const heredadas = vigente ? this.aceptaciones.filter((a) => a.proposal_id === vigente.id) : [];
        if (vigente) {
          // Una versión nueva conserva lo aceptado si cada ruta aceptada vuelve igual.
          const igual = (a: Fila) => {
            const antes = (vigente.lanes as Fila[]).find((l) => l.rfx_lane_id === a.rfx_lane_id);
            const ahora = lineas.find((l: Fila) => l.rfx_lane_id === a.rfx_lane_id);
            return Boolean(antes && ahora) && JSON.stringify(antes) === JSON.stringify(ahora);
          };
          if (heredadas.length && (moneda !== vigente.currency || !heredadas.every(igual)))
            throw new Falla(409, "The shipper already accepted lanes of the published proposal; those lanes cannot change.", "RFX_PROPOSAL_HAS_ACCEPTANCE");
          vigente.status = "superseded";
        }
        const version = this.propuestas.filter((x) => x.rfx_event_id === event.id).length + 1;
        const fila = { id: `prop-${event.id}-${version}`, rfx_event_id: event.id, version, status: "published", currency: moneda, valid_through: body.valid_through || null, notes: body.notes || null, lanes: lineas, published_at: this.ahora(), published_by_email: u.email };
        this.propuestas.push(fila);
        for (const a of heredadas) this.aceptaciones.push({ ...a, proposal_id: fila.id });
        this.bitacorar(u.email, "rfx.shipper_proposal.publish", "rfx_events", event.id, vigente?.version ?? null, version, {});
        return ok({ proposal: this.propuestaVigente(event.id) });
      }
      case "archive_rfx_event": {
        const event = this.evento(u, body.id);
        if (event.status !== "archived") {
          const antes = event.status;
          event.status = "archived";
          this.bitacorar(u.email, "rfx.event.archive", "rfx_events", event.id, antes, "archived", {});
        }
        return ok({ row: { ...event } });
      }
      case "delete_rfx_event": {
        // Como delete_rfx_event_if_idle (rateware #224): solo un borrador sin actividad.
        const event = this.evento(u, body.id);
        if (event.status !== "draft") throw new Falla(409, "Solo se borra un evento en borrador.", "RFX_DELETE_NOT_DRAFT");
        const filas = this.laneVendors.filter((lv) => lv.rfx_event_id === event.id);
        if (filas.some((lv) => !["shortlisted", "drafted"].includes(String(lv.invitation_status)) || lv.bid_rate != null || lv.award_role))
          throw new Falla(409, "El evento ya tiene actividad.", "RFX_DELETE_HAS_ACTIVITY");
        this.laneVendors = this.laneVendors.filter((lv) => lv.rfx_event_id !== event.id);
        this.lanes = this.lanes.filter((l) => l.rfx_event_id !== event.id);
        this.events = this.events.filter((e) => e.id !== event.id);
        this.bitacorar(u.email, "rfx.event.delete", "rfx_events", event.id, "draft", null, {});
        return ok({ deleted: true, id: event.id });
      }
      case "reject_rfx_bid": {
        // Como rateware-api: una adjudicada no se rechaza; la oferta se borra y
        // el carrier queda «declined». El motivo es del equipo.
        const lv = this.laneVendor(u, body.id || body.rfx_lane_vendor_id);
        if (["primary", "backup"].includes(String(lv.award_role || ""))) throw new Falla(400, "Awarded and backup bids cannot be rejected. Clear the award decision first.", "AWARDED");
        if (lv.invitation_status === "declined" && lv.bid_rate == null) return ok({ row: this.invitacionCruda(lv), idempotent: true });
        // rateware #225: solo la versión que vio el operador.
        if ("expected_updated_at" in body && Date.parse(String(body.expected_updated_at || "")) !== Date.parse(this.versionLaneVendor(lv)))
          throw new Falla(409, "The bid changed since it was shown. Nothing was rejected; review it again.", "409");
        const antes = lv.bid_rate;
        lv.invitation_status = "declined";
        lv.bid_rate = null;
        lv.bid_currency = null;
        lv.updated_at = this.ahora();
        this.bitacorar(u.email, "rfx.bid.reject", "rfx_lane_vendors", lv.id, antes, null, { reason: String(body.reason || "") });
        return ok({ row: this.invitacionCruda(lv) });
      }
      case "set_rfx_lane_no_award": {
        // Como rateware-api: rechaza eventos cerrados y rutas con primario o respaldo.
        const event = this.evento(u, body.rfx_event_id || body.event_id);
        if (["closed", "archived"].includes(String(event.status))) throw new Falla(409, "El evento ya está cerrado; sus lanes ya no cambian.", "RFX_CLOSED");
        const ids: string[] = Array.isArray(body.lane_ids) ? body.lane_ids.map(String) : [];
        const lanes = this.lanes.filter((l) => l.rfx_event_id === event.id && ids.includes(l.id));
        if (!ids.length || lanes.length !== ids.length) throw new Falla(404, "Algún lane no pertenece a este evento.", "NOT_FOUND");
        const declarar = body.no_award !== false;
        if (declarar && lanes.some((l) => this.laneVendors.some((lv) => lv.rfx_lane_id === l.id && lv.award_role)))
          throw new Falla(409, "Quita primero el primario y los respaldos para declararlo desierto.", "lane_has_award");
        const momento = this.ahora();
        const rows = lanes.filter((l) => Boolean(l.no_award_at) !== declarar);
        for (const l of rows) {
          l.no_award_at = declarar ? momento : null;
          l.no_award_reason = declarar ? String(body.reason || "").trim() || "Ruta desierta" : null;
          l.no_award_by = declarar ? u.email : null;
        }
        if (rows.length) this.bitacorar(u.email, declarar ? "rfx.lane.no_award" : "rfx.lane.no_award.clear", "rfx_events", event.id, null, null, { lane_ids: rows.map((l) => l.id) });
        return ok({ no_award: declarar, updated: rows.length, unchanged: lanes.length - rows.length, rows });
      }
      case "update_rfx_lane": {
        const lane = this.lanes.find((l) => l.id === body.id);
        if (!lane) throw new Falla(404, "Lane not found.", "NOT_FOUND");
        if (body.expected_updated_at !== undefined && body.expected_updated_at !== lane.updated_at)
          throw new Falla(409, "La ruta cambió desde la vista previa.", "RFX_LANE_STATE_CHANGED");
        const patch = body.patch && typeof body.patch === "object" ? body.patch : {};
        Object.assign(lane, patch);
        lane.updated_at = this.marca();
        this.bitacorar(u.email, "rfx.lane.update", "rfx_lanes", lane.id, null, null, { fields: Object.keys(patch) });
        return ok({ row: lane });
      }
      case "closeout_awarded_rfx_to_rateware":
        return this.closeout(u, body);
      default:
        throw new Falla(400, `Acción no simulada: ${action}`, "UNSUPPORTED_ACTION");
    }
  }

  // closeoutAwardedRfxToRateware + rfx_handoff_lookup/_snapshot/_commit.
  private closeout(u: UsuarioSimulado, body: Fila): RespuestaSimulada {
    const event = this.evento(u, body.event_id || body.rfx_event_id || body.id);
    const supplied = String(body.operation_id || "");
    const op = UUID_RATEWARE.test(supplied) ? supplied.toLowerCase() : `random-${Math.random()}`;
    const request = JSON.stringify({ event_id: event.id, target_status: "pending_review" });
    const previo = this.recibos.find((r) => r.owner_email === u.ownerEmail && r.rfx_event_id === event.id && r.operation_id === op);
    if (previo) {
      if (previo.request !== request) throw new Falla(409, "La entrega cambió durante la preparación. Actualiza y revisa antes de intentar otra vez.", "RFX_HANDOFF_CONFLICT");
      return { status: 200, body: { ...previo.result }, headers: { "X-Operation-Id": op } };
    }
    const conflicto = () => new Falla(409, "La entrega cambió durante la preparación. Actualiza y revisa antes de intentar otra vez.", "RFX_HANDOFF_CONFLICT");
    if (this.recibos.some((r) => r.rfx_event_id === event.id)) throw conflicto();
    const lanes = this.lanes.filter((l) => l.rfx_event_id === event.id);
    const filas = this.laneVendors.filter((lv) => lv.rfx_event_id === event.id && lv.invitation_status !== "archived");
    const hoy = this.hoy();
    // requireCompleteRfxAwardDecisions / requireEligibleRfxCloseout / requireHandoffParity
    if (!filas.some((lv) => lv.bid_rate !== null && lv.bid_rate !== undefined)) throw new Falla(409, "At least one carrier bid is required before Rateware closeout.", "RFX_NO_BIDS");
    for (const lane of lanes) {
      if (lane.no_award_reason) continue;
      const prim = filas.find((lv) => lv.rfx_lane_id === lane.id && lv.award_role === "primary" && lv.bid_rate !== null);
      if (!prim) throw new Falla(409, `La ruta ${lane.lane_number} no tiene primario.`, "RFX_AWARD_INCOMPLETE");
    }
    const adjudicadas = filas.filter((lv) => lv.award_role);
    for (const lv of adjudicadas) {
      if (!lv.bid_currency) return { status: 409, headers: {}, body: { code: "409", stage: "rfx_bid_currency", error: "Confirma la moneda de la oferta y revalida la adjudicación antes de entregar." } };
      if (this.rolesRevalidados.get(lv.id) !== lv.award_role) {
        const ruta = lanes.find((l) => l.id === lv.rfx_lane_id);
        const rol = lv.award_role === "primary" ? "primario" : "respaldo";
        return { status: 409, headers: {}, body: { code: "409", stage: "rfx_award_revalidation", error: `Ruta ${ruta?.lane_number ?? lv.id} (${rol}): revalida la oferta desde la página del evento antes de entregar.` } };
      }
      const vendor = this.vendors.find((v) => v.id === lv.vendor_id)!;
      if ((lv.valid_through && lv.valid_through < hoy) || String(vendor.status).toLowerCase() === "blocked") throw conflicto();
      if (Object.values(this.confirmaciones.get(lv.id) || {}).includes("disagree")) throw new Falla(409, "Un rubro con negativa expresa bloquea el cierre.", "RFX_SEGMENT_BLOCKED");
      const snap = this.staging.find((s) => s.rfx_lane_vendor_id === lv.id && s.kind === "bid_snapshot");
      if (snap && Number(snap.all_in_rate) !== Number(lv.bid_rate)) throw conflicto();
    }
    // COMMIT único: staging + enlaces + evento + recibo.
    const momento = this.ahora();
    const ids: string[] = [];
    for (const lv of adjudicadas) {
      const s = {
        id: nuevoId("stg"),
        kind: "rfx_award",
        owner_email: u.ownerEmail,
        rfx_event_id: event.id,
        rfx_lane_vendor_id: lv.id,
        all_in_rate: lv.bid_rate,
        carrier_cost_rate: lv.bid_rate,
        currency: lv.bid_currency,
        status: "pending_review",
        rfx_bid_outcome: lv.award_role === "primary" ? "awarded" : "backup"
      };
      this.staging.push(s);
      ids.push(s.id);
      lv.rateware_closeout_at = momento;
      this.bitacorar(u.email, "rate_staging.insert", "rate_staging", s.id, null, "pending_review", { operation_id: op });
    }
    const antes = event.status;
    event.status = "awarded";
    this.bitacorar(u.email, "rfx.award.closeout", "rfx_events", event.id, antes, "awarded", { operation_id: op });
    const result = {
      inserted: ids.length,
      linked: 0,
      skipped: 0,
      queued_for_review: ids.length,
      preserved_approved: 0,
      already_staged: 0,
      existing_rate_staging_ids: ids,
      raw_upload_id: nuevoId("raw"),
      job_id: nuevoId("job"),
      target_status: "pending_review",
      decisions: adjudicadas.map((lv) => ({ rfx_lane_vendor_id: lv.id, award_role: lv.award_role })),
      outcomes: adjudicadas.map((lv) => ({ rfx_lane_vendor_id: lv.id, outcome: lv.award_role === "primary" ? "awarded" : "backup" })),
      receipt_operation_id: op,
      committed_at: momento
    };
    this.recibos.push({ owner_email: u.ownerEmail, rfx_event_id: event.id, operation_id: op, request, result });
    return { status: 200, body: { ...result }, headers: { "X-Operation-Id": op } };
  }

  private rfxBidApi(action: string, body: Fila): RespuestaSimulada {
    const lv = this.laneVendors.find((x) => x.invitation_token && x.invitation_token === body.token);
    if (!lv || lv.invitation_status === "archived") throw new Falla(404, "Invitation link is invalid or has expired.", "NOT_FOUND");
    const event = this.events.find((e) => e.id === lv.rfx_event_id)!;
    const lane = this.lanes.find((l) => l.id === lv.rfx_lane_id)!;
    const bloqueo = () => {
      if (["closed", "awarded", "archived"].includes(event.status)) return "Esta puja ya cerro. Escribe al equipo de compras si necesitas actualizar tu oferta.";
      if (event.due_date && event.due_date < this.hoy()) return "La fecha limite de esta puja ya paso.";
      if (lv.award_role) return "Tu oferta ya fue adjudicada.";
      return null;
    };
    switch (action) {
      case "get_invitation": {
        // Como rfx-bid-api: la primera apertura deja viewed_at.
        if (!lv.viewed_at) lv.viewed_at = this.ahora();
        if (lv.invitation_status === "invited") {
          lv.invitation_status = "viewed";
          this.bitacorar(`token:${lv.id}`, "rfx.vendor.view", "rfx_lane_vendors", lv.id, "invited", "viewed");
        }
        const { invitation_token, ...propia } = this.invitacionCruda(lv);
        return {
          status: 200,
          body: {
            invitation: propia,
            event: { rfx_id: event.rfx_id, name: event.name, customer: event.customer, status: event.status, due_date: event.due_date, rfx_master_package: event.rfx_master_package ?? {} },
            lane: { ...lane },
            segment_confirmations: [
              ...Object.entries(this.confirmaciones.get(lv.id) || {}).map(([rubric_key, answer]) => ({ segment_key: lane.rfx_segment_key || "general", rubric_key, answer })),
              ...Object.entries(this.respuestasCondicion.get(lv.id) || {}).map(([rubric_key, r]) => ({ segment_key: "lane", rubric_key, ...r }))
            ],
            lane_conditions: this.condicionesRuta
              .filter((c) => c.rfx_lane_id === lane.id)
              .sort((a, b) => a.sort_order - b.sort_order)
              .map((c) => publicLaneCondition(c)),
            bid_window_closed: Boolean(bloqueo())
          },
          headers: {}
        };
      }
      case "submit_bid": {
        const b = bloqueo();
        if (b) throw new Falla(409, b, "BID_WINDOW_CLOSED");
        this.registrarOferta(lv, body, "carrier_portal", `token:${lv.id}`);
        return { status: 200, body: { invitation: this.invitacionCruda(lv) }, headers: {} };
      }
      case "save_segment_confirmations": {
        const b = bloqueo();
        if (b) throw new Falla(409, b, "BID_WINDOW_CLOSED");
        const actual = { ...(this.confirmaciones.get(lv.id) || {}) };
        const RUBRICAS = ["logistics_model", "operation_criteria", "business_rules", "service_specifications", "carrier_requirements", "other_notes"];
        const RESPUESTAS = ["pending", "agree", "exception", "disagree", "not_applicable"];
        const condiciones = { ...(this.respuestasCondicion.get(lv.id) || {}) };
        for (const c of body.confirmations || []) {
          if (!c.segment_key) throw new Falla(400, "Segment key is required.", "BAD_REQUEST");
          const clave = conditionKeyFromRubric(c.rubric_key);
          if (!clave && !RUBRICAS.includes(c.rubric_key)) throw new Falla(400, "Invalid segment rubric.", "BAD_REQUEST");
          if (!RESPUESTAS.includes(c.answer || "pending")) throw new Falla(400, "Invalid segment confirmation answer.", "BAD_REQUEST");
          if (!clave) {
            actual[c.rubric_key] = c.answer || "pending";
            continue;
          }
          const cond = this.condicionesRuta.find((x) => x.rfx_lane_id === lane.id && x.condition_key === clave);
          if (!cond) throw new Falla(400, "Invalid segment rubric.", "BAD_REQUEST");
          let value: unknown;
          try {
            value = checkConditionAnswer(cond as { condition_key: string; target?: any }, c.answer || "pending", c.value, c.comment);
          } catch (e) {
            throw new Falla(400, e instanceof Error ? e.message : "Invalid answer.", "BAD_REQUEST");
          }
          condiciones[c.rubric_key] = { answer: c.answer || "pending", comment: c.comment ? String(c.comment).trim() : null, value, condition_revision: cond.revision };
        }
        this.confirmaciones.set(lv.id, actual);
        this.respuestasCondicion.set(lv.id, condiciones);
        this.bitacorar(`token:${lv.id}`, "rfx.segments.save", "rfx_lane_vendors", lv.id, null, null, { segments: actual });
        return { status: 200, body: { confirmations: actual }, headers: {} };
      }
      case "decline_invitation": {
        const b = bloqueo();
        if (b) throw new Falla(409, b, "BID_WINDOW_CLOSED");
        const antes = lv.invitation_status;
        lv.invitation_status = "declined";
        this.bitacorar(`token:${lv.id}`, "rfx.vendor.decline", "rfx_lane_vendors", lv.id, antes, "declined");
        return { status: 200, body: { invitation: this.invitacionCruda(lv) }, headers: {} };
      }
      default:
        throw new Falla(400, `Acción no simulada: ${action}`, "UNSUPPORTED_ACTION");
    }
  }

  // El modelo de la oferta, como rateware #229. Carrier: su elección si el evento
  // la acepta, el modelo del evento si acepta uno solo, o el que la oferta ya
  // tenía; si no, ninguno («sin elegir»). Equipo: el que nombre, el que ya tenía
  // o el único del evento.
  private modeloDeOferta(lv: Fila, body: Fila, fuente: string): string | null {
    const event = this.events.find((e) => e.id === lv.rfx_event_id)!;
    if (fuente === "carrier_portal") {
      const r = resolveCarrierCommercialModel(body.commercial_model, lv.commercial_model, acceptedCommercialModels(event), body.language);
      if ("code" in r) throw new Falla(r.status, r.error, r.code);
      return r.model;
    }
    if (body.commercial_model) return String(body.commercial_model);
    return lv.commercial_model ?? capturedCommercialModel(undefined, { ...lv, rfx_events: event });
  }

  private registrarOferta(lv: Fila, body: Fila, fuente: string, actor: string) {
    const nominal = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
    const currency = nominal || "USD";
    if ((body.currency != null && typeof body.currency !== "string") || !/^[A-Z]{3}$/.test(currency)) {
      throw new Falla(400, "Currency must be a 3-letter code like USD, MXN, or CAD.", "400");
    }
    if (body.bid_currency != null && (!nominal || typeof body.bid_currency !== "string" || body.bid_currency.trim().toUpperCase() !== nominal)) {
      throw new Falla(400, "Declared bid_currency must match the supplied currency.", "400");
    }
    const modelo = this.modeloDeOferta(lv, body, fuente);
    const ahora = this.ahora();
    this.rolesRevalidados.delete(lv.id);
    lv.award_evidence_operation_id = null;
    const antes = lv.invitation_status;
    Object.assign(lv, {
      invitation_status: "quoted",
      bid_rate: Number(body.bid_rate),
      currency,
      bid_currency: body.bid_currency == null ? null : nominal,
      weekly_capacity: body.weekly_capacity ?? null,
      transit_days: body.transit_days ?? null,
      valid_through: body.valid_through ?? null,
      commercial_model: modelo,
      // Sin modelo no hay porcentaje que guardar.
      marksman_margin_pct: modelo ? body.marksman_margin_pct ?? null : null,
      carrier_share_pct: modelo ? body.carrier_share_pct ?? null : null,
      best_final: body.best_final === true,
      notes: body.notes ?? null,
      response_source: fuente,
      responded_at: ahora,
      // Cada oferta nueva cambia la versión de la fila, como en Rateware.
      updated_at: this.marca()
    });
    const historial = this.revisiones.get(lv.id) || [];
    const revision = Object.freeze({
      revision: historial.length + 1,
      bid_rate: lv.bid_rate,
      currency: lv.currency,
      bid_currency: lv.bid_currency,
      weekly_capacity: lv.weekly_capacity,
      transit_days: lv.transit_days,
      valid_through: lv.valid_through,
      commercial_model: lv.commercial_model,
      marksman_margin_pct: lv.marksman_margin_pct,
      carrier_share_pct: lv.carrier_share_pct,
      best_final: lv.best_final,
      notes: lv.notes,
      response_source: fuente,
      actor,
      created_at: ahora
    });
    this.revisiones.set(lv.id, Object.freeze([...historial, revision]) as Readonly<Fila>[]);
    // Snapshot en rate_staging, como ensureBidRateStagingRow.
    const snap = this.staging.find((s) => s.rfx_lane_vendor_id === lv.id && s.kind === "bid_snapshot");
    if (snap) snap.all_in_rate = lv.bid_rate;
    else this.staging.push({ id: nuevoId("stg"), kind: "bid_snapshot", rfx_lane_vendor_id: lv.id, all_in_rate: lv.bid_rate, status: "draft" });
    this.bitacorar(actor, "rfx.bid.submit", "rfx_lane_vendors", lv.id, antes, "quoted", { revision: revision.revision, bid_rate: lv.bid_rate });
  }

  // Versión de la fila: la última escritura conocida o la última oferta (cada oferta nueva la cambia).
  private versionLaneVendor(lv: Fila): string {
    const ultima = (this.revisiones.get(lv.id) || []).at(-1);
    return String(lv.updated_at || ultima?.created_at || "2026-01-01T00:00:00.000Z");
  }

  private invitacionCruda(lv: Fila): Fila {
    const vendor = this.vendors.find((v) => v.id === lv.vendor_id);
    return {
      ...lv,
      updated_at: this.versionLaneVendor(lv),
      vendors: vendor ? { id: vendor.id, vendor_name: vendor.vendor_name, primary_email: vendor.primary_email, status: vendor.status } : null,
      // Solo simulado: Rateware real no devuelve el historial de versiones.
      bid_revisions: (this.revisiones.get(lv.id) || []).map((r) => ({ ...r }))
    };
  }

  // Edición hecha en la Cola de Rateware (solo para pruebas): cambia updated_at.
  editarMensaje(id: string, cambios: { subject?: string; text_body?: string }) {
    const m = this.mensajes.find((x) => x.id === id)!;
    Object.assign(m, cambios, { updated_at: this.marca() });
  }

  private ultimaMarca = "";
  private marca(): string {
    let t = this.ahora();
    if (t <= this.ultimaMarca) t = new Date(Date.parse(this.ultimaMarca) + 1).toISOString();
    this.ultimaMarca = t;
    return t;
  }

  private filaMensaje(event: Fila, lv: Fila, vendor: Fila, subject: string, text: string, metadata: Fila): Fila {
    return {
      id: nuevoId("msg"),
      owner_email: event.owner_email,
      rfx_event_id: event.id,
      rfx_lane_id: lv.rfx_lane_id,
      rfx_lane_vendor_id: lv.id,
      vendor_id: lv.vendor_id,
      channel: "email",
      recipient_email: vendor.primary_email,
      subject,
      text_body: text,
      html_body: `<p>${text}</p>`,
      status: "drafted",
      metadata,
      provider_message_id: null,
      sent_at: null,
      updated_at: this.marca()
    };
  }

  private invitacionMensaje(event: Fila, grupo: Fila[]): Fila {
    const [lv] = grupo;
    const vendor = this.vendors.find((v) => v.id === lv.vendor_id)!;
    const lanes = grupo.map((x) => this.lanes.find((l) => l.id === x.rfx_lane_id)!);
    const prueba = /PRUEBA CONTROLADA/i.test(event.name) ? "[PRUEBA CONTROLADA] " : "";
    const rutas = lanes.map((lane) => `${lane.origin_city} → ${lane.destination_city}`);
    const m = this.filaMensaje(
      event,
      lv,
      vendor,
      `${prueba}Invitación ${event.rfx_id} · ${rutas.length === 1 ? rutas[0] : `${rutas.length} rutas`}`,
      `${vendor.vendor_name}: le invitamos a cotizar ${rutas.length === 1 ? `la ruta ${rutas[0]}, ${lanes[0].equipment}` : `${rutas.length} rutas: ${rutas.join("; ")}`}. Plazo ${event.due_date ?? "por definir"}.${prueba ? " Prueba controlada, sin valor comercial." : ""} Liga: https://rateware.vercel.app/rfx-bid.html?token=${lv.invitation_token}`,
      { notice_type: "rfx_invitation", rfx_lane_vendor_ids: grupo.map((x) => x.id) }
    );
    this.mensajes.push(m);
    this.bitacorar("sistema", "outreach.draft", "outreach_messages", m.id, null, "drafted", { notice_type: "rfx_invitation" });
    return m;
  }

  // Como los campos nuevos de list_rfx_events (rateware #253): conteos por carrier y por
  // participación, sin tratar lo desconocido como cero.
  sinCamposDeAvance = false;
  private avanceDelListado(event: Fila): Fila {
    const filas = this.laneVendors.filter((lv) => lv.rfx_event_id === event.id && lv.invitation_status !== "archived");
    const sinEnviar = (lv: Fila) => ["drafted", "shortlisted"].includes(lv.invitation_status);
    const declino = (lv: Fila) => ["declined", "withdrawn"].includes(lv.invitation_status);
    const conOferta = (lv: Fila) => lv.bid_rate !== null && lv.bid_rate !== undefined;
    const carriers = (xs: Fila[]) => new Set(xs.map((lv) => lv.vendor_id));
    const invitados = carriers(filas.filter((lv) => !sinEnviar(lv)));
    const sinInvitar = [...carriers(filas.filter(sinEnviar))].filter((v) => !invitados.has(v));
    // La marca vigente de cada carrier es la última por fecha, como revisionesVigentes.
    const vigente = new Map<string, Fila>();
    for (const r of this.revisionesCarrier.filter((x) => x.rfx_event_id === event.id).sort((a, b) => String(a.reviewed_at).localeCompare(String(b.reviewed_at)))) vigente.set(r.vendor_id, r);
    const revisados = sinInvitar.filter((v) => vigente.get(v)?.reviewed === true);
    const pendientes = filas.filter((lv) => !sinEnviar(lv) && !declino(lv) && !conOferta(lv)).length;
    const entregado = event.status === "awarded";
    // Aceptado = lo que la página llama «aceptado» (aviso() de mapear): sin rebote, fallo, supresión ni estado incierto.
    const aceptadoMsg = (m: Fila) => aviso(m).estado === "aceptado";
    const avisos = this.mensajes.filter((m) => m.rfx_event_id === event.id && m.metadata?.notice_type === "rfx_award_closeout");
    const aceptado = (lv: Fila) => avisos.some((m) => (m.metadata.rfx_lane_vendor_ids || []).includes(lv.id) && aceptadoMsg(m));
    const primarios = filas.filter((lv) => lv.award_role === "primary");
    // Todas las rutas desiertas: no hay primarios; cuentan los avisos sin aceptar o, sin avisos, los carriers que ofertaron.
    const pendientesAviso = !entregado ? 0
      : primarios.length ? primarios.filter((lv) => !aceptado(lv)).length
      : avisos.length ? avisos.filter((m) => !aceptadoMsg(m)).length
      : carriers(filas.filter(conOferta)).size;
    return {
      declined_count: filas.filter(declino).length,
      pending_response_count: pendientes,
      can_close: revisados.length === 0 && invitados.size > 0 && pendientes === 0 && filas.some(conOferta),
      invited_carrier_count: invitados.size,
      uninvited_carrier_count: sinInvitar.length,
      uninvited_reviewed_carrier_count: revisados.length,
      handoff_confirmed: entregado,
      award_notice_pending_count: pendientesAviso
    };
  }

  private avisoAdjudicacion(event: Fila, grupo: Fila[]): Fila {
    const first = grupo[0];
    const vendor = this.vendors.find((v) => v.id === first.vendor_id)!;
    const conteo: Record<string, number> = {};
    const lineas = grupo.map((lv) => {
      const lane = this.lanes.find((l) => l.id === lv.rfx_lane_id)!;
      const clave = lv.award_role === "primary" ? "awarded" : lv.award_role === "backup" ? "backup" : lane.no_award_at ? "no_award" : "not_awarded";
      conteo[clave] = (conteo[clave] || 0) + 1;
      const etiqueta = { awarded: "Adjudicada", backup: "Respaldo", no_award: "Sin adjudicar", not_awarded: "No adjudicada" }[clave];
      return `${lane.origin_city} → ${lane.destination_city} · ${lane.equipment}: ${etiqueta}${clave === "awarded" ? ` a ${lv.bid_rate} ${lv.bid_currency ?? "(moneda sin declarar)"}` : ""}`;
    });
    const prefijo = conteo.awarded ? "Adjudicación" : conteo.backup ? "Capacidad de respaldo" : "Cierre de RFx";
    const subject = `${prefijo}: ${event.rfx_id}`;
    const text = [`Estimados ${vendor.vendor_name},`, `RFx: ${event.rfx_id}`, "", ...lineas, "", `Bid Room: https://rateware.vercel.app/rfx-bid.html?token=${first.invitation_token}`, "Gracias por participar."].join("\n");
    const metadata = { notice_type: "rfx_award_closeout", award_summary: conteo, rfx_lane_vendor_ids: grupo.map((lv) => lv.id), channel: "email" };
    const existente = this.mensajes.find((m) => m.rfx_event_id === event.id && m.vendor_id === first.vendor_id && m.metadata.notice_type === "rfx_award_closeout");
    if (existente && existente.status !== "drafted") return existente;
    if (existente) {
      Object.assign(existente, { subject, text_body: text, html_body: `<p>${text}</p>`, metadata, updated_at: this.marca() });
      return existente;
    }
    const m = this.filaMensaje(event, first, vendor, subject, text, metadata);
    this.mensajes.push(m);
    this.bitacorar("sistema", "outreach.draft", "outreach_messages", m.id, null, "drafted", { notice_type: "rfx_award_closeout" });
    return m;
  }

  private mensaje(u: UsuarioSimulado, id: unknown): Fila {
    const m = this.mensajes.find((x) => x.id === id && x.owner_email === u.ownerEmail);
    if (!m) throw new Falla(404, "Message not found", "NOT_FOUND");
    return m;
  }
}

class Falla extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}
