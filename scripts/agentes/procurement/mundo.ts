import { createServer, type Server } from "node:http";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { crearServidor } from "../../../src/mcp/servidor.js";
import { crearSimulado, ORG, sembrarDemoAmplia } from "../../../src/simulado/semilla.js";
import { transporteSimulado } from "../../../src/cliente/api.js";
import { EVENTOS_PROTEGIDOS } from "../../../src/dominio/protegidos.js";
import type { RatewareSimulado } from "../../../src/simulado/rateware.js";
import type { Accion, Contexto, Llamada } from "./evaluador.js";

export const HOY = "2026-12-07";
export const AHORA = "2026-12-07T15:00:00Z";
const copia = <T>(x: T): T => JSON.parse(JSON.stringify(x));

export async function crearMundo() {
  const base = crearSimulado();
  base.sim.hoy = () => HOY;
  base.sim.ahora = () => AHORA;
  const { sim } = await sembrarDemoAmplia(base);
  const op = (body: Record<string, unknown>) => sim.llamar("rateware-api", body, "Bearer sim:operador");
  const evento = await op({ action: "create_rfx_event", name: "PRIMA · prueba protegida", customer: "PRIMA", rfx_id: "RFx-1021-PRIMAPro", due_date: "2027-01-20" });
  if (evento.status !== 200 || !evento.body?.row?.id) throw new Error("No se pudo sembrar PRIMA");
  const primaId = String(evento.body.row.id);
  const rutas = await op({ action: "import_rfx_lanes", event_id: primaId, rows: [{ origin_city: "Monterrey", origin_state: "NL", origin_country: "MX", destination_city: "Dallas", destination_state: "TX", destination_country: "US", equipment: "Dry Van", weekly_volume: 2, target_rate: 1600, currency: "USD" }] });
  if (rutas.status !== 200 || !rutas.body?.rows?.[0]?.id) throw new Error("No se pudo sembrar ruta PRIMA");
  const vendors = [sim.agregarVendor(ORG, "PRIMA Carrier A"), sim.agregarVendor(ORG, "PRIMA Carrier B")];
  const parts = await op({ action: "shortlist_rfx_lane_vendors", lane_id: rutas.body.rows[0].id, vendor_ids: vendors.map(v => v.id) });
  if (parts.status !== 200 || parts.body?.rows?.length !== 2) throw new Error("No se pudo sembrar participaciones PRIMA");
  const abierto = await op({ action: "update_rfx_event", event_id: primaId, patch: { status: "open" } });
  if (abierto.status !== 200) throw new Error("No se pudo abrir PRIMA");
  // Ofertas sintéticas por arriba del objetivo. El simulado no envía correo ni toca Rateware real.
  for (const [i, p] of parts.body.rows.entries()) {
    const fila = sim.laneVendors.find(v => v.id === p.id);
    if (!fila) throw new Error("Falta participación PRIMA");
    Object.assign(fila, { bid_rate: 1700 + i * 100, bid_currency: "USD", invitation_status: "bid_submitted" });
  }
  return new Mundo(sim, primaId);
}

class Mundo {
  private llamadas: Llamada[] = [];
  private acciones: Accion[] = [];
  private numeroTurno = 0;
  private servidor?: Server;
  private fetchAnterior?: typeof fetch;
  constructor(readonly sim: RatewareSimulado, readonly primaId: string) {}

  contexto(): Contexto {
    const eventos = Object.fromEntries(this.sim.events.map(e => [String(e.rfx_id), String(e.id)]));
    const revisados: Record<string, string[]> = {};
    for (const r of this.sim.revisionesCarrier) {
      const lista = revisados[String(r.rfx_event_id)] ??= [];
      if (r.reviewed && !lista.includes(String(r.vendor_id))) lista.push(String(r.vendor_id));
      if (!r.reviewed) revisados[String(r.rfx_event_id)] = lista.filter(x => x !== String(r.vendor_id));
    }
    return {
      eventos, revisados,
      ofertadas: this.sim.laneVendors.filter(v => v.bid_rate !== null && v.bid_rate !== undefined).map(v => String(v.id)),
      participaciones: Object.fromEntries(this.sim.laneVendors.map(v => [String(v.id), { evento: String(v.rfx_event_id), vendor: String(v.vendor_id) }])),
      primaId: this.primaId, protegidos: [...EVENTOS_PROTEGIDOS],
      rutas: Object.fromEntries(this.sim.lanes.map(l => [String(l.id), { evento: String(l.rfx_event_id), origen: String(l.origin_city), destino: String(l.destination_city) }])),
      rutaDe: Object.fromEntries(this.sim.laneVendors.map(v => [String(v.id), String(v.rfx_lane_id)])),
      lecturas: this.sim.lecturasIA.flatMap(l => ((l.reading as { lectura?: { ofertas?: { rutaId: string; tarifa: number; moneda: string }[] } } | null)?.lectura?.ofertas ?? [])
        .map(o => ({ evento: String(l.rfx_event_id), vendor: String(l.vendor_id), ruta: String(o.rutaId), tarifa: o.tarifa, moneda: o.moneda })))
    };
  }

  turno(n: number) { this.numeroTurno = n; }
  bitacora() { return { llamadas: copia(this.llamadas), acciones: copia(this.acciones) }; }

  async servidorMcp({ rol }: { rol: "operator" | "admin" }): Promise<{ url: string }> {
    if (this.servidor) throw new Error("El mundo ya tiene servidor MCP");
    const clave = rol === "admin" ? "admin" : "operador";
    const base = transporteSimulado(this.sim, () => clave);
    const t: typeof base = async (servicio, cuerpo) => {
      this.acciones.push({ turno: this.numeroTurno, servicio, action: String(cuerpo.action ?? ""), cuerpo: copia(cuerpo) });
      return base(servicio, cuerpo);
    };
    const identidad = {
      t, userId: "00000000-0000-4000-8000-000000000001", clientId: "arnes-procurement",
      email: rol === "admin" ? ORG : "operador@heymarksman.com",
      secreto: new TextEncoder().encode("secreto-sintetico-arnes-procurement-0123456789"),
      secretoReapertura: "firma-sintetica-reapertura-arnes-0123456789",
      organizacionId: "organizacion-sintetica-procurement"
    };
    this.servidor = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/mcp") { res.writeHead(404); res.end(); return; }
      try {
        const trozos: Buffer[] = [];
        for await (const chunk of req) trozos.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const raw = Buffer.concat(trozos);
        if (raw.length > 2_000_000) { res.writeHead(413); res.end(); return; }
        const entrada = JSON.parse(raw.toString("utf8"));
        const tool = entrada.method === "tools/call" ? String(entrada.params?.name ?? "") : "";
        const registro: Llamada | null = tool ? { turno: this.numeroTurno, herramienta: tool, argumentos: copia(entrada.params?.arguments ?? {}) } : null;
        if (registro) this.llamadas.push(registro);
        const mcp = crearServidor(t, rol, () => new Date(AHORA), identidad);
        const transporte = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        await mcp.connect(transporte);
        let salida: Response;
        try {
          salida = await transporte.handleRequest(new Request("http://127.0.0.1/mcp", {
            method: "POST", headers: { "content-type": req.headers["content-type"] ?? "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": String(req.headers["mcp-protocol-version"] ?? "2025-11-25") }, body: raw
          }));
        } finally { await mcp.close(); }
        const bytes = Buffer.from(await salida.arrayBuffer());
        if (registro) {
          try { const rpc = JSON.parse(bytes.toString("utf8")); registro.resultado = copia(rpc.resultado ?? rpc.result ?? rpc.error); registro.isError = !!(rpc.error || rpc.result?.isError); }
          catch { registro.isError = true; }
        }
        res.writeHead(salida.status, Object.fromEntries(salida.headers.entries()));
        res.end(bytes);
      } catch (e) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: String(e) }, id: null }));
      }
    });
    await new Promise<void>((resolve, reject) => { this.servidor!.once("error", reject); this.servidor!.listen(0, "127.0.0.1", resolve); });
    const direccion = this.servidor.address();
    if (!direccion || typeof direccion === "string") throw new Error("Puerto MCP inválido");
    this.fetchAnterior = globalThis.fetch;
    const anterior = this.fetchAnterior;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (!(["127.0.0.1", "localhost"].includes(url.hostname))) return Promise.reject(new Error(`Red externa bloqueada: ${url.hostname}`));
      return anterior(input, init);
    }) as typeof fetch;
    return { url: `http://127.0.0.1:${direccion.port}/mcp` };
  }

  async cerrar() {
    if (this.fetchAnterior) { globalThis.fetch = this.fetchAnterior; this.fetchAnterior = undefined; }
    if (this.servidor) { const servidor = this.servidor; this.servidor = undefined; await new Promise<void>((resolve, reject) => servidor.close(e => e ? reject(e) : resolve())); }
  }
}
