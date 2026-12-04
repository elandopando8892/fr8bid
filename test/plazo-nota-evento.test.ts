import { describe, expect, it } from "vitest";
import { manejar } from "../src/servidor/proxy";
import { marcaCierre, notaInterna, notasConCierre, notasConNota, traeMarca } from "../src/dominio/cierre";
import { bloqueoCambioPlazo, bloqueoNota } from "../src/dominio/acciones-mesa";
import { detalle as mapear } from "../src/cliente/mapear";

// [Sintético] Evento de prueba: nada de O-I, Prima ni HDships.
const EV = "22222222-2222-4222-8222-222222222222";
const HOY = "2026-12-04";
const MARCA = "[Fr8Bid] Cerrado a ofertas el 2026-12-01 · plazo original 2026-12-02";

const inv = (x: Record<string, unknown> = {}) => ({ id: "lv-1", vendor_id: "v1", vendor_name: "[Sintético] Carrier", invitation_status: "invited", bid_rate: 1000, award_role: null, ...x });
const det = (event: Record<string, unknown>, invitacion: Record<string, unknown> = inv(), lane: Record<string, unknown> = {}) =>
  ({ event: { id: EV, name: "[Sintético] Evento", status: "open", due_date: "2026-12-10", notes: null, ...event }, lanes: [{ id: "l1", origin: "Monterrey", destination: "Laredo", invitations: [invitacion], ...lane }] });

function op(d: unknown, enviados: Record<string, unknown>[]) {
  return {
    permitirEscrituras: true,
    real: true,
    hoy: () => HOY,
    enviar: async (_s: string, b: Record<string, unknown>) => {
      enviados.push(b);
      return b.action === "list_rfx_detail" ? { status: 200, body: d, headers: {} } : { status: 200, body: { row: { id: EV } }, headers: {} };
    }
  } as any;
}

const plazo = (nueva: string, esperado: string | null) => ({ action: "extend_rfx_due_date_if_unchanged", event_id: EV, patch: { due_date: nueva }, expected_due_date: esperado });
const nota = (notes: string | null, esperadas: unknown, extra: Record<string, unknown> = {}) => ({ action: "update_rfx_event", event_id: EV, patch: { notes, ...extra }, expected_notes: esperadas });

async function correr(body: Record<string, unknown>, d: unknown) {
  const env: Record<string, unknown>[] = [];
  const r = await manejar("rateware-api", body, "Bearer x", op(d, env));
  const escrito = env.find((b) => b.action === body.action);
  return { status: r.status, code: r.body?.code, escrito };
}

describe("cambiar el plazo desde la página del evento", () => {
  it("extiende un evento abierto y reabre uno cerrado por plazo sin adjudicaciones", async () => {
    expect(await correr(plazo("2026-12-20", "2026-12-10"), det({}))).toMatchObject({ status: 200, escrito: expect.anything() });
    expect(await correr(plazo("2026-12-20", "2026-12-01"), det({ due_date: "2026-12-01", notes: MARCA }))).toMatchObject({ status: 200, escrito: expect.anything() });
    expect(await correr(plazo("2026-12-20", null), det({ status: "draft", due_date: null }))).toMatchObject({ status: 200 });
  });

  it("no reabre con primario, respaldo, rutas desiertas o si Rateware ya lo cerró", async () => {
    const vencido = { due_date: "2026-12-01" };
    for (const d of [
      det(vencido, inv({ award_role: "primary" })),
      det(vencido, inv({ award_role: "backup" })),
      det(vencido, inv(), { no_award_reason: "Sin cobertura", no_award_at: "2026-12-02T00:00:00Z" }),
      det({ status: "closed", due_date: "2026-12-01" }),
      det({ status: "awarded" }),
      det({ status: "archived" })
    ]) {
      const r = await correr(plazo("2026-12-20", "2026-12-01"), d);
      expect(r).toMatchObject({ status: 409, code: "PLAZO_NO_CAMBIA" });
      expect(r.escrito).toBeUndefined();
    }
  });

  it("solo hacia adelante y después de hoy", async () => {
    expect(await correr(plazo(HOY, "2026-12-10"), det({}))).toMatchObject({ status: 409, escrito: undefined });
    expect(await correr(plazo("2026-12-08", "2026-12-10"), det({}))).toMatchObject({ status: 409, escrito: undefined });
  });

  it("la regla es la misma en la página y en el servidor", () => {
    const d = mapear(det({ due_date: "2026-12-01" }), [], null, { hoy: HOY });
    expect(d.evento.estado).toBe("cerrado");
    expect(d.evento.cerradoPorPlazo).toBe(true);
    expect(bloqueoCambioPlazo(d, "2026-12-20", HOY)).toBeNull();
    const cerradoRateware = mapear(det({ status: "closed", due_date: "2026-12-01" }), [], null, { hoy: HOY });
    expect(cerradoRateware.evento.cerradoPorPlazo).toBe(false);
    expect(bloqueoCambioPlazo(cerradoRateware, "2026-12-20", HOY)).toMatch(/Rateware ya cerró/);
  });
});

describe("nota interna del evento", () => {
  it("guarda si las notas siguen como se leyeron, sin mandar expected_notes a Rateware", async () => {
    const r = await correr(nota(notasConNota(MARCA, "Decidir antes del viernes"), MARCA), det({ notes: MARCA, due_date: "2026-12-01" }));
    expect(r.status).toBe(200);
    expect(r.escrito).toMatchObject({ patch: { notes: `Decidir antes del viernes\n${MARCA}` } });
    expect(r.escrito).not.toHaveProperty("expected_notes");
  });

  it("no pisa una nota que otro cambió ni toca la marca de cierre", async () => {
    expect(await correr(nota("Mía", "vieja"), det({ notes: "otra" }))).toMatchObject({ status: 409, code: "NOTA_CAMBIO", escrito: undefined });
    expect(await correr(nota("Sin la marca", MARCA), det({ notes: MARCA }))).toMatchObject({ status: 400, code: "MARCA_CIERRE", escrito: undefined });
    expect(await correr(nota(`Hola\n${MARCA}`, null), det({ notes: null }))).toMatchObject({ status: 400, code: "MARCA_CIERRE", escrito: undefined });
    expect(await correr({ ...nota("x", null), expected_notes: undefined }, det({}))).toMatchObject({ status: 400, escrito: undefined });
    expect(await correr(nota("x", null, { status: "open" }), det({ status: "draft" }))).toMatchObject({ status: 400, code: "SOLO_NOTA", escrito: undefined });
    expect(await correr(nota("x", null), det({ status: "awarded" }))).toMatchObject({ status: 409, code: "NOTA_NO_EDITABLE", escrito: undefined });
  });

  it("«Cerrar a ofertas» (plazo y nota juntos) sigue igual", async () => {
    const env: Record<string, unknown>[] = [];
    const r = await manejar("rateware-api", { action: "update_rfx_event", event_id: EV, patch: { due_date: "2026-12-03", notes: MARCA } }, "Bearer x", op(det({}), env));
    expect(r.status).toBe(200);
    expect(env.map((b) => b.action)).toEqual(["update_rfx_event"]);
  });

  it("la nota se lee sin la marca y la marca se reemplaza al volver a cerrar", () => {
    expect(notaInterna(`Ojo con la ruta 3\n${MARCA}`)).toBe("Ojo con la ruta 3");
    expect(marcaCierre(`Ojo\n${MARCA}`)).toBe(MARCA);
    expect(notasConNota(MARCA, "  ")).toBe(MARCA);
    expect(notasConNota(null, "  ")).toBeNull();
    expect(traeMarca(MARCA)).toBe(true);
    const otra = notasConCierre(`Ojo\n${MARCA}`, "2026-12-15", "2026-12-20");
    expect(otra).toBe("Ojo\n[Fr8Bid] Cerrado a ofertas el 2026-12-15 · plazo original 2026-12-20");
    expect(bloqueoNota(mapear(det({ status: "archived" }), [], null, { hoy: HOY }))).toMatch(/archivado/);
  });
});

describe("de punta a punta con Rateware simulado", () => {
  it("cerrar, reabrir con plazo nuevo, anotar y volver a cerrar", async () => {
    const { MesaApi, transporteSimulado } = await import("../src/cliente/api");
    const { crearSimulado, sembrarDemo } = await import("../src/simulado/semilla");
    const base = crearSimulado();
    base.sim.hoy = () => "2026-10-21";
    const { sim, eventId } = await sembrarDemo(base);
    const admin = new MesaApi(transporteSimulado(sim, () => "admin"), () => sim.hoy());
    const original = (await admin.detalle(eventId)).evento.plazo;
    await admin.cerrarAOfertas(eventId);
    let d = await admin.detalle(eventId);
    expect(d.evento).toMatchObject({ estado: "cerrado", cerradoPorPlazo: true });
    expect(bloqueoCambioPlazo(d, "2026-10-30", sim.hoy())).toBeNull();
    await admin.cambiarPlazo(eventId, "2026-10-30", d.evento.plazo);
    d = await admin.detalle(eventId);
    expect(d.evento).toMatchObject({ estado: "abierto", plazo: "2026-10-30" });
    // Con el plazo leído viejo ya no se mueve: Rateware responde 409.
    await expect(admin.cambiarPlazo(eventId, "2026-11-05", "2026-10-25")).rejects.toMatchObject({ status: 409 });
    await admin.guardarNota(eventId, "[Sintético] Decidir antes del viernes", d.evento.notas ?? null);
    d = await admin.detalle(eventId);
    expect(notaInterna(d.evento.notas)).toBe("[Sintético] Decidir antes del viernes");
    await admin.cerrarAOfertas(eventId);
    d = await admin.detalle(eventId);
    expect(d.evento.cierre).toEqual({ el: sim.hoy(), plazoOriginal: "2026-10-30" });
    expect(notaInterna(d.evento.notas)).toBe("[Sintético] Decidir antes del viernes");
    expect(original).not.toBe("2026-10-30");
  });
});
