import { z } from "zod";
import type { Transporte } from "../cliente/api.js";
import { HERRAMIENTAS_APROBABLES, LIGA_POR_APROBAR, QUE_HACE, aSolicitud, huellaDeConfirmacion } from "../dominio/aprobaciones.js";
import { esProtegido, mencionaProtegido } from "../dominio/protegidos.js";
import type { Rol } from "../dominio/tipos.js";
import { huella } from "./confirmacion.js";
import { crearEscrituras, herramientasEscritura, puedePrepararAprobable, Rechazo, type ContextoEscrituras } from "./escrituras.js";

const clave = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);
const esquemaSolicitud = z.object({
  herramienta: z.enum(HERRAMIENTAS_APROBABLES),
  argumentos: z.record(z.string(), z.unknown()),
  motivo: z.string().trim().min(1).max(500),
  clave: clave.optional()
}).strict();
const esquemaLista = z.object({ scope: z.enum(["pending", "decided", "all"]).default("pending") }).strict();

export const herramientasAprobaciones = {
  solicitar_aprobacion: { descripcion: "Deja una acción para que el propietario la revise en Por aprobar. No ejecuta la acción. Si tu rol permite prepararla, guarda su vista previa sin el token de confirmación.", schema: esquemaSolicitud },
  por_aprobar: { descripcion: "Lista solicitudes de Por aprobar con estado y motivo, sin argumentos ni tokens de confirmación.", schema: esquemaLista }
};

const rechazar = (codigo: string, mensaje: string, status = 400) => new Rechazo(codigo, mensaje, status);
const codigoRateware = (body: unknown, status: number) => {
  const codigo = (body as { code?: unknown } | null)?.code;
  return typeof codigo === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(codigo) ? codigo : `HTTP_${status}`;
};

/** La sesión y el rol llegan del servidor MCP; cada llamada pasa por el proxy de Fr8Bid. */
export function crearAprobaciones(lectura: Transporte, escritura?: Transporte, ctx?: ContextoEscrituras) {
  const preparar = escritura && ctx ? crearEscrituras(escritura, ctx) : null;
  return async (nombre: keyof typeof herramientasAprobaciones, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (nombre === "por_aprobar") {
      const a = esquemaLista.parse(args);
      const r = await lectura("rateware-api", { action: "list_fr8bid_pending_approvals", scope: a.scope });
      if (r.status < 200 || r.status >= 300) throw rechazar(codigoRateware(r.body, r.status), "No se pudo consultar Por aprobar.", r.status);
      if (!Array.isArray(r.body?.approvals) || typeof r.body?.has_more !== "boolean") throw rechazar("RESPUESTA_INVALIDA", "Rateware devolvió una lista inválida.", 502);
      return { solicitudes: r.body.approvals.filter((fila: unknown) => !mencionaProtegido(fila)).map(aSolicitud).filter((s: unknown) => s !== null).map((s: any) => ({
        id: s.id, evento: s.evento, que_hace: s.queHace, motivo: s.motivo,
        estado: s.estado, vence: s.vence, pidio: s.pidio
      })), has_more: r.body.has_more };
    }
    if (nombre !== "solicitar_aprobacion" || !preparar || !escritura || !ctx || ctx.rol === "viewer") throw rechazar("SIN_PERMISO", "Tu rol no puede solicitar aprobaciones.", 403);
    const entrada = esquemaSolicitud.safeParse(args);
    if (!entrada.success) throw rechazar("ARGUMENTOS", "Corrige la herramienta, sus argumentos, el motivo o la clave.");
    const { herramienta, motivo } = entrada.data;
    const analisis = herramientasEscritura[herramienta].schema.safeParse(entrada.data.argumentos);
    if (!analisis.success) throw rechazar("ARGUMENTOS", "Los argumentos de la acción no son válidos.");
    const argumentos = analisis.data as Record<string, unknown>;
    const eventId = String(argumentos.event_id);
    if (esProtegido(eventId) || mencionaProtegido(argumentos)) throw rechazar("EVENTO_PROTEGIDO", "Evento protegido.", 404);

    let preview: Record<string, unknown> | null = null;
    let previewHash: string | null = null;
    const puedePreparar = puedePrepararAprobable(ctx.rol as Rol, herramienta, argumentos);
    if (puedePreparar) {
      const preparada = await preparar(herramienta, argumentos);
      if (preparada.estado === "bloqueada") return { estado: "rechazada", escrito: false, codigo: "BLOQUEADA", bloqueos: preparada.blocking, instruccion: preparada.instruccion };
      if (preparada.partes) throw rechazar("DEMASIADO_GRANDE", "La vista previa tiene varias partes; acota la selección.", 413);
      if (preparada.estado !== "vista_previa" || !preparada.vista_previa || typeof preparada.vista_previa !== "object" || Array.isArray(preparada.vista_previa))
        throw rechazar("VISTA_INVALIDA", "No se pudo preparar una vista previa válida.", 502);
      preview = preparada.vista_previa;
      previewHash = huellaDeConfirmacion(preparada.confirmacion_id);
      if (!previewHash) throw rechazar("HUELLA_INVALIDA", "No se pudo comprobar la huella de la vista previa.", 502);
      const jsonPreview = JSON.stringify(preview);
      if (jsonPreview.includes(preparada.confirmacion_id) || /"confirmacion_id"\s*:/.test(jsonPreview))
        throw rechazar("VISTA_INVALIDA", "La vista previa contiene un token de confirmación.", 502);
      if (Buffer.byteLength(jsonPreview, "utf8") > 60 * 1024) throw rechazar("DEMASIADO_GRANDE", "La vista previa excede el límite; acota la selección.", 413);
    }
    const requestKey = entrada.data.clave ?? huella([ctx.userId, herramienta, argumentos, motivo]).slice(0, 40);
    const r = await escritura("rateware-api", { action: "create_fr8bid_pending_approval", event_id: eventId,
      tool: herramienta, args: argumentos, reason: motivo, request_key: requestKey,
      preview, ...(previewHash ? { preview_hash: previewHash } : {}), client: ctx.clientId });
    const incierta = (codigo: string) => ({ estado: "incierta", escrito: null, codigo, request_key: requestKey,
      instruccion: "No se sabe si quedó en Por aprobar. Consulta por_aprobar o repite la misma solicitud con esta clave: no se duplica." });
    if (r.status >= 400 && r.status < 500) throw rechazar(codigoRateware(r.body, r.status), "No se pudo dejar la solicitud en Por aprobar.", r.status);
    if (r.status >= 500 || r.body?.incierta === true) return incierta(codigoRateware(r.body, r.status));
    if (r.status < 200 || r.status >= 300) throw rechazar(codigoRateware(r.body, r.status), "No se pudo dejar la solicitud en Por aprobar.", r.status);
    const approval = r.body?.approval;
    if (typeof approval?.id !== "string" || !approval.id || typeof approval.expires_at !== "string" || !approval.expires_at || typeof r.body?.already !== "boolean")
      return incierta("RESPUESTA_INVALIDA");
    return { estado: "solicitada", escrito: true, id: approval.id, ya_existia: r.body.already,
      vence_en: approval.expires_at, liga: LIGA_POR_APROBAR, que_hace: QUE_HACE[herramienta],
      ...(!puedePreparar ? { vista_previa: null, aviso: "Tu rol no permite preparar esta acción; el propietario la revisará sin vista previa." } : {}),
      instruccion: "Nada se ejecutó. El propietario la revisa y la aprueba o descarta en Fr8Bid, en Por aprobar." };
  };
}
