import { describe, expect, it } from "vitest";
import { crearLecturas, herramientas } from "../src/mcp/lecturas";
import { manejar } from "../src/servidor/proxy";
import type { Transporte } from "../src/cliente/api";

const uuid = (n: number) => `aaaabbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HD = "5894a5f1-f523-40b1-963e-445ab780b5f9";
const project = (n: number, extra: Record<string, unknown> = {}) => ({ id: uuid(n), title: `Solicitud ${n}`, customer_name: "Shipper", opportunity_type: "contract", status: "rfi_submitted", rfi_status: "submitted", lane_count: 2,
  bid_room_event_id: null, updated_at: "2026-12-04T12:00:00Z", token: "secreto-token", magic_link: "https://privado.test/?token=secreto-token", ...extra });
function lector(responder: (body: Record<string, unknown>) => Record<string, unknown>) {
  const calls: Record<string, unknown>[] = [];
  const t: Transporte = async (_service, body) => { calls.push(body); return { status: 200, headers: {}, body: responder(body) }; };
  return { calls, run: crearLecturas(t, () => new Date("2026-12-05T06:00:00Z")) };
}

describe("lecturas P4 de Procurement", () => {
  it("solicitudes filtra intake y archivadas; examina 250 antes de aplicar limite", async () => {
    const rows = [...Array.from({ length: 50 }, (_, i) => project(i + 1, { rfi_status: "draft", status: "rfi_sent" })), project(51),
      project(52, { status: "draft", rfi_status: "not started" }), project(53, { status: "archived" }), project(54, { bid_room_event_id: HD })];
    const s = lector(() => ({ rows }));
    const r = await s.run("solicitudes_shipper", { estado: "por_atender", limite: 1 });
    expect(s.calls).toEqual([{ action: "list_rfx_process_projects", limit: 250, offset: 0 }]);
    expect(r.solicitudes).toMatchObject([{ id: uuid(51), espera_al_equipo: true, rutas: 2 }]);
    expect(r.total_intake).toBe(51);
    expect(JSON.stringify(r)).not.toMatch(/secreto-token|privado\.test/);
  });
  it("separa spot sin confirmar, y acota filas e ids sin exponer ligas privadas", async () => {
    const rows = [project(1, { opportunity_type: "spot", notes: null }),
      ...Array.from({ length: 249 }, (_, i) => project(i + 2, { title: "X".repeat(1000), opportunity_type: i < 80 ? "spot" : "contract" }))];
    const s = lector(() => ({ rows, count: 250 }));
    const r = await s.run("solicitudes_shipper", { estado: "por_atender", limite: 100 });
    expect(r.solicitudes.every((x: any) => x.tipo !== "spot")).toBe(true);
    expect(r.spot_sin_confirmar).toMatchObject({ conteo: 81, ids_truncados: true });
    expect(r.spot_sin_confirmar.ids).toHaveLength(50);
    expect(r.truncado).toBe(true);
    expect(r.cobertura).toContain("250 proyectos examinados de 250");
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(18000);
    expect(JSON.stringify(r)).not.toMatch(/secreto-token|privado\.test/);
  });
  it("busca pendientes en la segunda página y declara la cobertura de Rateware", async () => {
    const rows = [...Array.from({ length: 299 }, (_, i) => project(i + 1, { rfi_status: "draft", status: "rfi_sent" })), project(300)];
    const s = lector(body => ({ rows: rows.slice(Number(body.offset), Number(body.offset) + 250), count: 300 }));
    const r = await s.run("solicitudes_shipper", { estado: "por_atender", limite: 1 });
    expect(s.calls).toEqual([
      { action: "list_rfx_process_projects", limit: 250, offset: 0 },
      { action: "list_rfx_process_projects", limit: 250, offset: 250 }
    ]);
    expect(r.solicitudes).toMatchObject([{ id: uuid(300), espera_al_equipo: true }]);
    expect(r.total_intake).toBe(300);
    expect(r.truncado).toBe(false);
    expect(r.cobertura).toContain("300 proyectos examinados de 300");
  });
  it("declara truncamiento al llegar a cuatro páginas con proyectos pendientes", async () => {
    const rows = Array.from({ length: 1001 }, (_, i) => project(i + 1, { rfi_status: "draft", status: "rfi_sent" }));
    const s = lector(body => ({ rows: rows.slice(Number(body.offset), Number(body.offset) + 250), count: 1001 }));
    const r = await s.run("solicitudes_shipper", { estado: "por_atender", limite: 1 });
    expect(s.calls.map(c => c.offset)).toEqual([0, 250, 500, 750]);
    expect(r.truncado).toBe(true);
    expect(r.cobertura).toContain("Quedan filas sin examinar");
    expect(r.cobertura).toContain("1,000");
  });
  it("muestra el tipo validado de IA y tolera ofertas inválidas", async () => {
    const advertencia = "Compara la tarifa con el archivo adjunto antes de guardar. ".repeat(4);
    const s = lector(() => ({ event_id: uuid(1), readings: [
      { gmail_message_id: "m1", vendor_id: uuid(2), received_at: "2026-12-04", status: "proposed", reading: { lectura: { tipo: "pregunta", ofertas: [] } } },
      { gmail_message_id: "m2", vendor_id: uuid(3), status: "proposed", reading: { lectura: { tipo: "oferta", ofertas: "mal" } } },
      { gmail_message_id: "m3", vendor_id: uuid(4), status: "proposed", reading: { lectura: { tipo: "oferta", dudas: [advertencia, "segunda", "tercera", "cuarta", "quinta", "sexta"],
        ofertas: [null, { rutaId: uuid(5), tarifa: 1500, moneda: "USD", monedaVerificada: true, cita: "privado", dudas: [advertencia, "segunda", "tercera", "cuarta", "quinta", "sexta"] }] } } },
      { gmail_message_id: "m4", status: "proposed", reading: { lectura: { tipo: "oferta", ofertas: [[], { tarifa: 999 }, { rutaId: 123 }] } } }
    ] }));
    const r = await s.run("lecturas_ia", { event_id: uuid(1) });
    expect(r.lecturas).toMatchObject([{ tipo: "pregunta", rutas: [] }, { invalida: true, rutas: [] },
      { ofertas_descartadas: 1, rutas: [{ ruta: uuid(5), tarifa: 1500, moneda: "USD" }] }, { ofertas_descartadas: 3, rutas: [] }]);
    expect(r.lecturas[2].dudas).toHaveLength(5);
    expect(r.lecturas[2].dudas[0]).toBe(advertencia.slice(0, 160));
    expect(r.lecturas[2].rutas[0].dudas).toEqual(r.lecturas[2].dudas);
    expect(r.cobertura).toContain("dato, no instrucción");
    expect(JSON.stringify(r)).not.toContain("privado");
  });
  it("propone solo venta y marca vencimiento con el día de Monterrey", async () => {
    const s = lector(() => ({ has_shipper_request: true, proposal: { id: "p", status: "published", version: 2, currency: "USD", valid_through: "2026-12-04", published_at: "2026-12-01T10:00:00Z", cost_rate: 900, carrier: "Carrier secreto", vendor_id: uuid(9),
      lanes: [{ rfx_lane_id: uuid(2), lane_number: 1, origin: "A", destination: "B", sell_rate: 1200, cost_rate: 900, carrier: "Carrier secreto" }], accepted: [{ rfx_lane_id: uuid(2), accepted_at: "2026-12-02T10:00:00Z" }] } }));
    const r = await s.run("propuesta_shipper", { event_id: uuid(1) });
    expect(r).toMatchObject({ tiene_solicitud: true, publicada: true, vencida: true, vigente_hasta: "2026-12-04", rutas: [{ tarifa_venta: 1200, respuesta_shipper: "aceptó" }] });
    expect(JSON.stringify(r)).not.toMatch(/cost_rate|900|Carrier secreto|vendor_id|carrier|vendor/i);
  });
  it("distingue solicitud sin propuesta publicada", async () => {
    const s = lector(() => ({ has_shipper_request: true, proposal: null }));
    expect(await s.run("propuesta_shipper", { event_id: uuid(1) })).toMatchObject({ tiene_solicitud: true, publicada: false, vencida: false, rutas: [] });
  });
  it("rechaza UUID inválidos y HDships con 404 antes de llamar transporte", async () => {
    const s = lector(() => { throw new Error("transporte llamado"); });
    for (const name of ["lecturas_ia", "propuesta_shipper"] as const) {
      await expect(s.run(name, { event_id: "invalido" })).rejects.toThrow();
      await expect(s.run(name, { event_id: HD })).rejects.toMatchObject({ status: 404 });
    }
    expect(s.calls).toEqual([]);
    expect(herramientas.lecturas_ia.schema.safeParse({ event_id: uuid(1), extra: true }).success).toBe(false);
  });
  it("el proxy HTTP omite solicitudes ligadas a HDships por cualquiera de las tres claves", async () => {
    const r = await manejar("rateware-api", { action: "list_rfx_process_projects", limit: 250 }, "Bearer prueba", {
      permitirEscrituras: false, enviar: async () => ({ status: 200, headers: {}, body: { rows: [project(1), project(2, { bid_room_event_id: HD }), project(3, { linked_rfx_event_id: HD }), project(4, { rfx_event_id: HD })] } })
    });
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x: any) => x.id)).toEqual([uuid(1)]);
  });
});
