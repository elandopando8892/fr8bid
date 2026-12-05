// R2 de la revisión general (4-dic-2026): la lista dice lo mismo que la página del
// evento porque el listado de Rateware (rateware #253) ya trae respuestas,
// invitaciones y entrega. Datos [Sintético].
import { describe, expect, it } from "vitest";
import { avanceDelListado, resumenes } from "../src/cliente/mapear";
import {
  ACCION_ENVIAR_INVITACIONES,
  ACCION_RECORRIDO_COMPLETO,
  botonFila,
  grupoDe,
  porInvitar,
  quePasa,
  siguiente,
  sinRevisar
} from "../src/ui/eventosVista";
import { ACCION_HOY_POR_INVITAR, ACCION_HOY_REVISAR, ACCION_PUBLICAR_DE_NUEVO, ACCION_TODOS_DECLINARON } from "../src/dominio/recorrido";
import type { AvanceEvento, ResumenEvento } from "../src/dominio/tipos";

const HOY = "2026-12-04";
const fecha = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");
const avance = (x: Partial<AvanceEvento> = {}): AvanceEvento => ({
  declinaron: 0, sinResponder: 0, puedeCerrar: false, invitados: 0, sinInvitar: 0, sinInvitarRevisados: 0, entregado: false, avisosPendientes: null, ...x
});
const evento = (x: Partial<ResumenEvento> = {}): ResumenEvento => ({
  id: "e1", folio: "RFx-S1", nombre: "[Sintético] Evento", shipper: "[Sintético]", estado: "abierto", plazo: "2026-12-20", prueba: false,
  rutas: ["A → B · Dry Van"], ofertas: 0, participaciones: 4, ...x
});

describe("R2 · el listado de Rateware trae los campos nuevos", () => {
  const fila = {
    declined_count: 2, pending_response_count: 1, can_close: false, invited_carrier_count: 3, uninvited_carrier_count: 1,
    uninvited_reviewed_carrier_count: 1, handoff_confirmed: false, award_notice_pending_count: 0
  };
  it("se leen tal cual", () => {
    expect(avanceDelListado({ ...fila, handoff_confirmed: undefined })?.entregado).toBeNull();
    expect(avanceDelListado(fila)).toEqual({
      declinaron: 2, sinResponder: 1, puedeCerrar: false, invitados: 3, sinInvitar: 1, sinInvitarRevisados: 1, entregado: false, avisosPendientes: 0
    });
  });
  it("sin alguno de los campos (producción hasta que se despliegue Rateware) no se inventa nada", () => {
    expect(avanceDelListado({})).toBeNull();
    for (const k of ["declined_count", "pending_response_count", "can_close", "invited_carrier_count", "uninvited_carrier_count"])
      expect(avanceDelListado({ ...fila, [k]: undefined })).toBeNull();
    expect(avanceDelListado({ ...fila, declined_count: "2" })).toBeNull();
    expect(avanceDelListado({ ...fila, pending_response_count: -1 })).toBeNull();
    expect(avanceDelListado({ ...fila, can_close: "true" })).toBeNull();
  });
  it("desconocido no es cero: revisiones y avisos sin leer quedan en null", () => {
    expect(avanceDelListado({ ...fila, uninvited_reviewed_carrier_count: null, award_notice_pending_count: null })).toMatchObject({
      sinInvitarRevisados: null, avisosPendientes: null
    });
    expect(avanceDelListado({ ...fila, uninvited_reviewed_carrier_count: undefined, award_notice_pending_count: undefined })).toMatchObject({
      sinInvitarRevisados: null, avisosPendientes: null
    });
  });
  it("resumenes() lo deja en cada evento, y null si el listado es el de antes", () => {
    const base = { id: "11111111-1111-4111-8111-111111111111", rfx_id: "RFx-S", name: "[Sintético] x", status: "open", due_date: "2026-12-20", bid_count: 0, invitation_count: 3 };
    expect(resumenes({ rows: [{ ...base, ...fila }] }, HOY)[0].avance).toMatchObject({ declinaron: 2, invitados: 3 });
    expect(resumenes({ rows: [base] }, HOY)[0].avance).toBeNull();
  });
});

describe("R2 · abierto: la lista dice lo que dice la página", () => {
  it("con carriers elegidos y revisados sin invitar: «Enviar las invitaciones», no «Esperar ofertas»", () => {
    const e = evento({ avance: avance({ sinInvitar: 2, sinInvitarRevisados: 2 }) });
    expect(siguiente(e, HOY)).toEqual({ accion: ACCION_ENVIAR_INVITACIONES, quien: "Administrador" });
    expect(quePasa(e, fecha, HOY)).toBe("2 carriers por invitar · cierra 2026-12-20.");
    expect(botonFila(e, HOY)).toBe("Enviar invitaciones");
    expect(grupoDe(e, HOY, true)).toBe("te_toca");
    expect(grupoDe(e, HOY, false)).toBeNull();
  });
  it("sin revisiones leídas cuentan todos los elegidos; con revisiones, solo los revisados", () => {
    expect(porInvitar(avance({ sinInvitar: 3, sinInvitarRevisados: null }))).toBe(3);
    expect(porInvitar(avance({ sinInvitar: 3, sinInvitarRevisados: 1 }))).toBe(1);
    expect(sinRevisar(avance({ sinInvitar: 3, sinInvitarRevisados: null }))).toBe(0);
    expect(sinRevisar(avance({ sinInvitar: 3, sinInvitarRevisados: 1 }))).toBe(2);
  });
  it("nadie invitado y ninguno revisado: «Revisar N contactos»", () => {
    const e = evento({ avance: avance({ sinInvitar: 3, sinInvitarRevisados: 0 }) });
    expect(siguiente(e, HOY).accion).toBe("Revisar 3 contactos");
    expect(botonFila(e, HOY)).toBe("Revisar contactos");
    expect(quePasa(e, fecha, HOY)).toContain("revisar los contactos");
    expect(siguiente(evento({ avance: avance({ sinInvitar: 1, sinInvitarRevisados: 0 }) }), HOY).accion).toBe("Revisar 1 contacto");
  });
  it("ya hay invitados y los demás no están revisados: se espera, no se revisa (la página da la invitación por hecha)", () => {
    const e = evento({ avance: avance({ invitados: 2, sinResponder: 2, sinInvitar: 1, sinInvitarRevisados: 0 }) });
    expect(siguiente(e, HOY)).toEqual({ accion: "Esperar ofertas", quien: "Carriers" });
    expect(grupoDe(e, HOY, true)).toBe("carriers");
  });
  it("todos declinaron: «Sumar carriers o archivar» y no «Esperar ofertas»", () => {
    const e = evento({ avance: avance({ invitados: 3, declinaron: 4, sinResponder: 0 }) });
    expect(siguiente(e, HOY)).toEqual({ accion: ACCION_TODOS_DECLINARON, quien: "Administrador" });
    expect(quePasa(e, fecha, HOY)).toBe("Los 3 carriers invitados declinaron · cierra 2026-12-20.");
    expect(botonFila(e, HOY)).toBe("Sumar carriers");
    expect(grupoDe(e, HOY, true)).toBe("te_toca");
  });
  it("«puedes cerrar» lo dice Rateware, no la cuenta de ofertas contra invitaciones", () => {
    // 2 ofertas de 4 invitaciones por ruta, pero los demás declinaron: ya puede cerrar.
    const cierra = evento({ ofertas: 2, avance: avance({ invitados: 2, declinaron: 2, puedeCerrar: true }) });
    expect(siguiente(cierra, HOY).accion).toBe("Cerrar a ofertas");
    expect(quePasa(cierra, fecha, HOY)).toBe("2 ofertas · 2 declinaron · respondieron todos los invitados · puedes cerrar.");
    // 4 ofertas de 4, pero falta alguien por invitar: todavía no.
    const espera = evento({ ofertas: 4, avance: avance({ invitados: 2, sinInvitar: 1, sinInvitarRevisados: 1, puedeCerrar: false }) });
    expect(siguiente(espera, HOY).accion).toBe(ACCION_ENVIAR_INVITACIONES);
    // Falta una respuesta: se espera, con las declinaciones a la vista.
    const falta = evento({ ofertas: 1, avance: avance({ invitados: 3, sinResponder: 1, declinaron: 1 }) });
    expect(siguiente(falta, HOY)).toEqual({ accion: "Esperar ofertas", quien: "Carriers" });
    expect(quePasa(falta, fecha, HOY)).toBe("1 oferta de 4 invitaciones · 1 declinó · cierra 2026-12-20.");
  });
  it("sin ningún carrier elegido lo que sigue es elegirlos", () => {
    expect(siguiente(evento({ participaciones: 0, avance: avance() }), HOY)).toEqual({ accion: "Elegir carriers", quien: "Operador" });
  });
  it("participaciones archivadas no cuentan como carriers: se decide con los carriers activos del listado", () => {
    const soloArchivadas = { participaciones: 3, avance: avance() };
    expect(siguiente(evento(soloArchivadas), HOY)).toEqual({ accion: "Elegir carriers", quien: "Operador" });
    expect(siguiente(evento({ ...soloArchivadas, estado: "borrador" }), HOY)).toEqual({ accion: "Elegir carriers", quien: "Operador" });
    // Sin los campos nuevos, la lista cuenta como antes.
    expect(siguiente(evento({ participaciones: 3 }), HOY).accion).toBe("Esperar ofertas");
  });
  it("cierra hoy sin ofertas: invitar o revisar sigue siendo el paso; con invitados, insistir", () => {
    const hoy = evento({ plazo: HOY });
    expect(siguiente({ ...hoy, avance: avance({ sinInvitar: 2, sinInvitarRevisados: 2 }) }, HOY).accion).toBe(ACCION_HOY_POR_INVITAR);
    expect(siguiente({ ...hoy, avance: avance({ sinInvitar: 2, sinInvitarRevisados: 0 }) }, HOY).accion).toBe(ACCION_HOY_REVISAR);
    expect(botonFila({ ...hoy, avance: avance({ sinInvitar: 2, sinInvitarRevisados: 2 }) }, HOY)).toBe("Ir a invitar");
    expect(botonFila({ ...hoy, avance: avance({ sinInvitar: 2, sinInvitarRevisados: 0 }) }, HOY)).toBe("Revisar contactos");
    expect(siguiente({ ...hoy, avance: avance({ invitados: 2, sinResponder: 2 }) }, HOY).accion).toBe("Cierra hoy sin ofertas");
    expect(quePasa({ ...hoy, avance: avance({ sinInvitar: 2, sinInvitarRevisados: 2 }) }, fecha, HOY)).toBe("2 carriers por invitar · cierra hoy.");
  });
  it("sin los campos nuevos la lista es la de antes, también sin carriers elegidos", () => {
    expect(siguiente(evento({ participaciones: 0 }), HOY)).toEqual({ accion: "Esperar ofertas", quien: "Carriers" });
    expect(siguiente(evento({ ofertas: 4, participaciones: 4 }), HOY).accion).toBe("Cerrar a ofertas");
    expect(siguiente(evento({ ofertas: 1, participaciones: 4 }), HOY).accion).toBe("Esperar ofertas");
    expect(quePasa(evento({ ofertas: 4, participaciones: 4 }), fecha, HOY)).toBe("4 ofertas de 4 invitaciones · puedes cerrar.");
  });
});

describe("R2 · borrador y entregado", () => {
  const borrador = (x: Partial<ResumenEvento> = {}) => evento({ estado: "borrador", ...x });
  it("restaurado con invitaciones enviadas: «Publicar de nuevo»", () => {
    const e = borrador({ avance: avance({ invitados: 3 }) });
    expect(siguiente(e, HOY).accion).toBe(ACCION_PUBLICAR_DE_NUEVO);
    expect(botonFila(e, HOY)).toBe("Publicar");
    expect(quePasa(e, fecha, HOY)).toBe("3 carriers invitados · falta publicarlo de nuevo.");
  });
  it("el plazo vencido va antes que publicar de nuevo, como en la página", () => {
    expect(siguiente(borrador({ plazo: "2026-12-01", avance: avance({ invitados: 3 }) }), HOY).accion).toBe("Cambiar el plazo");
  });
  it("borrador con carriers sin revisar: «Revisar N contactos»; con revisados, «Publicar e invitar»", () => {
    expect(siguiente(borrador({ avance: avance({ sinInvitar: 2, sinInvitarRevisados: 0 }) }), HOY).accion).toBe("Revisar 2 contactos");
    expect(siguiente(borrador({ avance: avance({ sinInvitar: 2, sinInvitarRevisados: 1 }) }), HOY).accion).toBe("Publicar e invitar");
    expect(siguiente(borrador(), HOY).accion).toBe("Publicar e invitar");
  });
  it("entregado: con todos los avisos aceptados no queda nada; sin saberlo o con pendientes, se avisa", () => {
    const entregado = (x: Partial<AvanceEvento>) => evento({ estado: "adjudicado", avance: avance({ entregado: true, ...x }) });
    expect(siguiente(entregado({ avisosPendientes: 0 }), HOY)).toEqual({ accion: ACCION_RECORRIDO_COMPLETO, quien: "—" });
    expect(quePasa(entregado({ avisosPendientes: 0 }), fecha, HOY)).toBe("Entregado a Rateware y avisados los ganadores.");
    expect(siguiente(entregado({ avisosPendientes: 2 }), HOY).accion).toBe("Avisar a los carriers");
    expect(quePasa(entregado({ avisosPendientes: 2 }), fecha, HOY)).toBe("Entregado a Rateware. Faltan 2 avisos por aprobar.");
    expect(quePasa(entregado({ avisosPendientes: 1 }), fecha, HOY)).toBe("Entregado a Rateware. Falta 1 aviso por aprobar.");
    // Sin saber si ya se entregó, cero avisos no es «completo».
    expect(siguiente(entregado({ entregado: null, avisosPendientes: 0 }), HOY).accion).toBe("Avisar a los carriers");
    expect(siguiente(entregado({ entregado: false, avisosPendientes: 0 }), HOY).accion).toBe("Avisar a los carriers");
    expect(quePasa(entregado({ entregado: null, avisosPendientes: 0 }), fecha, HOY)).toBe("Adjudicado. Confirma la entrega a Rateware y los avisos.");
    // null = desconocido: nunca se toma por cero.
    expect(siguiente(entregado({ avisosPendientes: null }), HOY).accion).toBe("Avisar a los carriers");
    expect(quePasa(entregado({ avisosPendientes: null }), fecha, HOY)).toBe("Adjudicado. Confirma la entrega a Rateware y los avisos.");
    expect(grupoDe(entregado({ avisosPendientes: 0 }), HOY, true)).toBe("entregados");
  });
});
