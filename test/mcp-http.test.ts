import { describe, expect, it, vi } from "vitest";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { crearServidor } from "../src/mcp/servidor";
import { INSTRUCCIONES } from "../src/mcp/instrucciones";
import { transporteApi } from "../src/mcp/transporte";

describe("contrato HTTP MCP", () => {
  it.each(["confirmar", "confirmar_creacion_evento"])("rechaza %s antes de cualquier escritura", async (nombre) => {
    const t = vi.fn(async () => ({ status: 200, headers: {}, body: {} }));
    const servidor = crearServidor(t, "admin", undefined, {
      t, userId: "propietario", clientId: "oauth-agente", email: "sales@heymarksman.com",
      secreto: new TextEncoder().encode("secret-sintetico-para-pruebas-0123456789")
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transport);
    try {
      const response = await transport.handleRequest(new Request("https://fr8bid.test/api/mcp", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: nombre, arguments: { confirmacion_id: "x".repeat(30), frase_ok: "sí" } } })
      }));
      const { result } = await response.json();
      expect(result).toMatchObject({ isError: true, structuredContent: { codigo: "APROBACION_EN_FR8BID", escrito: false } });
      expect(t).not.toHaveBeenCalled();
    } finally { await servidor.close(); }
  });
  it("resume las reglas de Procurement en las instrucciones", () => {
    expect(INSTRUCCIONES.length).toBeLessThanOrEqual(1500);
    expect(INSTRUCCIONES).toContain("frase_ok");
    expect(INSTRUCCIONES).toMatch(/El MCP no confirma escrituras/);
    expect(INSTRUCCIONES).toMatch(/solicitar_aprobacion: Jose revisa y aprueba cada fila/);
    expect(INSTRUCCIONES).toMatch(/No crees solicitudes que nadie pidió; en la rutina programada solo lees/);
    expect(INSTRUCCIONES).toMatch(/buscar_contacto puede guardar candidatos gratis/);
    expect(INSTRUCCIONES).toContain("HDships");
    expect(INSTRUCCIONES).toContain("RFx-1021-PRIMAPro");
    expect(INSTRUCCIONES).toContain("página del evento en Fr8Bid");
    expect(INSTRUCCIONES).toContain("Revisado");
  });

  async function rpc(method: string, params?: object) {
    const servidor = crearServidor(async (_servicio, body) => ({
      status:200, headers:{}, body:body.action === "list_carrier_tariff_candidates"
        ? {rows:[],has_more:false,next_cursor:null} : {rows:[]},
    }), "viewer");
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transport);
    try {
      const r = await transport.handleRequest(new Request("https://fr8bid.test/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
      return { status: r.status, body: await r.json() };
    } finally { await servidor.close(); }
  }
  it("incluye las instrucciones del servidor al inicializar", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.status).toBe(200);
    const instrucciones = init.body.result.instructions;
    expect(instrucciones).toBe(INSTRUCCIONES);
    expect(instrucciones.length).toBeLessThanOrEqual(1500);
    for (const regla of ["frase_ok", "HDships", "RFx-1021-PRIMAPro", "página del evento en Fr8Bid"]) {
      expect(instrucciones).toContain(regla);
    }
  });

  it("negocia y publica únicamente las herramientas de lectura", async () => {
    const init = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe("fr8bid-mcp-server");
    const lista = await rpc("tools/list");
    expect(lista.body.result.tools).toHaveLength(18);
    expect(lista.body.result.tools.some((t: {name:string}) => t.name === "por_aprobar")).toBe(true);
    expect(lista.body.result.tools.find((t: {name:string}) => t.name === "consultar_tarifario").annotations.readOnlyHint).toBe(true);
    const tarifas = await rpc("tools/call", {name:"consultar_tarifario", arguments:{
      origen:{ciudad:"Nuevo Laredo",estado:"Tamaulipas",pais:"MX"}, destino:"Monterrey, NL, MX", equipo:"Reefer",
    }});
    expect(tarifas.body.result.structuredContent).toMatchObject({tarifas:[],completa:true,solo_lectura:true});
    expect(lista.body.result.tools.every((t: any) => t.annotations.readOnlyHint)).toBe(true);
    const r = await rpc("tools/call", { name: "eventos", arguments: {} });
    expect(r.body.result.structuredContent.eventos).toEqual([]);
    const escritura = await rpc("tools/call", { name: "confirmar", arguments: {} });
    expect(escritura.body.error || escritura.body.result?.isError).toBeTruthy();
  });
  it("solo llama al /api de Fr8Bid, sin redirecciones ni reintentos", async () => {
    const llamadas: { url: string; options?: RequestInit }[] = [];
    const t = transporteApi("https://fr8bid.test/api/mcp", "synthetic", async (url, options) => { llamadas.push({ url: String(url), options }); return new Response('{"rows":[]}', { status: 200 }); });
    await t("rateware-api", { action: "list_rfx_events" });
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].url).toBe("https://fr8bid.test/api/rateware");
    expect(llamadas[0].options?.redirect).toBe("error");
    await expect(t("rateware-api", { action: "send_outreach_messages" })).rejects.toThrow();
    expect(llamadas).toHaveLength(1);
  });
});
