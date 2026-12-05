import { describe, expect, it } from "vitest";
import { crearSimulado } from "../src/simulado/semilla";
import { transporteSimulado } from "../src/cliente/api";
import { crearEscrituras } from "../src/mcp/escrituras";
import { ESCRITURAS_ACOTADAS, ESCRITURAS_MCP, transporteEscritura } from "../src/mcp/transporte";
import { EVENTOS_PROTEGIDOS } from "../src/dominio/protegidos";
import { manejar } from "../src/servidor/proxy";
import { firmar } from "../src/mcp/confirmacion";

const SECRETO = new TextEncoder().encode("secreto-sintetico-p4-0123456789-abcdefgh");
const AHORA = "2026-12-05T12:00:00.000Z";
const NUEVA = "2026-12-06T12:00:00.000Z";
const PRIMA = "RFx-1021-PRIMAPro";

async function escenario(plazo = "2026-12-20", folio = "RFx-P4-PRUEBA") {
  const { sim, carriers } = crearSimulado();
  sim.ahora = () => AHORA;
  sim.hoy = () => "2026-12-05";
  const bruto = transporteSimulado(sim, () => "admin");
  const pedir = async (body: Record<string, unknown>) => {
    const r = await bruto("rateware-api", body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const { row: event } = await pedir({ action: "create_rfx_event", name: "P4 prueba", customer: "Shipper de prueba", rfx_id: folio, due_date: plazo });
  const { rows } = await pedir({ action: "import_rfx_lanes", event_id: event.id,
    rows: [{ origin_city: "Monterrey", destination_city: "Dallas", equipment: "Dry Van", target_rate: 1700, currency: "USD" }] });
  const escritas: Record<string, unknown>[] = [];
  const transporte = transporteSimulado(sim, () => "admin");
  const mcp = (rol: "operator" | "admin" = "admin", email = "sales@heymarksman.com") => crearEscrituras(async (s, b) => {
    if (ESCRITURAS_ACOTADAS.has(String(b.action))) escritas.push(b);
    return transporte(s, b);
  }, { userId: "propietario", clientId: "p4", rol, email, secreto: SECRETO,
    ahora: () => new Date(AHORA), aprobadores: ["sales@heymarksman.com"], registrar: () => {} });
  const confirmar = (token: string, ejecutar = mcp()) => ejecutar("confirmar", { confirmacion_id: token, frase_ok: "sí" });
  return { sim, carriers, event, lane: rows[0], pedir, mcp, confirmar, escritas };
}

const codigo = async (p: Promise<unknown>) => { try { await p; return "OK"; } catch (e: any) { return e.codigo ?? e.name; } };

describe("P4: preparaciones con vista previa y cuerpo acotado", () => {
  it("publica un borrador: vista de rutas y cuerpo exacto, sin invitaciones ni envíos", async () => {
    const x = await escenario();
    const p = await x.mcp("operator")("preparar_publicacion", { event_id: x.event.id });
    expect(p.vista_previa).toMatchObject({ nombre: "P4 prueba", folio: "RFx-P4-PRUEBA", shipper: "Shipper de prueba", rutas_conteo: 1, plazo: "2026-12-20" });
    expect(p.vista_previa.rutas[0]).toMatchObject({ id: x.lane.id, objetivo: 1700, moneda: "USD" });
    expect(p.vista_previa.efecto).toMatch(/no invita ni envía/);
    expect(x.escritas).toEqual([]);
    expect((await x.confirmar(p.confirmacion_id)).estado).toBe("aplicada");
    expect(x.escritas).toEqual([{ action: "update_rfx_event", event_id: x.event.id, patch: { status: "open" }, expected_status: "draft" }]);
  });

  it("publicar bloquea plazo vencido, falta de rutas y estado no borrador", async () => {
    const vencido = await escenario("2026-12-01");
    expect(await codigo(vencido.mcp()("preparar_publicacion", { event_id: vencido.event.id }))).toBe("PLAZO_INVALIDO");
    const sinPlazo = await escenario();
    sinPlazo.sim.events.find(e => e.id === sinPlazo.event.id)!.due_date = null;
    expect(await codigo(sinPlazo.mcp()("preparar_publicacion", { event_id: sinPlazo.event.id }))).toBe("PLAZO_INVALIDO");
    const x = await escenario();
    x.sim.lanes = x.sim.lanes.filter(l => l.id !== x.lane.id);
    expect(await codigo(x.mcp()("preparar_publicacion", { event_id: x.event.id }))).toBe("SIN_RUTAS");
    const abierto = await escenario();
    await abierto.pedir({ action: "update_rfx_event", event_id: abierto.event.id, patch: { status: "open" } });
    expect(await codigo(abierto.mcp()("preparar_publicacion", { event_id: abierto.event.id }))).toBe("NO_BORRADOR");
  });

  it("si cambia el objetivo de una ruta entre preparar y confirmar, no publica", async () => {
    const x = await escenario();
    const p = await x.mcp()("preparar_publicacion", { event_id: x.event.id });
    x.sim.lanes.find(l => l.id === x.lane.id)!.target_rate = 1800;
    expect(await codigo(x.confirmar(p.confirmacion_id))).toBe("YA_APLICADO_O_CAMBIO");
    expect(x.escritas).toEqual([]);
  });

  it("modelos: antes → después, cuerpo exacto y bloqueo con adjudicación", async () => {
    const x = await escenario();
    const p = await x.mcp("operator")("preparar_modelos_aceptados", { event_id: x.event.id, modelos: ["brokerage"] });
    expect(p.vista_previa).toMatchObject({ antes: null, despues: ["brokerage"] });
    expect((await x.confirmar(p.confirmacion_id)).estado).toBe("aplicada");
    expect(x.escritas).toEqual([{ action: "update_rfx_event", event_id: x.event.id, patch: { accepted_commercial_models: ["brokerage"] } }]);
    const quitar = await x.mcp()("preparar_modelos_aceptados", { event_id: x.event.id, modelos: null });
    expect(quitar.vista_previa).toMatchObject({ antes: ["brokerage"], despues: null });
    x.sim.laneVendors.push({ id: "inv00000-0000-4000-8000-000000000001", rfx_event_id: x.event.id, rfx_lane_id: x.lane.id,
      vendor_id: x.carriers.A.id, invitation_status: "quoted", bid_rate: 1800, currency: "USD", award_role: "primary", updated_at: AHORA });
    expect(await codigo(x.mcp()("preparar_modelos_aceptados", { event_id: x.event.id, modelos: null }))).toBe("ADJUDICADO");
    expect(await codigo(x.confirmar(quitar.confirmacion_id))).toBe("YA_APLICADO_O_CAMBIO");
    expect(x.escritas).toHaveLength(1);
  });

  it("objetivo: usa updated_at de la ruta; sin versión bloquea; proxy rechaza versión distinta con 409", async () => {
    const x = await escenario();
    const p = await x.mcp("operator")("preparar_objetivo_ruta", { event_id: x.event.id, ruta_id: x.lane.id, objetivo: 1900 });
    expect(p.vista_previa).toMatchObject({ antes: 1700, despues: 1900, moneda: "USD" });
    expect((await x.confirmar(p.confirmacion_id)).estado).toBe("aplicada");
    expect(x.escritas).toEqual([{ action: "update_rfx_lane", event_id: x.event.id, id: x.lane.id,
      patch: { target_rate: 1900 }, expected_updated_at: x.lane.updated_at }]);
    const fila = x.sim.lanes.find(l => l.id === x.lane.id)!;
    delete fila.updated_at;
    expect(await codigo(x.mcp()("preparar_objetivo_ruta", { event_id: x.event.id, ruta_id: x.lane.id, objetivo: null }))).toBe("SIN_VERSION");
    const enviadas: string[] = [];
    const r = await manejar("rateware-api", { action: "update_rfx_lane", event_id: x.event.id, id: x.lane.id,
      patch: { target_rate: 2000 }, expected_updated_at: NUEVA }, "Bearer prueba", {
      permitirEscrituras: true, real: true,
      enviar: async (_s, b) => { enviadas.push(String(b.action)); return b.action === "list_rfx_detail"
        ? { status: 200, body: { event: { id: x.event.id, status: "draft" }, lanes: [{ id: x.lane.id, updated_at: AHORA, invitations: [] }] }, headers: {} }
        : { status: 200, body: { row: {} }, headers: {} }; }
    });
    expect(r.status).toBe(409);
    expect(enviadas).toEqual(["list_rfx_detail"]);
  });

  it("objetivo: si la ruta cambia antes de confirmar, no escribe", async () => {
    const x = await escenario();
    const p = await x.mcp()("preparar_objetivo_ruta", { event_id: x.event.id, ruta_id: x.lane.id, objetivo: null });
    x.sim.lanes.find(l => l.id === x.lane.id)!.target_rate = 1750;
    expect(await codigo(x.confirmar(p.confirmacion_id))).toBe("YA_APLICADO_O_CAMBIO");
    expect(x.escritas).toEqual([]);
  });

  it("archivar: solo Administrador, borrador vencido o cerrado sin ofertas; confirma con relectura", async () => {
    const x = await escenario("2026-12-01");
    expect(await codigo(x.mcp("operator")("preparar_archivar", { event_id: x.event.id }))).toBe("SIN_PERMISO");
    const p = await x.mcp()("preparar_archivar", { event_id: x.event.id });
    expect(p.vista_previa.efecto).toMatch(/listas activas.*No avisa.*restaurar/);
    expect((await x.confirmar(p.confirmacion_id)).estado).toBe("aplicada");
    expect(x.escritas).toEqual([{ action: "archive_rfx_event", id: x.event.id, confirmed: true, confirmation_action: "archive_rfx_event" }]);
    const nuevo = await escenario("2026-12-01");
    const v = await nuevo.mcp()("preparar_archivar", { event_id: nuevo.event.id });
    nuevo.sim.events.find(e => e.id === nuevo.event.id)!.due_date = "2026-12-20";
    expect(await codigo(nuevo.confirmar(v.confirmacion_id))).toBe("YA_APLICADO_O_CAMBIO");
    expect(nuevo.escritas).toEqual([]);
    const cerrado = await escenario();
    await cerrado.pedir({ action: "update_rfx_event", event_id: cerrado.event.id, patch: { status: "open" } });
    cerrado.sim.events.find(e => e.id === cerrado.event.id)!.due_date = "2026-12-01";
    expect((await cerrado.mcp()("preparar_archivar", { event_id: cerrado.event.id })).estado).toBe("vista_previa");
  });

  it("confirmar rechaza un cuerpo update_rfx_event firmado a mano con otra forma", async () => {
    const x = await escenario();
    const firma = await firmar({ sub: "propietario", client_id: "p4", act: "publicacion", ev: x.event.id,
      arg: { event_id: x.event.id }, cuerpos: [{ action: "update_rfx_event", event_id: x.event.id, patch: { status: "closed" } }], pre: "foto" }, SECRETO, new Date(AHORA));
    expect(await codigo(x.confirmar(firma.token))).toBe("ALTERADA");
    expect(x.escritas).toEqual([]);
  });

  it("archivar cerrado con ofertas bloquea; HDships y PRIMA quedan fuera; Operador no confirma", async () => {
    const x = await escenario();
    await x.pedir({ action: "update_rfx_event", event_id: x.event.id, patch: { status: "open" } });
    x.sim.events.find(e => e.id === x.event.id)!.due_date = "2026-12-01";
    x.sim.laneVendors.push({ id: "inv00000-0000-4000-8000-000000000002", rfx_event_id: x.event.id, rfx_lane_id: x.lane.id,
      vendor_id: x.carriers.A.id, invitation_status: "quoted", bid_rate: 1800, currency: "USD", award_role: null, updated_at: AHORA });
    expect(await codigo(x.mcp()("preparar_archivar", { event_id: x.event.id }))).toBe("NO_ARCHIVABLE");
    const y = await escenario("2026-12-01");
    expect(await codigo(y.mcp()("preparar_archivar", { event_id: [...EVENTOS_PROTEGIDOS][0] }))).toBe("EVENTO_PROTEGIDO");
    const prima = await escenario("2026-12-01", PRIMA);
    for (const [nombre, args] of [
      ["preparar_publicacion", {}], ["preparar_modelos_aceptados", { modelos: null }],
      ["preparar_objetivo_ruta", { ruta_id: prima.lane.id, objetivo: null }], ["preparar_archivar", {}]
    ] as const) expect(await codigo(prima.mcp()(nombre, { event_id: prima.event.id, ...args }))).toBe("EVENTO_PROTEGIDO");
    const p = await y.mcp()("preparar_archivar", { event_id: y.event.id });
    expect(await codigo(y.confirmar(p.confirmacion_id, y.mcp("operator", "operador@heymarksman.com")))).toBe("SIN_PERMISO");
    expect(y.escritas).toEqual([]);
  });
});

describe("transporte P4: solo cuerpos exactos", () => {
  it("rechaza variantes peligrosas antes de la red y acepta las tres acciones acotadas", async () => {
    const ev = "11111111-1111-4111-8111-111111111111";
    const lane = "22222222-2222-4222-8222-222222222222";
    const llamadas: Record<string, unknown>[] = [];
    const request = async (_url: any, init?: RequestInit) => {
      llamadas.push(JSON.parse(String(init?.body)));
      return Response.json({ row: {} });
    };
    const t = transporteEscritura("https://fr8bid.test", "token-sintetico", request as typeof fetch);
    const pasar = (body: Record<string, unknown>) => t("rateware-api", body);
    for (const body of [
      { action: "update_rfx_event", event_id: ev, patch: { status: "closed" } },
      { action: "update_rfx_event", event_id: ev, patch: { status: "open" } },
      { action: "update_rfx_event", event_id: ev, patch: { status: "open", notes: "extra" }, expected_status: "draft" },
      { action: "update_rfx_lane", event_id: ev, id: lane, patch: { target_rate: 1000 } }
    ]) await expect(pasar(body)).rejects.toThrow("Acción fuera del MCP");
    expect(llamadas).toEqual([]);
    const validos = [
      { action: "update_rfx_event", event_id: ev, patch: { status: "open" }, expected_status: "draft" },
      { action: "update_rfx_event", event_id: ev, patch: { accepted_commercial_models: null } },
      { action: "update_rfx_event", event_id: ev, patch: { accepted_commercial_models: ["brokerage"] } },
      { action: "update_rfx_lane", event_id: ev, id: lane, patch: { target_rate: 1000 }, expected_updated_at: AHORA },
      { action: "archive_rfx_event", id: ev, confirmed: true, confirmation_action: "archive_rfx_event" }
    ];
    for (const body of validos) expect((await pasar(body)).status).toBe(200);
    expect(llamadas).toEqual(validos);
    expect(ESCRITURAS_MCP.has("update_rfx_event")).toBe(false);
    const sinRed = transporteEscritura("https://fr8bid.test", "token-sintetico", (async () => { throw new Error("red"); }) as typeof fetch);
    expect((await sinRed("rateware-api", validos[0])).body).toMatchObject({ incierta: true });
    expect((await sinRed("rateware-api", { action: "create_rfx_event_draft" })).body).toMatchObject({ incierta: true });
  });
});
