import { describe, expect, it } from "vitest";
import { manejar } from "../src/servidor/proxy";
import { bloqueoCambioPlazo } from "../src/dominio/acciones-mesa";
import { detalle as mapear } from "../src/cliente/mapear";

// [Sintético] Evento de prueba: nada de O-I, Prima ni HDships.
const EV = "22222222-2222-4222-8222-222222222222";
const HOY = "2026-12-04";

const inv = (x: Record<string, unknown> = {}) => ({ id: "lv-1", vendor_id: "v1", vendor_name: "[Sintético] Carrier", invitation_status: "invited", bid_rate: 1000, award_role: null, ...x });
const det = (event: Record<string, unknown>, invitacion: Record<string, unknown> = inv()) =>
  ({ event: { id: EV, name: "[Sintético] Evento", status: "open", due_date: "2026-12-10", ...event }, lanes: [{ id: "l1", origin: "Monterrey", destination: "Laredo", invitations: [invitacion] }] });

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

async function correr(body: Record<string, unknown>, d: unknown) {
  const env: Record<string, unknown>[] = [];
  const r = await manejar("rateware-api", body, "Bearer x", op(d, env));
  return { status: r.status, code: r.body?.code, escrito: env.find((b) => b.action === body.action) };
}

describe("cambiar el plazo desde la página del evento", () => {
  it("mueve hacia adelante el plazo de un evento abierto o en borrador", async () => {
    expect(await correr(plazo("2026-12-20", "2026-12-10"), det({}))).toMatchObject({ status: 200, escrito: expect.anything() });
    expect(await correr(plazo("2026-12-20", null), det({ status: "draft", due_date: null }))).toMatchObject({ status: 200, escrito: expect.anything() });
  });

  it("no toca un evento cerrado a ofertas, adjudicado o archivado", async () => {
    for (const d of [
      det({ due_date: "2026-12-01" }),
      det({ due_date: "2026-12-01" }, inv({ award_role: "primary" })),
      det({ status: "closed", due_date: "2026-12-01" }),
      det({ status: "awarded" }),
      det({ status: "archived" }),
      det({ status: "nuevo_estado" }),
      det({ status: "OPEN", due_date: "2026-12-01" }),
      det({ status: " open ", due_date: "2026-12-01" }),
      det({}, inv({ award_role: "primary" })),
      det({}, inv({ award_role: "backup" })),
      { ...det({}), lanes: [{ id: "l1", origin: "Monterrey", destination: "Laredo", no_award_reason: "Sin cobertura", no_award_at: "2026-12-02T00:00:00Z", invitations: [inv()] }] },
      det({ status: undefined }),
      det({ id: "33333333-3333-4333-8333-333333333333" }),
      { lanes: [] },
      { event: det({}).event },
      { event: det({}).event, lanes: null },
      { event: det({}).event, lanes: [{ id: "l1", origin: "Monterrey", destination: "Laredo" }] }
    ]) {
      expect(await correr(plazo("2026-12-20", "2026-12-01"), d)).toMatchObject({ status: 409, code: "PLAZO_NO_CAMBIA", escrito: undefined });
    }
  });

  it("solo hacia adelante y después de hoy", async () => {
    expect(await correr(plazo(HOY, "2026-12-10"), det({}))).toMatchObject({ status: 409, escrito: undefined });
    expect(await correr(plazo("2026-12-08", "2026-12-10"), det({}))).toMatchObject({ status: 409, escrito: undefined });
    for (const mala of ["2026-99-99", "2027-02-29", "2026-12-32", "2026-12-1"])
      expect(await correr(plazo(mala, "2026-12-10"), det({}))).toMatchObject({ status: 409, escrito: undefined });
    expect(await correr(plazo("2028-02-29", "2026-12-10"), det({}))).toMatchObject({ status: 200 });
  });

  it("la página usa la misma regla que el servidor", () => {
    const abierto = mapear(det({}), [], null, { hoy: HOY });
    expect(bloqueoCambioPlazo(abierto, "2026-12-20", HOY)).toBeNull();
    const cerrado = mapear(det({ due_date: "2026-12-01" }), [], null, { hoy: HOY });
    expect(cerrado.evento.estado).toBe("cerrado");
    expect(bloqueoCambioPlazo(cerrado, "2026-12-20", HOY)).toMatch(/chat de Fr8Bid/);
  });
});

// transporteSimulado pasa por manejar (el mismo proxy que producción).
describe("de punta a punta: proxy y Rateware simulado", () => {
  it("mueve el plazo y no lo vuelve a mover con un plazo leído viejo", async () => {
    const { MesaApi, transporteSimulado } = await import("../src/cliente/api");
    const { crearSimulado, sembrarDemo } = await import("../src/simulado/semilla");
    const base = crearSimulado();
    base.sim.hoy = () => "2026-10-21";
    const { sim, eventId } = await sembrarDemo(base);
    const admin = new MesaApi(transporteSimulado(sim, () => "admin"), () => sim.hoy());
    const leido = (await admin.detalle(eventId)).evento.plazo;
    await admin.cambiarPlazo(eventId, "2026-11-30", leido);
    expect((await admin.detalle(eventId)).evento).toMatchObject({ estado: "abierto", plazo: "2026-11-30" });
    await expect(admin.cambiarPlazo(eventId, "2026-12-05", leido)).rejects.toMatchObject({ status: 409 });
    expect((await admin.detalle(eventId)).evento.plazo).toBe("2026-11-30");
  });
});
