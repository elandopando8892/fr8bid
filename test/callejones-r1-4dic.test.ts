// Paquete R1 de la revisión general de recorridos (4-dic-2026): callejones sin
// salida y listas al día. Datos [Sintético].
import { describe, expect, it } from "vitest";
import { candadosDeFuncion, manejar } from "../src/servidor/proxy";
import { cierreVigente, notasConCierre } from "../src/dominio/cierre";
import {
  ACCION_ARCHIVADO,
  ACCION_CAMBIAR_PLAZO,
  ACCION_PONER_PLAZO,
  ACCION_PUBLICAR_DE_NUEVO,
  ACCION_PUBLICAR_E_INVITAR,
  ACCION_SIN_OFERTAS,
  ACCION_TODOS_DECLINARON,
  plazoParaPublicar,
  recorrido,
  type Contexto
} from "../src/dominio/recorrido";
import { bloqueoArchivar, bloqueoPublicar, bloqueoRestaurar, MOTIVO_ARCHIVAR_ADJUDICADO, MOTIVO_ARCHIVAR_DESIERTA, MOTIVO_RESTAURAR_DECIDIDO } from "../src/dominio/acciones-mesa";
import { resumenes } from "../src/cliente/mapear";
import { avisoSiguiente, grupoDe, siguiente } from "../src/ui/eventosVista";
import type { Detalle } from "../src/dominio/tipos";

const EV = "11111111-1111-4111-8111-111111111111";
const HOY = "2026-12-04";

// ——— Servidor ———
function op(det: unknown, escritas: string[]) {
  return {
    permitirEscrituras: true,
    real: true,
    hoy: () => HOY,
    enviar: async (_s: string, b: Record<string, unknown>) => {
      if (b.action !== "list_rfx_detail") escritas.push(String(b.action));
      return b.action === "list_rfx_detail" ? { status: 200, body: det, headers: {} } : { status: 200, body: { ok: true }, headers: {} };
    }
  } as any;
}
async function pasa(body: Record<string, unknown>, det: unknown) {
  const escritas: string[] = [];
  const r = await manejar("rateware-api", body, "Bearer x", op(det, escritas));
  return { status: r.status, code: r.body?.code, mensaje: r.body?.error ?? r.body?.message, escribio: escritas.includes(String(body.action)) };
}
const borrador = (due_date: unknown) => ({ event: { id: EV, status: "draft", due_date }, lanes: [] });
const publicar = (patch: Record<string, unknown> = {}) => ({ action: "update_rfx_event", event_id: EV, patch: { status: "open", ...patch } });

describe("A1 y C1 · el servidor no publica sin plazo vigente", () => {
  it("rechaza el plazo vencido y el borrador sin plazo, sin escribir", async () => {
    expect(await pasa(publicar(), borrador("2026-12-01"))).toMatchObject({ status: 409, code: "PLAZO_VENCIDO", escribio: false });
    expect(await pasa(publicar(), borrador("2026-12-03T23:59:00Z"))).toMatchObject({ code: "PLAZO_VENCIDO", escribio: false });
    expect(await pasa(publicar(), borrador(null))).toMatchObject({ status: 409, code: "SIN_PLAZO", escribio: false });
    expect(await pasa(publicar(), borrador(""))).toMatchObject({ code: "SIN_PLAZO", escribio: false });
    expect(await pasa(publicar(), borrador("2026-02-30"))).toMatchObject({ code: "SIN_PLAZO", escribio: false });
  });
  it("publica con el plazo de hoy o posterior", async () => {
    expect(await pasa(publicar(), borrador(HOY))).toMatchObject({ status: 200, escribio: true });
    expect(await pasa(publicar(), borrador("2026-12-11"))).toMatchObject({ status: 200, escribio: true });
  });
  it("si la misma escritura trae plazo, manda ese", async () => {
    expect(await pasa(publicar({ due_date: "2026-12-11" }), borrador("2026-12-01"))).toMatchObject({ status: 200, escribio: true });
    expect(await pasa(publicar({ due_date: "2026-12-01" }), borrador("2026-12-11"))).toMatchObject({ code: "PLAZO_VENCIDO", escribio: false });

  });
  it("el plazo que se escribe es una fecha completa (revisión de Codex)", async () => {
    for (const due_date of ["2026-12-11basura", "2026-12-11T00:00:00Z", "11/12/2026", null, 20261211])
      expect(await pasa(publicar({ due_date }), borrador("2026-12-11")), String(due_date)).toMatchObject({ status: 400, code: "PLAZO_INVALIDO", escribio: false });
    // También al cerrar a ofertas (plazo a ayer y nota), aunque no publique.
    expect(await pasa({ action: "update_rfx_event", event_id: EV, patch: { due_date: "2026-12-03x" } }, borrador("2026-12-11"))).toMatchObject({ code: "PLAZO_INVALIDO", escribio: false });
  });
  it("la regla es la misma para la página", () => {
    expect(plazoParaPublicar("2026-12-03", HOY)).toBe("vencido");
    expect(plazoParaPublicar(HOY, HOY)).toBeNull();
    expect(plazoParaPublicar(null, HOY)).toBe("sin_plazo");
    expect(plazoParaPublicar(20261210, HOY)).toBe("sin_plazo");
  });
});

describe("A5 · archivar solo donde el servidor lo acepta, con un mensaje que sí tiene salida", () => {
  const archivar = { action: "archive_rfx_event", id: EV, confirmed: true, confirmation_action: "archive_rfx_event" };
  it("con rutas adjudicadas el mensaje solo sugiere quitar la adjudicación", async () => {
    const r = await pasa(archivar, { event: { id: EV, status: "open" }, lanes: [{ id: "l1", invitations: [{ id: "lv", award_role: "primary" }] }] });
    expect(r).toMatchObject({ code: "EVENTO_CON_ADJUDICACION", escribio: false });
    expect(r.mensaje).toBe(MOTIVO_ARCHIVAR_ADJUDICADO);
    expect(r.mensaje).not.toMatch(/entr[eé]g/i);
  });
  it("con una ruta desierta tampoco (revisión de Codex): restaurado quedaría sin salida", async () => {
    const det = { event: { id: EV, status: "open" }, lanes: [{ id: "l1", no_award_reason: "[Sintético] sin cobertura", invitations: [] }] };
    expect(await pasa(archivar, det)).toMatchObject({ code: "EVENTO_CON_DESIERTAS", mensaje: MOTIVO_ARCHIVAR_DESIERTA, escribio: false });
    expect(await pasa(archivar, { ...det, lanes: [{ id: "l1", no_award_at: "2026-12-04T10:00:00Z", invitations: [] }] })).toMatchObject({ code: "EVENTO_CON_DESIERTAS", escribio: false });
  });
  it("un archivado con rutas decididas no se restaura; sin ellas, sí", async () => {
    const restaurar = { action: "update_rfx_event", event_id: EV, patch: { status: "draft" }, expected_status: "archived" };
    expect(await pasa(restaurar, { event: { id: EV, status: "archived" }, lanes: [{ id: "l1", no_award_reason: "x", invitations: [] }] })).toMatchObject({ code: "RESTAURAR_CON_DECISIONES", mensaje: MOTIVO_RESTAURAR_DECIDIDO, escribio: false });
    expect(await pasa(restaurar, { event: { id: EV, status: "archived" }, lanes: [{ id: "l1", invitations: [{ id: "lv", award_role: "backup" }] }] })).toMatchObject({ code: "RESTAURAR_CON_DECISIONES", escribio: false });
    expect(await pasa(restaurar, { event: { id: EV, status: "archived" }, lanes: [{ id: "l1", invitations: [{ id: "lv", award_role: null }] }] })).toMatchObject({ status: 200, escribio: true });
  });
});

// ——— Página del evento ———
const ctx = (rol: Contexto["rol"] = "admin", hoy = HOY): Contexto => ({ rol, hoy, entrega: { estado: "sin_preparar", operationId: null, error: null } });
const part = (carrierId: string, x: Record<string, unknown> = {}) => ({ id: `p-${carrierId}`, carrierId, carrier: `[Sintético] ${carrierId}`, estado: "invitada", versiones: [], rol: null, ...x });
const conOferta = (carrierId: string, x: Record<string, unknown> = {}) => part(carrierId, { estado: "respondio", versiones: [{ numero: 1, tarifaAllIn: 1000, moneda: "USD" }], ...x });
const detalle = (estado: string, plazo: string | null, participaciones: unknown[], x: Record<string, unknown> = {}) =>
  ({ evento: { id: "ev", folio: "RFx-S", nombre: "[Sintético] Evento", shipper: "[Sintético] Shipper", estado, plazo }, rutas: [{ id: "r1", numero: 1, equipo: "Dry Van", participaciones }], avisos: [], ...x }) as unknown as Detalle;
const preseleccionada = (c: string) => part(c, { estado: "preseleccionada" });

describe("A1 y C1 · un borrador listo pide el plazo antes de publicar", () => {
  it("plazo vencido: «Cambiar el plazo», al Administrador", () => {
    const d = detalle("borrador", "2026-12-01", [preseleccionada("a")]);
    const r = recorrido(d, ctx());
    expect(r.actual?.clave).toBe("invitacion");
    expect(r.siguiente).toMatchObject({ accion: ACCION_CAMBIAR_PLAZO, quien: "Administrador", teToca: true });
    expect(r.pasos.find((p) => p.clave === "invitacion")?.detalle).toMatch(/Plazo vencido/);
    expect(bloqueoPublicar(d, HOY)).toMatch(/Cambiar plazo/);
    expect(recorrido(d, ctx("operator")).siguiente.teToca).toBe(false);
  });
  it("sin plazo: «Poner plazo»", () => {
    const d = detalle("borrador", null, [preseleccionada("a")]);
    expect(recorrido(d, ctx()).siguiente.accion).toBe(ACCION_PONER_PLAZO);
    expect(bloqueoPublicar(d, HOY)).toMatch(/Poner plazo/);
  });
  it("con plazo vigente: «Publicar e invitar», como en Hoy y Eventos", () => {
    const d = detalle("borrador", "2026-12-11", [preseleccionada("a")]);
    expect(recorrido(d, ctx()).siguiente.accion).toBe(ACCION_PUBLICAR_E_INVITAR);
    expect(bloqueoPublicar(d, HOY)).toBeNull();
  });
});

describe("A2 · cerrado sin haber invitado ya no pide invitar", () => {
  it("el paso actual es archivar, con una sola etapa en curso", () => {
    const r = recorrido(detalle("cerrado", "2026-12-02", [preseleccionada("a"), preseleccionada("b")]), ctx());
    expect(r.actual?.clave).toBe("adjudicar");
    expect(r.siguiente.accion).toBe(ACCION_SIN_OFERTAS);
    expect(r.siguiente.porque).toMatch(/chat de Fr8Bid/);
    expect(r.pasos.filter((p) => p.estado === "actual").map((p) => p.clave)).toEqual(["adjudicar"]);
    expect(r.pasos.find((p) => p.clave === "invitacion")).toMatchObject({ estado: "pendiente", detalle: "Nadie invitado · ya cerró a ofertas" });
  });
  it("cerrado sin rutas tampoco pide agregarlas", () => {
    const d = { ...detalle("cerrado", "2026-12-02", []), rutas: [] } as Detalle;
    expect(recorrido(d, ctx()).actual?.clave).toBe("adjudicar");
  });
});

describe("A4 · todos declinaron o archivado no es «Recorrido completo»", () => {
  it("abierto y todos declinaron: sumar carriers o archivar, en Ofertas", () => {
    const r = recorrido(detalle("abierto", "2026-12-11", [part("a", { estado: "declino" }), part("b", { estado: "declino" })]), ctx());
    expect(r.actual?.clave).toBe("ofertas");
    expect(r.siguiente).toMatchObject({ accion: ACCION_TODOS_DECLINARON, quien: "Administrador", teToca: true });
    expect(r.pasos.find((p) => p.clave === "ofertas")?.detalle).toBe("Los 2 invitados declinaron");
  });
  it("la tarjeta del siguiente paso sale aunque ya estés en Ofertas: la salida está en una ficha", () => {
    const r = recorrido(detalle("abierto", "2026-12-11", [part("a", { estado: "declino" })]), ctx());
    expect(avisoSiguiente(r, true, ["Cierra hoy sin ofertas", ACCION_TODOS_DECLINARON])).toBe("tarjeta");
    expect(avisoSiguiente(recorrido(detalle("abierto", "2026-12-11", [part("a")]), ctx()), true, ["Cierra hoy sin ofertas", ACCION_TODOS_DECLINARON])).toBe("linea");
  });
  it("si cierra hoy manda el reloj, como antes", () => {
    const r = recorrido(detalle("abierto", HOY, [part("a", { estado: "declino" })]), ctx());
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.porque).toMatch(/Todos declinaron/);
  });
  it("archivado: lo dice, sin «te toca»", () => {
    const r = recorrido(detalle("archivado", "2026-12-11", [conOferta("a")]), ctx());
    expect(r.actual).toBeNull();
    expect(r.siguiente).toMatchObject({ accion: ACCION_ARCHIVADO, quien: "Nadie", teToca: false });
    expect(r.siguiente.clave).toBeUndefined();
  });
});

describe("D3 · restaurado con invitaciones enviadas pide publicar de nuevo", () => {
  it("dice «Publicar de nuevo» y no «0 por aprobar y enviar»", () => {
    const r = recorrido(detalle("borrador", "2026-12-11", [conOferta("a"), part("b")]), ctx());
    expect(r.siguiente.accion).toBe(ACCION_PUBLICAR_DE_NUEVO);
    expect(r.pasos.find((p) => p.clave === "invitacion")?.detalle).toBe("2 carriers invitados · falta publicarlo de nuevo");
  });
  it("con el plazo vencido, primero el plazo", () => {
    expect(recorrido(detalle("borrador", "2026-12-03", [conOferta("a")]), ctx()).siguiente.accion).toBe(ACCION_CAMBIAR_PLAZO);
  });
});

describe("A5 · bloqueoArchivar sigue al servidor", () => {
  it("con primario, respaldo, desierta o entregado no se archiva; sin decidir, sí", () => {
    const desierta = { ...detalle("cerrado", "2026-12-03", [conOferta("a")]) } as Detalle;
    desierta.rutas = [{ ...desierta.rutas[0], desiertaMotivo: "[Sintético] sin cobertura" }];
    expect(bloqueoArchivar(desierta)).toBe(MOTIVO_ARCHIVAR_DESIERTA);
    expect(bloqueoRestaurar({ ...desierta, evento: { ...desierta.evento, estado: "archivado" } } as Detalle)).toBe(MOTIVO_RESTAURAR_DECIDIDO);
    expect(bloqueoRestaurar(detalle("archivado", "2026-12-03", [conOferta("a")]))).toBeNull();
    const archivadoDecidido = recorrido({ ...desierta, evento: { ...desierta.evento, estado: "archivado" } } as Detalle, ctx());
    expect(archivadoDecidido.siguiente.porque).not.toMatch(/Restáuralo/);
    expect(bloqueoArchivar(detalle("cerrado", "2026-12-03", [conOferta("a", { rol: "primario" })]))).toBe(MOTIVO_ARCHIVAR_ADJUDICADO);
    expect(bloqueoArchivar(detalle("cerrado", "2026-12-03", [conOferta("a", { rol: "respaldo" })]))).toBe(MOTIVO_ARCHIVAR_ADJUDICADO);
    expect(bloqueoArchivar(detalle("adjudicado", "2026-12-03", [conOferta("a")]))).toMatch(/entregado/);
    expect(bloqueoArchivar(detalle("archivado", "2026-12-03", []))).toMatch(/ya está archivado/);
    expect(bloqueoArchivar(detalle("cerrado", "2026-12-03", [conOferta("a")]))).toBeNull();
    expect(bloqueoArchivar(detalle("abierto", "2026-12-11", [part("a")]))).toBeNull();
  });
});

describe("B5 y B6 · listas", () => {
  it("la fecha de cierre sale de la nota de Fr8Bid, no del plazo movido a ayer", () => {
    const fila = { id: "x", rfx_id: "RFx-S", name: "[Sintético] Cerrado a mano", customer: "[Sintético]", status: "open", due_date: "2026-12-03", bid_count: 0, invitation_count: 3, notes: "[Fr8Bid] Cerrado a ofertas el 2026-12-04 · plazo original 2026-12-14" };
    const [e] = resumenes({ rows: [fila] }, HOY);
    expect(e.cierre).toEqual({ el: "2026-12-04", plazoOriginal: "2026-12-14" });
    const [sinNota] = resumenes({ rows: [{ ...fila, notes: null }] }, HOY);
    expect(sinNota.cierre).toBeNull();
    // Una marca de un cierre anterior (se reabrió y volvió a cerrar o a vencer) no se muestra.
    const [vieja] = resumenes({ rows: [{ ...fila, due_date: "2026-12-02", notes: "[Fr8Bid] Cerrado a ofertas el 2026-11-20 · plazo original 2026-11-30" }] }, HOY);
    expect(vieja.cierre).toBeNull();
  });
  it("rutas y carriers de un borrador son del Operador, como en la página; el Administrador también los ve en «Te toca»", () => {
    const base = { id: "e", folio: "RFx-1", nombre: "[Sintético] Borrador", shipper: "[Sintético]", estado: "borrador" as const, plazo: "2026-12-11", prueba: false, rutas: [], ofertas: 0, participaciones: 0 };
    expect(siguiente(base, HOY)).toEqual({ accion: "Agregar rutas", quien: "Operador" });
    expect(siguiente({ ...base, numRutas: 2 }, HOY)).toEqual({ accion: "Elegir carriers", quien: "Operador" });
    expect(grupoDe(base, HOY, true)).toBe("te_toca");
    expect(siguiente({ ...base, numRutas: 2, participaciones: 3 }, HOY)).toEqual({ accion: ACCION_PUBLICAR_E_INVITAR, quien: "Administrador" });
  });
  it("archivado va a «Archivados», aunque sea de prueba", () => {
    const base = { id: "e", folio: "RFx-1", nombre: "[Sintético] PRUEBA", shipper: "[Sintético]", plazo: HOY, rutas: [], ofertas: 0, participaciones: 0 };
    expect(grupoDe({ ...base, estado: "archivado", prueba: true }, HOY, true)).toBe("archivados");
    expect(grupoDe({ ...base, estado: "archivado", prueba: false }, HOY, false)).toBe("archivados");
    expect(grupoDe({ ...base, estado: "abierto", prueba: true }, HOY, true)).toBe("pruebas");
  });
});

describe("Codex ronda 3 · el lanzamiento de Bidware publica con el mismo candado de plazo", () => {
  async function candado(patch: Record<string, unknown>, det: unknown) {
    const body: Record<string, unknown> = { action: "update_rfx_event", id: EV, patch };
    const r = await candadosDeFuncion(body, "Bearer x", op(det, []));
    return r ? { status: r.status, code: r.body?.code } : { pasa: true, expected_status: body.expected_status };
  }
  it("no publica sin plazo, con el plazo vencido ni con una fecha a medias", async () => {
    expect(await candado({ status: "open" }, borrador("2026-12-01"))).toEqual({ status: 409, code: "PLAZO_VENCIDO" });
    expect(await candado({ status: "open" }, borrador(null))).toEqual({ status: 409, code: "SIN_PLAZO" });
    expect(await candado({ status: "open", due_date: null }, borrador("2026-12-11"))).toEqual({ status: 409, code: "SIN_PLAZO" });
    expect(await candado({ status: "open", due_date: "2026-12-01" }, borrador("2026-12-11"))).toEqual({ status: 409, code: "PLAZO_VENCIDO" });
    expect(await candado({ status: "open", due_date: "2026-12-11basura" }, borrador("2026-12-11"))).toEqual({ status: 400, code: "PLAZO_INVALIDO" });
  });
  it("publica con plazo vigente y deja editar el borrador, incluso quitarle el plazo", async () => {
    expect(await candado({ status: "open" }, borrador(HOY))).toEqual({ pasa: true, expected_status: "draft" });
    expect(await candado({ status: "open", due_date: "2026-12-11" }, borrador("2026-12-01"))).toEqual({ pasa: true, expected_status: "draft" });
    expect(await candado({ due_date: null }, borrador("2026-12-11"))).toEqual({ pasa: true, expected_status: "draft" });
    expect(await candado({ due_date: "2026-12-20" }, borrador("2026-12-01"))).toEqual({ pasa: true, expected_status: "draft" });
    expect(await candado({ due_date: "20-12-2026" }, borrador("2026-12-01"))).toEqual({ status: 400, code: "PLAZO_INVALIDO" });
  });
});

describe("Codex ronda 3 · la fecha de cierre es la del cierre actual", () => {
  it("la marca solo vale si el plazo es el día anterior a su fecha", () => {
    const nota = "[Fr8Bid] Cerrado a ofertas el 2026-12-04 · plazo original 2026-12-14";
    expect(cierreVigente(nota, "2026-12-03")).toEqual({ el: "2026-12-04", plazoOriginal: "2026-12-14" });
    expect(cierreVigente(nota, "2026-12-03T23:59:00Z")).not.toBeNull();
    expect(cierreVigente(nota, "2026-12-20")).toBeNull();
    expect(cierreVigente(nota, null)).toBeNull();
    expect(cierreVigente(null, "2026-12-03")).toBeNull();
  });
  it("cerrar dos veces conserva el plazo original; cerrar tras reabrir escribe el cierre nuevo", () => {
    const primera = notasConCierre("[Sintético] nota del equipo", "2026-12-04", "2026-12-14");
    expect(primera).toBe("[Sintético] nota del equipo\n[Fr8Bid] Cerrado a ofertas el 2026-12-04 · plazo original 2026-12-14");
    // Doble clic: el plazo leído ya es ayer; la marca se queda como estaba.
    expect(notasConCierre(primera, "2026-12-04", "2026-12-03")).toBe(primera);
    // Se reabrió hasta el 20 y se vuelve a cerrar el 10: una sola marca, la de ahora.
    const segunda = notasConCierre(primera, "2026-12-10", "2026-12-20");
    expect(segunda).toBe("[Sintético] nota del equipo\n[Fr8Bid] Cerrado a ofertas el 2026-12-10 · plazo original 2026-12-20");
    expect(cierreVigente(segunda, "2026-12-09")).toEqual({ el: "2026-12-10", plazoOriginal: "2026-12-20" });
  });
});

describe("Codex ronda 4 · fallar cerrado con datos incompletos", () => {
  const archivar = { action: "archive_rfx_event", id: EV, confirmed: true, confirmation_action: "archive_rfx_event" };
  const restaurar = { action: "update_rfx_event", event_id: EV, patch: { status: "draft" }, expected_status: "archived" };
  it("sin la lista de rutas o de invitaciones no se archiva ni se restaura", async () => {
    for (const lanes of [undefined, null, "x", [{ id: "l1" }], [{ id: "l1", invitations: null }]]) {
      expect(await pasa(archivar, { event: { id: EV, status: "open", due_date: "2026-12-01" }, lanes })).toMatchObject({ status: 504, code: "SIN_RESPUESTA", escribio: false });
      expect(await pasa(restaurar, { event: { id: EV, status: "archived", due_date: "2026-12-01" }, lanes })).toMatchObject({ status: 504, code: "SIN_RESPUESTA", escribio: false });
    }
    const completo = { lanes: [{ id: "l1", invitations: [] }] };
    expect(await pasa(archivar, { event: { id: EV, status: "open", due_date: "2026-12-01" }, ...completo })).toMatchObject({ status: 200, escribio: true });
    expect(await pasa(restaurar, { event: { id: EV, status: "archived", due_date: "2026-12-01" }, ...completo })).toMatchObject({ status: 200, escribio: true });
  });
  it("una marca de cierre con fechas que no existen se ignora sin romper la lista", () => {
    expect(cierreVigente("[Fr8Bid] Cerrado a ofertas el 2026-99-99 · plazo original 2026-12-14", "2026-12-03")).toBeNull();
    expect(cierreVigente("[Fr8Bid] Cerrado a ofertas el 2026-12-04 · plazo original 2026-02-30", "2026-12-03")).toBeNull();
    const fila = { id: "x", rfx_id: "RFx-S", name: "[Sintético] Nota editada", customer: "[Sintético]", status: "open", due_date: "2026-12-03", bid_count: 0, invitation_count: 3, notes: "[Fr8Bid] Cerrado a ofertas el 2026-99-99 · plazo original sin plazo" };
    expect(resumenes({ rows: [fila] }, HOY)[0].cierre).toBeNull();
    // Cerrar con una marca dañada la reemplaza por la buena.
    expect(notasConCierre(fila.notes, "2026-12-04", "2026-12-14")).toBe("[Fr8Bid] Cerrado a ofertas el 2026-12-04 · plazo original 2026-12-14");
  });
});
