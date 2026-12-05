import { beforeEach, describe, expect, it, vi } from "vitest";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { crearAprobaciones } from "../src/mcp/aprobaciones";
import { HERRAMIENTAS_APROBABLES } from "../src/dominio/aprobaciones";
import { EVENTOS_PROTEGIDOS } from "../src/dominio/protegidos";
import { crearServidor } from "../src/mcp/servidor";
import { ESCRITURAS_MCP } from "../src/mcp/transporte";
import { ESCRITURAS, LECTURAS, manejar } from "../src/servidor/proxy";
import type { Transporte } from "../src/cliente/api";
import type { ContextoEscrituras } from "../src/mcp/escrituras";

const sim = vi.hoisted(() => ({ resultado: null as any, preparaciones: [] as { nombre: string; args: Record<string, unknown> }[] }));
vi.mock("../src/mcp/escrituras", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/mcp/escrituras")>();
  return { ...original, crearEscrituras: () => async (nombre: string, args: Record<string, unknown>) => {
    sim.preparaciones.push({ nombre, args });
    return sim.resultado;
  } };
});

const EVENTO = "11111111-1111-4111-8111-111111111111";
const TOKEN = `cabecera.${Buffer.from(JSON.stringify({ h: "a".repeat(64) })).toString("base64url")}.firma`;
const contexto = (rol: "operator" | "admin" = "operator"): ContextoEscrituras => ({
  userId: "operador", clientId: "cliente-1", rol, secreto: new TextEncoder().encode("secreto-sintetico-de-pruebas-0123456789"), registrar: () => {}
});
const entrada = (herramienta: (typeof HERRAMIENTAS_APROBABLES)[number] = "preparar_intentos", argumentos: Record<string, unknown> = { event_id: EVENTO }) =>
  ({ herramienta, argumentos, motivo: "Debe revisarlo Jose" });

function entorno(rol: "operator" | "admin" = "operator", respuesta?: { status: number; body: any }) {
  const lecturas: Record<string, unknown>[] = [];
  const escrituras: Record<string, unknown>[] = [];
  const lectura: Transporte = async (_servicio, body) => {
    lecturas.push(body);
    return { status: 200, headers: {}, body: { approvals: [], has_more: false } };
  };
  const escritura: Transporte = async (_servicio, body) => {
    escrituras.push(body);
    return { status: respuesta?.status ?? 200, headers: {}, body: respuesta?.body ?? { approval: { id: "sol-1", expires_at: "2026-12-06T00:00:00Z" }, already: false } };
  };
  return { ejecutar: crearAprobaciones(lectura, escritura, contexto(rol)), lecturas, escrituras, lectura, escritura };
}

beforeEach(() => {
  sim.resultado = { estado: "vista_previa", vista_previa: { canal: "correo", destinatarios: ["B"] }, confirmacion_id: TOKEN };
  sim.preparaciones.length = 0;
});

describe("MCP Por aprobar", () => {
  it("Operador guarda vista y huella de preparar_intentos sin guardar ni devolver el token", async () => {
    const x = entorno();
    const r = await x.ejecutar("solicitar_aprobacion", entrada());
    expect(r).toMatchObject({ estado: "solicitada", escrito: true, id: "sol-1", ya_existia: false });
    expect(x.escrituras[0]).toMatchObject({ action: "create_fr8bid_pending_approval", event_id: EVENTO,
      tool: "preparar_intentos", args: { event_id: EVENTO }, preview: sim.resultado.vista_previa,
      preview_hash: "a".repeat(64), client: "cliente-1" });
    expect(JSON.stringify([x.escrituras, r])).not.toContain(TOKEN);
    expect(sim.preparaciones).toHaveLength(1);
  });

  it("Operador deja preparar_revision de Administrador sin vista previa", async () => {
    const x = entorno();
    const r = await x.ejecutar("solicitar_aprobacion", entrada("preparar_revision", { event_id: EVENTO, carrier_id: EVENTO }));
    expect(sim.preparaciones).toEqual([]);
    expect(x.escrituras[0]).toMatchObject({ preview: null, tool: "preparar_revision" });
    expect(x.escrituras[0]).not.toHaveProperty("preview_hash");
    expect(r).toMatchObject({ estado: "solicitada", vista_previa: null });
  });

  it("bloqueada no deja solicitud", async () => {
    sim.resultado = { estado: "bloqueada", blocking: ["CON_ADJUDICACIONES"], instruccion: "Revisar adjudicaciones" };
    const x = entorno();
    expect(await x.ejecutar("solicitar_aprobacion", entrada())).toMatchObject({ estado: "rechazada", codigo: "BLOQUEADA", bloqueos: ["CON_ADJUDICACIONES"] });
    expect(x.escrituras).toEqual([]);
  });

  it("argumentos inválidos y eventos protegidos no escriben", async () => {
    const x = entorno();
    await expect(x.ejecutar("solicitar_aprobacion", entrada("preparar_intentos", { event_id: EVENTO, extra: true }))).rejects.toMatchObject({ codigo: "ARGUMENTOS" });
    await expect(x.ejecutar("solicitar_aprobacion", entrada("preparar_intentos", { event_id: [...EVENTOS_PROTEGIDOS][0] }))).rejects.toMatchObject({ codigo: "EVENTO_PROTEGIDO" });
    expect(x.escrituras).toEqual([]);
    expect(sim.preparaciones).toEqual([]);
  });

  it("misma solicitud da la misma request_key; clave explícita prevalece", async () => {
    const x = entorno();
    await x.ejecutar("solicitar_aprobacion", entrada());
    await x.ejecutar("solicitar_aprobacion", entrada());
    expect(x.escrituras[0].request_key).toMatch(/^[a-f0-9]{40}$/);
    expect(x.escrituras[1].request_key).toBe(x.escrituras[0].request_key);
    await x.ejecutar("solicitar_aprobacion", { ...entrada(), clave: "clave_123" });
    expect(x.escrituras[2].request_key).toBe("clave_123");
  });

  it("504 incierto conserva la clave al repetir y la expone como error por HTTP MCP", async () => {
    const x = entorno("operator", { status: 504, body: { code: "SIN_RESPUESTA", incierta: true } });
    const primera = await x.ejecutar("solicitar_aprobacion", entrada());
    const segunda = await x.ejecutar("solicitar_aprobacion", entrada());
    const esperado = { estado: "incierta", escrito: null, codigo: "SIN_RESPUESTA",
      request_key: x.escrituras[0].request_key,
      instruccion: "No se sabe si quedó en Por aprobar. Consulta por_aprobar o repite la misma solicitud con esta clave: no se duplica." };
    expect(primera).toEqual(esperado);
    expect(segunda).toEqual(esperado);
    expect(x.escrituras[1].request_key).toBe(x.escrituras[0].request_key);

    const ctx = contexto();
    const servidor = crearServidor(x.lectura, "operator", undefined, { t: x.escritura,
      userId: ctx.userId, clientId: ctx.clientId, secreto: ctx.secreto, registrar: ctx.registrar });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transport);
    try {
      const response = await transport.handleRequest(new Request("https://fr8bid.test/api/mcp", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "solicitar_aprobacion", arguments: entrada() } })
      }));
      const result = (await response.json()).result;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual(esperado);
      expect(x.escrituras[2].request_key).toBe(esperado.request_key);
    } finally { await servidor.close(); }
  });

  it.each([
    [503, { code: "SERVICIO_NO_DISPONIBLE" }, "SERVICIO_NO_DISPONIBLE"],
    [200, { code: "SIN_RESPUESTA", incierta: true }, "SIN_RESPUESTA"],
    [200, {}, "RESPUESTA_INVALIDA"],
    [200, { approval: { id: "sol-1", expires_at: "2026-12-06T00:00:00Z" } }, "RESPUESTA_INVALIDA"],
    [200, { approval: { id: "sol-1" }, already: false }, "RESPUESTA_INVALIDA"],
    [200, { approval: { expires_at: "2026-12-06T00:00:00Z" }, already: false }, "RESPUESTA_INVALIDA"]
  ])("respuesta %i con recibo no confirmado devuelve incierta", async (status, body, codigo) => {
    const x = entorno("operator", { status, body });
    const r = await x.ejecutar("solicitar_aprobacion", entrada());
    expect(r).toEqual({ estado: "incierta", escrito: null, codigo, request_key: x.escrituras[0].request_key,
      instruccion: "No se sabe si quedó en Por aprobar. Consulta por_aprobar o repite la misma solicitud con esta clave: no se duplica." });
  });

  it("409 CLAVE_REUTILIZADA sigue siendo rechazo", async () => {
    const x = entorno("operator", { status: 409, body: { code: "CLAVE_REUTILIZADA" } });
    await expect(x.ejecutar("solicitar_aprobacion", entrada())).rejects.toMatchObject({ codigo: "CLAVE_REUTILIZADA", status: 409 });
  });

  it("una vista en partes se rechaza y no escribe", async () => {
    sim.resultado = { estado: "vista_previa", partes: [{ confirmacion_id: TOKEN }] };
    const x = entorno();
    await expect(x.ejecutar("solicitar_aprobacion", entrada())).rejects.toMatchObject({ codigo: "DEMASIADO_GRANDE" });
    expect(x.escrituras).toEqual([]);
  });

  it("viewer ve por_aprobar pero no solicitar_aprobacion", async () => {
    const t: Transporte = async () => ({ status: 200, headers: {}, body: { approvals: [], has_more: false } });
    const servidor = crearServidor(t, "viewer");
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transport);
    try {
      const response = await transport.handleRequest(new Request("https://fr8bid.test/api/mcp", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      }));
      const tools = (await response.json()).result.tools as { name: string }[];
      expect(tools.some(t => t.name === "por_aprobar")).toBe(true);
      expect(tools.some(t => t.name === "solicitar_aprobacion")).toBe(false);
    } finally { await servidor.close(); }
  });

  it("proxy clasifica lectura y escrituras; decide queda fuera del MCP", async () => {
    expect(LECTURAS["rateware-api"].has("list_fr8bid_pending_approvals")).toBe(true);
    expect(ESCRITURAS["rateware-api"].has("create_fr8bid_pending_approval")).toBe(true);
    expect(ESCRITURAS["rateware-api"].has("decide_fr8bid_pending_approval")).toBe(true);
    expect(ESCRITURAS_MCP.has("create_fr8bid_pending_approval")).toBe(true);
    expect(ESCRITURAS_MCP.has("decide_fr8bid_pending_approval")).toBe(false);
    const enviar = vi.fn(async () => ({ status: 200, headers: {}, body: { approvals: [], has_more: false } }));
    expect((await manejar("rateware-api", { action: "list_fr8bid_pending_approvals", scope: "pending" }, "Bearer prueba", { enviar, permitirEscrituras: false })).status).toBe(200);
    for (const action of ["create_fr8bid_pending_approval", "decide_fr8bid_pending_approval"]) {
      expect((await manejar("rateware-api", { action }, "Bearer prueba", { enviar, permitirEscrituras: false })).status).toBe(423);
    }
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it("por_aprobar mapea filas y omite argumentos y eventos protegidos", async () => {
    const fila = { id: "sol-1", rfx_event_id: EVENTO, event_name: "Licitación", event_rfx_id: "RFx-1",
      tool: "preparar_intentos", args: { event_id: EVENTO, participacion_ids: ["secreto"] }, reason: "Revisar",
      requested_by: "operador", status: "pending", effective_status: "pending", version: 1, expires_at: "2026-12-06T00:00:00Z" };
    const lectura: Transporte = async () => ({ status: 200, headers: {}, body: { approvals: [fila, { ...fila, id: "sol-2", rfx_event_id: [...EVENTOS_PROTEGIDOS][0] }], has_more: true } });
    expect(await crearAprobaciones(lectura)("por_aprobar", {})).toEqual({ solicitudes: [{
      id: "sol-1", evento: "Licitación", que_hace: "Dejar en la Cola de Rateware el siguiente intento por correo",
      motivo: "Revisar", estado: "pending", vence: "2026-12-06T00:00:00Z", pidio: "operador"
    }], has_more: true });
  });
});
