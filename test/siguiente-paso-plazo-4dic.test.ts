// P1 de la comparación con Fr8Link (4-dic-2026): el siguiente paso mira el plazo.
// Mapposa y O-I cerraban ese día y la página pedía «Enviar las invitaciones» o «Esperar ofertas».
import { describe, expect, it } from "vitest";
import { recorrido, urgenciaDePlazo, type Contexto } from "../src/dominio/recorrido";
import { resumenes } from "../src/cliente/mapear";
import type { Detalle, ResumenEvento } from "../src/dominio/tipos";
import { ACCION_CIERRA_HOY, ACCION_INSISTIR, ACCION_INVITAR_URGENTE, avisoSiguiente, botonFila, fichaCierraHoy, grupoDe, porUrgenciaEn, quePasa, siguiente } from "../src/ui/eventosVista";
import { ACCION_SIN_OFERTAS, ACCION_HOY_SIN_OFERTAS, ACCION_HOY_POR_INVITAR, ACCION_HOY_ELEGIR, ACCION_HOY_REVISAR } from "../src/dominio/recorrido";
import { tarjetaSinEvento } from "../src/ui/Hoy";
import { seguimiento } from "../src/dominio/seguimiento";

const HOY = "2026-12-04";
const ctx = (rol: Contexto["rol"] = "admin"): Contexto => ({ rol, hoy: HOY, entrega: { estado: "sin_preparar" } as Contexto["entrega"] });
const part = (carrierId: string, x: Record<string, unknown> = {}) => ({ id: `p-${carrierId}`, carrierId, carrier: `[Sintético] ${carrierId}`, estado: "invitada", versiones: [], rol: null, ...x });
const conOferta = (carrierId: string) => part(carrierId, { estado: "respondio", versiones: [{ numero: 1, tarifa: 1000, moneda: "USD" }] });
const detalle = (plazo: string, participaciones: unknown[], estado = "abierto") =>
  ({ evento: { id: "ev", folio: "RFx-S", nombre: "[Sintético] Evento", shipper: "[Sintético] Shipper", estado, plazo }, rutas: [{ id: "r1", numero: 1, equipo: "Dry Van", participaciones }], avisos: [] }) as unknown as Detalle;
const ev = (x: Partial<ResumenEvento>): ResumenEvento => ({ id: "e", folio: "RFx-1", nombre: "Evento", shipper: "[Sintético]", estado: "abierto", plazo: HOY, prueba: false, rutas: [], ofertas: 0, participaciones: 4, ...x });
const f = (iso: string | null) => iso ?? "—";

describe("urgencia del plazo", () => {
  it("solo los abiertos con plazo hoy (el vencido ya llega como cerrado)", () => {
    expect(urgenciaDePlazo("abierto", "2026-12-04T23:59:00Z", HOY)).toBe("hoy");
    expect(urgenciaDePlazo("abierto", "2026-12-01", HOY)).toBeNull();
    expect(urgenciaDePlazo("abierto", "2026-12-05", HOY)).toBeNull();
    expect(urgenciaDePlazo("cerrado", "2026-12-01", HOY)).toBeNull();
    expect(urgenciaDePlazo("abierto", null, HOY)).toBeNull();
    expect(urgenciaDePlazo("abierto", "2026-12-01", undefined)).toBeNull();
  });
});

describe("página del evento: el reloj manda", () => {
  it("cierra hoy con ofertas: revisar y cerrar, aunque falte invitar a alguien", () => {
    const r = recorrido(detalle(HOY, [conOferta("a"), part("b"), part("c", { estado: "preseleccionada" })]), ctx());
    expect(r.siguiente.accion).toBe("Cierra hoy: revisa 1 oferta");
    expect(r.siguiente.teToca).toBe(true);
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.clave).toBe("cierre");
    expect(r.siguiente.porque).toMatch(/cierra a ofertas/);
  });
  it("con datos reales, un abierto con plazo pasado llega cerrado y sigue el flujo de siempre", () => {
    const fila = { id: "x", rfx_id: "RFx-S", name: "[Sintético] Vencido", customer: "[Sintético]", status: "open", due_date: "2026-12-01", bid_count: 0, invitation_count: 3 };
    const [vencido] = resumenes({ rows: [fila] }, HOY);
    expect(vencido.estado).toBe("cerrado");
    expect(siguiente(vencido, HOY).accion).toBe(ACCION_SIN_OFERTAS);
    const [hoy] = resumenes({ rows: [{ ...fila, due_date: HOY }] }, HOY);
    expect(hoy.estado).toBe("abierto");
    expect(siguiente(hoy, HOY).accion).toBe(ACCION_INSISTIR);
  });
  it("cierra hoy sin ofertas: Seguimiento y Respuestas, sin archivar ni prometer extender", () => {
    const r = recorrido(detalle(HOY, [part("a"), part("b")]), ctx());
    expect(r.siguiente.accion).toBe("Cierra hoy sin ofertas");
    expect(r.siguiente.clave).toBe("ofertas");
    expect(r.siguiente.porque).toMatch(/Seguimiento/);
    expect(r.siguiente.porque).toMatch(/Respuestas por correo/);
    expect(r.siguiente.porque).not.toMatch(/archív/);
    expect(r.siguiente.porque).not.toMatch(/extiend/i);
    expect(r.siguiente.porque).not.toMatch(/extiend/i);
  });
  it("todos declinaron y cierra hoy: paso urgente visible, sin prometer insistir ni sugerir archivar", () => {
    const r = recorrido(detalle(HOY, [part("a", { estado: "declino" }), part("b", { estado: "declino" })]), ctx());
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.clave).toBe("ofertas");
    expect(r.siguiente.accion).toBe(ACCION_HOY_SIN_OFERTAS);
    expect(r.siguiente.porque).toMatch(/Todos declinaron/);
    expect(r.siguiente.porque).not.toMatch(/insistir|archív/);
  });
  it("cierra hoy sin ofertas con carriers por invitar: invitar sigue siendo el paso y dice que cierra hoy", () => {
    const r = recorrido(detalle(HOY, [part("a"), part("b", { estado: "preseleccionada" })]), ctx());
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.clave).toBe("invitacion");
    // Hoy y Eventos dicen «Cierra hoy sin ofertas»; la página dice lo mismo y qué hacer.
    expect(r.siguiente.accion).toBe(ACCION_HOY_POR_INVITAR);
    expect(r.siguiente.accion.startsWith(ACCION_INSISTIR)).toBe(true);
  });
  it("cierra hoy sin nadie elegido: elegir carriers, urgente y le toca al Administrador (como dicen Hoy y Eventos)", () => {
    const r = recorrido(detalle(HOY, []), ctx());
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.teToca).toBe(true);
    expect(r.siguiente.accion).toBe(ACCION_HOY_ELEGIR);
    expect(siguiente(ev({ participaciones: 0 }), HOY)).toEqual({ accion: ACCION_INVITAR_URGENTE, quien: "Administrador" });
    expect(botonFila(ev({ participaciones: 0 }), HOY)).toBe("Ir a invitar");
  });
  it("cierra hoy y solo quedan carriers sin revisión: revisarlos, con urgencia", () => {
    const d = detalle(HOY, [part("a", { estado: "preseleccionada" })]);
    // Revisión consultada y nadie marcado: «a» no se invita hasta revisarlo.
    (d as unknown as { revisiones: unknown }).revisiones = {};
    const r = recorrido(d, ctx());
    expect(r.siguiente.urgente).toBe(true);
    expect(r.siguiente.accion).toBe(ACCION_HOY_REVISAR);
  });
  it("con plazo futuro no cambia nada", () => {
    const r = recorrido(detalle("2026-12-20", [conOferta("a"), part("b")]), ctx());
    expect(r.siguiente.urgente).toBeUndefined();
    expect(r.siguiente.accion).toBe("Esperar ofertas");
  });
  it("al Operador no le toca cerrar", () => {
    expect(recorrido(detalle(HOY, [conOferta("a"), part("b")]), ctx("operator")).siguiente.teToca).toBe(false);
  });
});

describe("Hoy y Eventos: mismo criterio", () => {
  it("cierra hoy con ofertas sube a «te toca» y el botón dice cuántas revisar", () => {
    const e = ev({ ofertas: 31, participaciones: 344 });
    expect(siguiente(e, HOY).accion).toBe(ACCION_CIERRA_HOY);
    expect(grupoDe(e, HOY, true)).toBe("te_toca");
    expect(botonFila(e, HOY)).toBe("Revisar 31 ofertas");
    expect(quePasa(e, f, HOY)).toBe("31 ofertas de 344 invitaciones · cierra hoy.");
  });
  it("cierra hoy sin ofertas: la fila dice el hecho y solo lleva a revisar", () => {
    expect(siguiente(ev({ ofertas: 0 }), HOY).accion).toBe(ACCION_INSISTIR);
    expect(ACCION_INSISTIR).toBe("Cierra hoy sin ofertas");
    expect(botonFila(ev({ ofertas: 0 }), HOY)).toBe("Revisar");
  });
  it("sin invitaciones ni ofertas sigue tocando invitar, aunque cierre hoy", () => {
    const sinInvitar = ev({ participaciones: 0 });
    expect(siguiente(sinInvitar, HOY).accion).toBe(ACCION_INVITAR_URGENTE);
    expect(grupoDe(sinInvitar, HOY, true)).toBe("te_toca");
    expect(botonFila(sinInvitar, HOY)).toBe("Ir a invitar");
    const r = recorrido(detalle(HOY, [part("a", { estado: "preseleccionada" })]), ctx());
    expect(r.siguiente.clave).toBe("invitacion");
    expect(r.siguiente.accion).toBe(ACCION_HOY_POR_INVITAR);
  });
  it("todas respondieron y cierra hoy: la fila dice las dos cosas", () => {
    expect(quePasa(ev({ ofertas: 4, participaciones: 4 }), f, HOY)).toBe("4 ofertas de 4 invitaciones · cierra hoy, puedes cerrar.");
    expect(quePasa(ev({ ofertas: 4, participaciones: 4, plazo: "2026-12-20" }), f, HOY)).toBe("4 ofertas de 4 invitaciones · puedes cerrar.");
  });
  it("quien no es Administrador lo sigue viendo esperando a los carriers", () => {
    expect(grupoDe(ev({ ofertas: 3 }), HOY, false)).toBe("carriers");
    // Con todas las ofertas dentro ya no se dice «esperando a los carriers» (igual que antes del 4-dic).
    expect(grupoDe(ev({ ofertas: 4, participaciones: 4, plazo: "2026-12-20" }), HOY, false)).toBeNull();
  });
  it("lo que cierra hoy va antes que publicar o cerrar con plazo futuro", () => {
    const xs = [ev({ id: "pub", estado: "borrador", plazo: "2026-12-10" }), ev({ id: "cierra", ofertas: 1 }), ev({ id: "lleno", ofertas: 4, plazo: "2026-12-20" })].sort(porUrgenciaEn(HOY));
    expect(xs.map((x) => x.id)).toEqual(["cierra", "lleno", "pub"]);
  });
  it("sin «hoy» se comporta como antes", () => {
    expect(siguiente(ev({ ofertas: 1 })).accion).toBe("Esperar ofertas");
  });
});

describe("el riel cuenta carriers, no ofertas por ruta", () => {
  it("un carrier con dos rutas cotizadas cuenta una vez («12 de 6» ya no sale)", () => {
    const dos = (id: string) => [conOferta(id), conOferta(id)].map((x, i) => ({ ...x, id: `${x.id}-${i}` }));
    const d = { ...detalle("2026-12-20", []), rutas: [{ id: "r1", numero: 1, equipo: "Dry Van", participaciones: [dos("a")[0], part("b")] }, { id: "r2", numero: 2, equipo: "Dry Van", participaciones: [dos("a")[1], part("b", { id: "p-b2" })] }] } as unknown as Detalle;
    expect(recorrido(d, ctx()).pasos.find((x) => x.clave === "ofertas")?.detalle).toBe("1 de 2 respondieron");
  });
});

describe("Hoy no dice «nada pendiente» antes de leer la bandeja", () => {
  const ok = (tipos: string[], incompletas = 0) => ({ tipo: "ok", datos: { respuestas: tipos.map((tipo) => ({ tipo })), hayMas: false, incompletas } }) as unknown as Parameters<typeof tarjetaSinEvento>[0];
  it("cargando, fallo, con respuestas y vacía", () => {
    expect(tarjetaSinEvento({ tipo: "cargando" }, true)).toBe("cargando");
    expect(tarjetaSinEvento({ tipo: "error", mensaje: "x" } as unknown as Parameters<typeof tarjetaSinEvento>[0], true)).toBe("tranquilo_sin_bandeja");
    expect(tarjetaSinEvento(ok(["oferta", "fallo"]), true)).toBe("respuestas");
    // Lo que la IA no leyó o llegó incompleto también pide atención.
    expect(tarjetaSinEvento(ok(["fallo"]), true)).toBe("respuestas");
    // Lo incompleto no se lista en Respuestas: no se manda ahí.
    expect(tarjetaSinEvento(ok([], 2), true)).toBe("tranquilo");
    expect(tarjetaSinEvento(ok([]), true)).toBe("tranquilo");
    expect(tarjetaSinEvento({ tipo: "cargando" }, false)).toBe("tranquilo");
  });
});

describe("página del evento: lo urgente no se calla", () => {
  it("cierra hoy con ofertas y ya estás en Ofertas: aviso de una línea, no se oculta", () => {
    const r = recorrido(detalle(HOY, [conOferta("a"), part("b")]), ctx());
    expect(avisoSiguiente(r, true, ACCION_HOY_SIN_OFERTAS)).toBe("aviso");
    expect(avisoSiguiente(r, false, ACCION_HOY_SIN_OFERTAS)).toBe("tarjeta");
  });
  it("cierra hoy con invitaciones pendientes y ya estás en Carriers: aviso", () => {
    const r = recorrido(detalle(HOY, [part("a"), part("b", { estado: "preseleccionada" })]), ctx());
    expect(avisoSiguiente(r, true, ACCION_HOY_SIN_OFERTAS)).toBe("aviso");
  });
  it("sin urgencia y ya en el paso: nada; sin ofertas hoy: tarjeta con botón a la ficha", () => {
    expect(avisoSiguiente({ actual: {}, siguiente: { teToca: true, accion: "Cerrar a ofertas" } }, true, ACCION_HOY_SIN_OFERTAS)).toBe("nada");
    const r = recorrido(detalle(HOY, [part("a"), part("b")]), ctx());
    expect(avisoSiguiente(r, true, ACCION_HOY_SIN_OFERTAS)).toBe("tarjeta");
  });
  it("todos declinaron: el botón abre Respuestas por correo, no Seguimiento", () => {
    const declinaron = detalle(HOY, [part("a", { estado: "declino" }), part("b", { estado: "declino" })]);
    expect(fichaCierraHoy(seguimiento(declinaron, HOY).map((x) => x.estado))).toBe("respuestas");
    const esperan = detalle(HOY, [part("a"), part("b", { estado: "declino" })]);
    expect(fichaCierraHoy(seguimiento(esperan, HOY).map((x) => x.estado))).toBe("seguimiento");
  });
  it("rebote o respuesta sin tarifa también llevan a Seguimiento (ahí se atienden)", () => {
    expect(fichaCierraHoy(["rebote", "declino"])).toBe("seguimiento");
    expect(fichaCierraHoy(["respondio"])).toBe("seguimiento");
    expect(fichaCierraHoy([])).toBe("respuestas");
  });
});
