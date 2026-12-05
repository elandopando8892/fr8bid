// Bandeja «Por aprobar» (P3, 5-dic-2026): la página revisa, aprueba o descarta lo que dejó un agente,
// en la sesión del propietario. Nada se escribe sin el confirmar de las escrituras del MCP.
import { describe, expect, it, vi } from "vitest";
import { actoDeHerramienta, aSolicitud, datosDeConfirmacion, decisionDeResultado, huellaDeConfirmacion, resumenResultado } from "../src/dominio/aprobaciones";
import { porAprobar, soloDesdeLaBandeja, transporteBandeja, type DepsPorAprobar } from "../src/servidor/porAprobar";
import { Rechazo } from "../src/mcp/escrituras";
import { MENU, buscar, entradasDeNavegacion } from "../src/ui/navegacion";

const ID = "44444444-4444-4444-8444-444444444444";
const EV = "33333333-3333-4333-8333-333333333333";
const HDSHIPS = "5894a5f1-f523-40b1-963e-445ab780b5f9";
const H = "a".repeat(64);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (p: Record<string, unknown>) => `${b64({ alg: "HS256" })}.${b64(p)}.firma`;
const fila = (x: Record<string, unknown> = {}) => ({
  id: ID, rfx_event_id: EV, tool: "preparar_intentos", args: { event_id: EV }, reason: "3 sin respuesta", preview: { carriers: 3 },
  preview_hash: H, requested_by: "agentes@heymarksman.com", status: "pending", effective_status: "pending", version: 1,
  expires_at: "2026-12-08T12:00:00Z", created_at: "2026-12-05T12:00:00Z", event_name: "O-I", event_rfx_id: "RFx09302601", ...x
});

function montar(opciones: { decide?: (b: Record<string, unknown>) => Record<string, unknown>; fila?: Record<string, unknown> | null; usuario?: Partial<{ id: string; email: string; roles: string[] }> | null; escribir?: (n: string, a: Record<string, unknown>) => Promise<Record<string, any>> } = {}) {
  const llamadas: Record<string, unknown>[] = [];
  const escribir = vi.fn(opciones.escribir ?? (async () => ({ estado: "vista_previa", vista_previa: { carriers: 3 }, confirmacion_id: token({ act: "intentos", ev: EV, h: H }), vence_en: "x" })));
  const ctx: Record<string, unknown>[] = [];
  const deps: DepsPorAprobar = {
    usuario: async () => opciones.usuario === null ? null : { id: "u-jose", email: "Sales@HeyMarksman.com", roles: ["admin"], organizacionId: "org", ...opciones.usuario },
    transporte: () => async (_s, body) => {
      llamadas.push(body);
      if (body.action === "list_fr8bid_pending_approvals") return { status: 200, body: { approvals: opciones.fila === null ? [] : [fila(opciones.fila)], has_more: false }, headers: {} };
      if (body.action === "decide_fr8bid_pending_approval") return { status: 200, body: opciones.decide ? opciones.decide(body) : { approval: fila({ status: body.decision, effective_status: body.decision, version: 2 }) }, headers: {} };
      return { status: 500, body: {}, headers: {} };
    },
    aprobadores: ["sales@heymarksman.com"],
    secreto: new Uint8Array(32),
    registrar: () => {},
    escrituras: ((_t: unknown, c: Record<string, unknown>) => { ctx.push(c); return escribir; }) as any
  };
  return { deps, llamadas, escribir, ctx };
}
const AUT = "Bearer abc.def.ghi";

describe("dominio de la bandeja", () => {
  it("lee huella, acto y evento del confirmacion_id y mapea las decisiones sin dar por aprobado lo dudoso", () => {
    const t = token({ act: "invitacion_envio", ev: EV, h: H });
    expect(huellaDeConfirmacion(t)).toBe(H);
    expect(datosDeConfirmacion(t)).toEqual({ act: "invitacion_envio", ev: EV, h: H });
    expect(huellaDeConfirmacion("no.es.token")).toBeNull();
    expect(actoDeHerramienta("preparar_invitacion", { fase: "envio" })).toBe("invitacion_envio");
    expect(actoDeHerramienta("preparar_captura", {})).toBe("captura");
    expect(decisionDeResultado("aplicada")).toBe("approved");
    expect(decisionDeResultado("rechazada")).toBe("failed");
    expect(["incierta", "parcial", undefined].map(decisionDeResultado)).toEqual(["uncertain", "uncertain", "uncertain"]);
    expect(aSolicitud(fila({ tool: "award_rfx_lane_vendor" }))).toBeNull();
    expect(aSolicitud(fila({ effective_status: "expired" }))?.estado).toBe("expired");
    expect(resumenResultado({ estado: "aplicada", confirmacion_id: "x", cuerpos: [] })).toEqual({ estado: "aplicada" });
  });

  it("la bandeja vive en Eventos, junto a Respuestas, y se encuentra en la búsqueda", () => {
    const eventos = MENU.flatMap((g) => g.modulos).find((m) => m.etiqueta === "Eventos")!;
    expect(eventos.secciones?.map((s) => s.a)).toContain("/por-aprobar");
    expect(buscar("aprobar", entradasDeNavegacion()).some((b) => b.a === "/por-aprobar")).toBe(true);
  });
});

describe("porAprobar en la sesión del propietario", () => {
  it("solo el propietario con sesión y rol de Administrador", async () => {
    expect((await porAprobar({ paso: "revisar", id: ID }, undefined, montar().deps)).status).toBe(401);
    expect((await porAprobar({ paso: "revisar", id: ID }, AUT, montar({ usuario: null }).deps)).status).toBe(401);
    expect((await porAprobar({ paso: "revisar", id: ID }, AUT, montar({ usuario: { email: "agentes@heymarksman.com" } }).deps)).body.codigo).toBe("SOLO_PROPIETARIO");
    expect((await porAprobar({ paso: "revisar", id: ID }, AUT, montar({ usuario: { roles: ["operator"] } }).deps)).body.codigo).toBe("SOLO_PROPIETARIO");
  });

  it("revisar vuelve a preparar en la sesión web y no escribe", async () => {
    const m = montar();
    const r = await porAprobar({ paso: "revisar", id: ID }, AUT, m.deps);
    expect(r.body.estado).toBe("vista_previa");
    expect(m.escribir).toHaveBeenCalledWith("preparar_intentos", { event_id: EV });
    expect(m.ctx[0]).toMatchObject({ userId: "u-jose", clientId: "fr8bid-web-por-aprobar", rol: "admin", email: "sales@heymarksman.com" });
    expect(m.llamadas.map((b) => b.action)).toEqual(["list_fr8bid_pending_approvals"]);
  });

  it("si hoy se haría otra cosa que lo que vio el agente, la solicitud vence", async () => {
    const m = montar({ escribir: async () => ({ estado: "vista_previa", vista_previa: { carriers: 4 }, confirmacion_id: token({ act: "intentos", ev: EV, h: "b".repeat(64) }) }) });
    const r = await porAprobar({ paso: "revisar", id: ID }, AUT, m.deps);
    expect(r.body.estado).toBe("cambio");
    expect(r.body.confirmacion_id).toBeUndefined();
    expect(m.llamadas.at(-1)).toMatchObject({ action: "decide_fr8bid_pending_approval", decision: "expired", expected_version: 1 });
  });

  it("aprobar confirma la vista previa de esta solicitud con un «sí» explícito y registra el resultado", async () => {
    const m = montar({ escribir: async (n) => n === "confirmar" ? { estado: "aplicada", accion: "intentos", confirmacion_id: "no-se-guarda" } : {} });
    const t = token({ act: "intentos", ev: EV, h: H });
    const r = await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: t }, AUT, m.deps);
    expect(r.body.estado).toBe("approved");
    expect(m.escribir).toHaveBeenCalledWith("confirmar", { confirmacion_id: t, frase_ok: "confirmo" });
    const decision = m.llamadas.at(-1)!;
    expect(decision).toMatchObject({ action: "decide_fr8bid_pending_approval", decision: "approved", expected_version: 1, result: { estado: "aplicada", accion: "intentos" } });
    expect(JSON.stringify(decision)).not.toContain("no-se-guarda");
  });

  it("aprobar rechaza una vista previa de otra solicitud, otra versión o una ya decidida, sin confirmar", async () => {
    for (const [cuerpo, opciones, codigo] of [
      [{ confirmacion_id: token({ act: "captura", ev: EV, h: H }) }, {}, "OTRA_VISTA_PREVIA"],
      [{ confirmacion_id: token({ act: "intentos", ev: ID, h: H }) }, {}, "OTRA_VISTA_PREVIA"],
      [{ confirmacion_id: token({ act: "intentos", ev: EV, h: "c".repeat(64) }) }, {}, "OTRA_VISTA_PREVIA"],
      [{ confirmacion_id: token({ act: "intentos", ev: EV, h: H }), version: 2 }, {}, "CAMBIO"],
      [{ confirmacion_id: token({ act: "intentos", ev: EV, h: H }) }, { fila: { status: "approved", effective_status: "approved" } }, "YA_DECIDIDA"],
      [{ confirmacion_id: token({ act: "intentos", ev: EV, h: H }) }, { fila: { effective_status: "expired" } }, "YA_DECIDIDA"]
    ] as const) {
      const m = montar(opciones as any);
      const r = await porAprobar({ paso: "aprobar", id: ID, version: 1, ...cuerpo }, AUT, m.deps);
      expect(r.body.codigo).toBe(codigo);
      expect(m.escribir).not.toHaveBeenCalled();
    }
  });

  it("un rechazo antes de escribir deja la solicitud pendiente; lo dudoso queda «sin confirmar»", async () => {
    const t = token({ act: "intentos", ev: EV, h: H });
    const vencida = montar({ escribir: async () => { throw new Rechazo("CONFIRMACION_INVALIDA", "venció", 400); } });
    expect((await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: t }, AUT, vencida.deps)).body.codigo).toBe("CONFIRMACION_INVALIDA");
    expect(vencida.llamadas.some((b) => b.action === "decide_fr8bid_pending_approval")).toBe(false);
    const dudosa = montar({ escribir: async () => ({ estado: "incierta" }) });
    expect((await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: t }, AUT, dudosa.deps)).body.estado).toBe("uncertain");
  });

  it("descartar cierra sin preparar ni confirmar; HDships y argumentos extra no pasan", async () => {
    const m = montar();
    const r = await porAprobar({ paso: "descartar", id: ID, version: 1, nota: "No ahora" }, AUT, m.deps);
    expect(r.body.estado).toBe("descartada");
    expect(m.escribir).not.toHaveBeenCalled();
    expect(m.llamadas.at(-1)).toMatchObject({ decision: "rejected", note: "No ahora" });
    expect((await porAprobar({ paso: "revisar", id: ID }, AUT, montar({ fila: { rfx_event_id: HDSHIPS, args: { event_id: HDSHIPS } } }).deps)).status).toBe(404);
    expect((await porAprobar({ paso: "revisar", id: ID, extra: 1 }, AUT, montar().deps)).status).toBe(400);
    expect((await porAprobar({ paso: "adjudicar", id: ID }, AUT, montar().deps)).status).toBe(400);
  });

  it("sin huella del agente, aprobar vuelve a preparar con lo guardado y no acepta la vista previa de otra fecha", async () => {
    const guardada = token({ act: "cambio_evento", ev: EV, h: "d".repeat(64) });
    const otraFecha = token({ act: "cambio_evento", ev: EV, h: "e".repeat(64) });
    const sinHuella = { tool: "preparar_cambio_evento", args: { event_id: EV, nuevo_plazo: "2026-12-20" }, preview_hash: null };
    const preparar = async (n: string) => n === "confirmar" ? { estado: "aplicada" } : { estado: "vista_previa", confirmacion_id: guardada };
    const mala = montar({ fila: sinHuella, escribir: preparar });
    expect((await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: otraFecha }, AUT, mala.deps)).body.codigo).toBe("OTRA_VISTA_PREVIA");
    expect(mala.escribir).not.toHaveBeenCalledWith("confirmar", expect.anything());
    const buena = montar({ fila: sinHuella, escribir: preparar });
    expect((await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: guardada }, AUT, buena.deps)).body.estado).toBe("approved");
    expect(buena.escribir).toHaveBeenCalledWith("preparar_cambio_evento", { event_id: EV, nuevo_plazo: "2026-12-20" });
  });
});

describe("registro de la decisión", () => {
  it("un 200 que no trae esta solicitud en el estado pedido no cuenta como registrado", async () => {
    const t = token({ act: "intentos", ev: EV, h: H });
    for (const decide of [() => ({ approval: fila({ status: "pending", effective_status: "pending", version: 2 }) }), () => ({ approval: fila({ id: EV, status: "approved", effective_status: "approved", version: 2 }) }), () => ({})]) {
      const m = montar({ decide, escribir: async (n) => n === "confirmar" ? { estado: "aplicada" } : {} });
      const r = await porAprobar({ paso: "aprobar", id: ID, version: 1, confirmacion_id: t }, AUT, m.deps);
      expect(r.body.aviso).toMatch(/no registró/);
    }
  });

  it("si no se pudo marcar vencida, no dice que venció", async () => {
    const m = montar({ decide: () => ({}), escribir: async () => ({ estado: "vista_previa", vista_previa: {}, confirmacion_id: token({ act: "intentos", ev: EV, h: "b".repeat(64) }) }) });
    const r = await porAprobar({ paso: "revisar", id: ID }, AUT, m.deps);
    expect(r.body.codigo).toBe("NO_REGISTRADA");
  });
});

describe("transporte de la bandeja", () => {
  it("la decisión va al proxy dentro del paso; lo demás, por el transporte del MCP", async () => {
    const mcp = vi.fn(async () => ({ status: 200, body: { approvals: [] }, headers: {} }));
    const decidir = vi.fn(async () => ({ status: 200, body: { approval: {} } }));
    const t = transporteBandeja(mcp, decidir);
    expect((await t("rateware-api", { action: "decide_fr8bid_pending_approval", id: ID })).status).toBe(200);
    expect(decidir).toHaveBeenCalledWith({ action: "decide_fr8bid_pending_approval", id: ID });
    await t("rateware-api", { action: "list_fr8bid_pending_approvals" });
    expect(mcp).toHaveBeenCalledTimes(1);
    expect((await transporteBandeja(mcp, async () => { throw new Error("red"); })("rateware-api", { action: "decide_fr8bid_pending_approval" })).status).toBe(504);
    expect(soloDesdeLaBandeja({ action: "decide_fr8bid_pending_approval" })).toBe(true);
    expect(soloDesdeLaBandeja({ action: "list_fr8bid_pending_approvals" })).toBe(false);
  });

  it("el resumen de un envío parcial conserva qué no salió y cabe en los 8 KB de Rateware", () => {
    const omisiones = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, motivo: "rebotó ".repeat(80) }));
    const r = resumenResultado({ estado: "parcial", envio: { enviados: 5, fallidos: 30 }, omisiones, pasos: [{ mucho: "x".repeat(20000) }] });
    expect(r).toMatchObject({ estado: "parcial", envio: { enviados: 5, fallidos: 30 }, omisiones_mas: 10 });
    expect((r.omisiones as unknown[]).length).toBe(20);
    expect(new TextEncoder().encode(JSON.stringify(r)).length).toBeLessThanOrEqual(7000);
    expect(r).not.toHaveProperty("pasos");
  });
});

describe("/api/rateware", () => {
  it("rechaza la decisión de la bandeja si no llega por el paso del propietario, sin llamar a Rateware", async () => {
    const { default: handler } = await import("../api/rateware");
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    const upstream = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", upstream);
    try {
      const res: any = { code: 0, body: null, headers: {} };
      res.status = (c: number) => ((res.code = c), res);
      res.json = (b: unknown) => ((res.body = b), res);
      res.setHeader = (k: string, v: string) => (res.headers[k] = v);
      await handler({ method: "POST", query: {}, headers: { authorization: "Bearer x" }, body: { action: "decide_fr8bid_pending_approval", id: ID, decision: "approved", expected_version: 1 } } as any, res);
      expect(res.code).toBe(403);
      expect(res.body.code).toBe("SOLO_POR_APROBAR");
      expect(upstream).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
