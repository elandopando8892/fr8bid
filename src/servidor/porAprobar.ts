// Bandeja «Por aprobar» (P3, 5-dic-2026): lo que la página hace en la sesión del propietario.
// revisar: vuelve a preparar la acción que dejó el agente, en esta sesión, y devuelve la vista
//   previa y su confirmacion_id (15 min). Si ya no es lo que vio el agente, la solicitud vence.
// aprobar: confirma ESA vista previa con el «sí» del botón y registra el resultado en la bandeja.
// descartar: la cierra sin hacer nada.
// La escritura real es la misma del MCP (crearEscrituras → confirmar): propietario, firma, rol y
// relectura del evento. Rateware solo guarda la solicitud y su decisión.
import { isTeamEmail } from "../bidware/lib/team.js";
import type { Transporte } from "../cliente/api.js";
import { actoDeHerramienta, aSolicitud, CLIENTE_WEB, datosDeConfirmacion, decisionDeResultado, FRASE_APROBAR, huellaDeConfirmacion, resumenResultado, type Decision, type Solicitud } from "../dominio/aprobaciones.js";
import { esProtegido } from "../dominio/protegidos.js";
import { crearEscrituras, Rechazo } from "../mcp/escrituras.js";

export interface UsuarioWeb { id: string; email: string; roles: string[]; organizacionId: string | null }
export interface DepsPorAprobar {
  /** Usuario de la sesión del navegador (Supabase /auth/v1/user); null si el token no es válido. */
  usuario: (token: string) => Promise<UsuarioWeb | null>;
  /** /api/rateware con el token del navegador: lecturas y escrituras del MCP más la bandeja. */
  transporte: (token: string) => Transporte;
  aprobadores: string[];
  secreto: Uint8Array | null;
  secretoReapertura?: string | null;
  proveedorCorreo?: "resend" | "gmail";
  ahora?: () => Date;
  registrar?: (e: Record<string, unknown>) => void;
  /** Solo pruebas: en producción, las mismas escrituras del MCP. */
  escrituras?: typeof crearEscrituras;
}
type Salida = { status: number; body: Record<string, unknown> };
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mal = (status: number, codigo: string, mensaje: string, extra: Record<string, unknown> = {}): Salida => ({ status, body: { codigo, mensaje, ...extra } });

export async function porAprobar(body: unknown, autorizacion: string | undefined, deps: DepsPorAprobar): Promise<Salida> {
  const token = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(autorizacion || "")?.[1];
  if (!token) return mal(401, "SIN_SESION", "Inicia sesión en Fr8Bid.");
  let u: UsuarioWeb | null = null;
  try { u = await deps.usuario(token); } catch { u = null; }
  if (!u) return mal(401, "SIN_SESION", "Tu sesión venció. Vuelve a entrar.");
  const email = u.email.trim().toLowerCase();
  // Solo el propietario aprueba (AGENTS.md regla 6); confirmar lo vuelve a comprobar.
  if (!isTeamEmail(email) || !u.roles.includes("admin") || !deps.aprobadores.includes(email)) return mal(403, "SOLO_PROPIETARIO", "Solo el propietario aprueba o descarta lo que dejó un agente.");

  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const paso = b.paso;
  const id = typeof b.id === "string" ? b.id : "";
  const version = b.version;
  const llaves: Record<string, string[]> = { revisar: ["paso", "id"], aprobar: ["paso", "id", "version", "confirmacion_id"], descartar: ["paso", "id", "version", "nota"] };
  if (typeof paso !== "string" || !llaves[paso] || !ID.test(id) || Object.keys(b).some((k) => !llaves[paso].includes(k)) ||
      (paso !== "revisar" && !Number.isSafeInteger(version)) ||
      (paso === "aprobar" && (typeof b.confirmacion_id !== "string" || b.confirmacion_id.length < 20 || b.confirmacion_id.length > 60000)) ||
      (paso === "descartar" && b.nota !== undefined && (typeof b.nota !== "string" || b.nota.length > 500))) {
    return mal(400, "ARGUMENTOS", "Petición incompleta.");
  }

  const t = deps.transporte(token);
  const ahora = deps.ahora ?? (() => new Date());
  const registrar = deps.registrar ?? ((e: Record<string, unknown>) => console.info(JSON.stringify(e)));
  const log: Record<string, unknown> = { tipo: "fr8bid_por_aprobar", paso, solicitud: id, usuario: u.id, en: ahora().toISOString() };
  try {
    const leida = await t("rateware-api", { action: "list_fr8bid_pending_approvals", scope: "all", id });
    if (leida.status !== 200) return mal(leida.status >= 500 ? 502 : leida.status, "BANDEJA_NO_DISPONIBLE", "Rateware no devolvió la solicitud. Intenta de nuevo.");
    const fila = Array.isArray(leida.body?.approvals) ? leida.body.approvals.find((f: any) => f?.id === id) : null;
    const s = fila ? aSolicitud(fila) : null;
    if (!s || esProtegido(s.eventoId)) return mal(404, "NO_ENCONTRADA", "Esa solicitud ya no está en la bandeja.");
    log.event_id = s.eventoId;
    log.herramienta = s.herramienta;

    const decidir = async (decision: Decision, extra: { nota?: string | null; resultado?: Record<string, unknown> } = {}) => {
      const r = await t("rateware-api", { action: "decide_fr8bid_pending_approval", id, expected_version: s.version, decision,
        ...(extra.nota ? { note: extra.nota } : {}), ...(extra.resultado ? { result: extra.resultado } : {}) });
      // Registrada solo si Rateware devuelve ESTA solicitud, en el estado pedido y con otra versión.
      const fila = r.status === 200 ? aSolicitud(r.body?.approval) : null;
      const ok = !!fila && fila.id === id && fila.estado === decision && fila.version > s.version;
      log.decision = decision;
      log.registrada = ok;
      return ok ? fila : null;
    };

    if (s.estado !== "pending") return mal(409, "YA_DECIDIDA", "Esta solicitud ya está cerrada.", { solicitud: s });
    if (paso !== "revisar" && version !== s.version) return mal(409, "CAMBIO", "La solicitud cambió. Vuelve a abrirla.", { solicitud: s });

    if (paso === "descartar") {
      const cerrada = await decidir("rejected", { nota: typeof b.nota === "string" && b.nota.trim() ? b.nota.trim() : "Descartada en Por aprobar" });
      if (!cerrada) return mal(409, "NO_REGISTRADA", "No se pudo descartar. Vuelve a abrir la bandeja.");
      return { status: 200, body: { estado: "descartada", solicitud: cerrada } };
    }

    const escribir = (deps.escrituras ?? crearEscrituras)(t, { userId: u.id, clientId: CLIENTE_WEB, rol: "admin", email, organizacionId: u.organizacionId,
      aprobadores: deps.aprobadores, secreto: deps.secreto, secretoReapertura: deps.secretoReapertura, proveedorCorreo: deps.proveedorCorreo, ahora, registrar });

    if (paso === "revisar") {
      let r: Record<string, any>;
      try { r = await escribir(s.herramienta, s.argumentos); }
      catch (e) {
        if (e instanceof Rechazo) return mal(e.status, e.codigo, e.message);
        throw e;
      }
      if (r.estado === "bloqueada") return { status: 200, body: { estado: "bloqueada", solicitud: s, vista_previa: r.vista_previa ?? null, instruccion: r.instruccion ?? null, mesa_url: r.mesa_url ?? null } };
      if (Array.isArray(r.partes) || typeof r.confirmacion_id !== "string")
        return { status: 200, body: { estado: "no_cabe", solicitud: s, mesa_url: r.mesa_url ?? null, instruccion: "No cabe en una sola aprobación. Hazla por partes desde el chat o en la página del evento, y descarta esta solicitud." } };
      const h = huellaDeConfirmacion(r.confirmacion_id);
      // Lo que se haría hoy ya no es lo que vio el agente: la solicitud vence y el agente vuelve a pedirla.
      if (s.huella && h !== s.huella) {
        const vencida = await decidir("expired", { nota: "Cambió desde que el agente la preparó (otra vista previa)." });
        if (!vencida) return mal(409, "NO_REGISTRADA", "Cambió desde que el agente la preparó, pero la bandeja no la pudo marcar vencida. Vuelve a abrirla.");
        return { status: 200, body: { estado: "cambio", solicitud: vencida, vista_previa: r.vista_previa, mesa_url: r.mesa_url ?? null } };
      }
      return { status: 200, body: { estado: "vista_previa", solicitud: s, vista_previa: r.vista_previa, confirmacion_id: r.confirmacion_id, vence_en: r.vence_en, mesa_url: r.mesa_url ?? null } };
    }

    // aprobar: el confirmacion_id debe ser de esta solicitud (evento, acción y, si la hay, la huella del agente).
    const c = datosDeConfirmacion(b.confirmacion_id);
    if (!c || c.ev !== s.eventoId || c.act !== actoDeHerramienta(s.herramienta, s.argumentos) || (s.huella && c.h !== s.huella))
      return mal(409, "OTRA_VISTA_PREVIA", "Esa vista previa no es de esta solicitud. Vuelve a abrirla.");
    let r: Record<string, any>;
    try {
      // Sin huella del agente (p. ej. el Operador no podía preparar una acción del Administrador), el evento
      // y la acción no bastan: se vuelve a preparar con los argumentos guardados y la vista previa que
      // Jose aprueba debe ser exactamente esa (otra fecha u otros carriers del mismo evento no pasan).
      if (!s.huella) {
        const hoy = await escribir(s.herramienta, s.argumentos);
        if (typeof hoy.confirmacion_id !== "string" || huellaDeConfirmacion(hoy.confirmacion_id) !== c.h)
          return mal(409, "OTRA_VISTA_PREVIA", "Esa vista previa no es la de esta solicitud. Vuelve a abrirla.");
      }
      r = await escribir("confirmar", { confirmacion_id: b.confirmacion_id, frase_ok: FRASE_APROBAR });
    }
    catch (e) {
      // Rechazos antes de escribir (venció la vista previa, otra sesión…): la solicitud sigue pendiente.
      if (e instanceof Rechazo) return mal(e.status, e.codigo, e.message);
      throw e;
    }
    const decision = decisionDeResultado(r.estado);
    log.resultado = r.estado;
    const cerrada = await decidir(decision, { resultado: resumenResultado(r) });
    return { status: 200, body: { estado: decision, resultado: resumenResultado(r), solicitud: cerrada ?? s,
      ...(cerrada ? {} : { aviso: "La acción terminó, pero la bandeja no registró la decisión. Revisa el evento antes de repetir nada." }) } };
  } catch {
    log.error = true;
    return mal(502, "NO_COMPLETADO", "No se pudo completar. Revisa la página del evento antes de repetir nada.");
  } finally {
    registrar(log);
  }
}

/**
 * Transporte de la bandeja: las lecturas y escrituras del MCP (transporteEscritura) más la decisión de
 * la bandeja, que solo se registra aquí, dentro del paso del propietario y en el mismo proceso
 * (`decidir` llama al proxy directo). Por /api/rateware desde fuera esa acción se rechaza.
 */
export function transporteBandeja(mcp: Transporte, decidir: (body: Record<string, unknown>) => Promise<{ status: number; body: any }>): Transporte {
  return async (servicio, body) => {
    if (servicio !== "rateware-api" || body.action !== ACCION_DECIDIR) return mcp(servicio, body);
    try {
      const r = await decidir(body);
      return { status: r.status, body: r.body, headers: {} };
    } catch {
      return { status: 504, body: { code: "SIN_RESPUESTA" }, headers: {} };
    }
  };
}

/** Acción de Rateware que solo usa el paso del propietario; /api/rateware la rechaza si llega de fuera. */
export const ACCION_DECIDIR = "decide_fr8bid_pending_approval";
export function soloDesdeLaBandeja(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as Record<string, unknown>).action === ACCION_DECIDIR;
}

/** Usuario del navegador con el token de Supabase (el mismo que usa /api/rateware). */
export function usuarioSupabase(base: string, anonKey: string, request: typeof fetch = fetch) {
  return async (token: string): Promise<UsuarioWeb | null> => {
    const r = await request(`${base.replace(/\/$/, "")}/auth/v1/user`, { headers: { authorization: `Bearer ${token}`, apikey: anonKey }, redirect: "error", signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (!r.ok) return null;
    const user = await r.json();
    if (typeof user?.id !== "string" || typeof user?.email !== "string") return null;
    const roles = Array.isArray(user.app_metadata?.roles) ? user.app_metadata.roles.filter((x: unknown) => typeof x === "string") : [];
    const org = user.app_metadata?.rateware_organization_id || user.app_metadata?.organization_id;
    return { id: user.id, email: user.email, roles, organizacionId: typeof org === "string" ? org.trim() : null };
  };
}

export type { Solicitud };
