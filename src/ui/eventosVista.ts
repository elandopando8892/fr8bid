// Cómo se presenta un evento en las listas (Hoy y Eventos): qué sigue, a quién
// le toca, en qué grupo cae y cómo se nombra sin repetir ocho rutas.
import { ACCION_CAMBIAR_PLAZO, ACCION_PONER_PLAZO, ACCION_PUBLICAR_DE_NUEVO, ACCION_HOY_POR_INVITAR, ACCION_HOY_REVISAR, ACCION_PUBLICAR_E_INVITAR, ACCION_SIN_OFERTAS, ACCION_TODOS_DECLINARON, hoyMexico, plazoParaPublicar, urgenciaDePlazo } from "../dominio/recorrido";
import type { AvanceEvento, EstadoEvento, ResumenEvento } from "../dominio/tipos";
import type { EstadoSeguimiento } from "../dominio/seguimiento";

export type Siguiente = { accion: string; quien: "Administrador" | "Operador" | "Carriers" | "—" };

// Abierto con el plazo hoy (4-dic): le toca al Administrador revisar
// y cerrar; sin ofertas, revisar seguimiento hoy o archivar si ya venció. Solo acciones que
// la página del evento ofrece. Mismo criterio que la página del evento.
export const ACCION_CIERRA_HOY = "Revisar antes del cierre";
// El resumen no sabe quién declinó ni a quién se puede insistir: la fila solo
// lleva a revisar; la página del evento dice qué se puede hacer.
export const ACCION_INSISTIR = "Cierra hoy sin ofertas";
// Sin invitaciones enviadas: el resumen no sabe si ya hay carriers elegidos
// (invitation_count), así que solo lleva a Carriers e invitación; la página dice
// si toca elegirlos o enviar las invitaciones.
export const ACCION_INVITAR_URGENTE = "Cierra hoy sin invitaciones";

// Igual que la página del evento: abierto con todas las ofertas dentro ya no
// espera a los carriers, le toca al Administrador cerrar. Sin «hoy» no se mira el plazo.
// Borrador (B4): lo que la página del evento pide primero. Sin rutas, agregarlas;
// sin carriers (invitation_count cuenta también los elegidos sin invitar),
// elegirlos; con el plazo vencido o sin plazo, moverlo antes de publicar (A1, C1).
// El listado no sabe si ya se enviaron invitaciones: «Publicar de nuevo» lo dice
// la página de un restaurado.
export const ACCION_AGREGAR_RUTAS = "Agregar rutas";
export const ACCION_ELEGIR_CARRIERS = "Elegir carriers";
// Con los campos nuevos del listado (R2) la lista sabe lo mismo que la página:
// el mismo texto que dice el paso «Invitación» del recorrido.
export const ACCION_ENVIAR_INVITACIONES = "Enviar las invitaciones";
export const ACCION_RECORRIDO_COMPLETO = "Recorrido completo";

// Carriers elegidos que se invitarían ahora (los revisados; sin revisiones leídas, todos,
// como cuenta la página del evento: ahí la invitación decide al enviar), y los que faltan
// por revisar. Igual que porInvitar y sinRevisar del recorrido.
export const porInvitar = (a: AvanceEvento) => a.sinInvitarRevisados ?? a.sinInvitar;
export const sinRevisar = (a: AvanceEvento) => (a.sinInvitarRevisados === null ? 0 : Math.max(0, a.sinInvitar - a.sinInvitarRevisados));
const cuentaContactos = (n: number) => `Revisar ${n} ${n === 1 ? "contacto" : "contactos"}`;
const sinCarriersActivos = (a: AvanceEvento | null) => Boolean(a && a.invitados + a.sinInvitar === 0);
export const esRevisarContactos = (accion: string) => /^Revisar \d+ contactos?$/.test(accion);

export function siguiente(e: ResumenEvento, hoy?: string): Siguiente {
  const av = e.avance ?? null;
  switch (e.estado) {
    case "borrador": {
      // Rutas y carriers son del Operador, como en la página del evento (el Administrador también puede).
      if (!cuantasRutas(e)) return { accion: ACCION_AGREGAR_RUTAS, quien: "Operador" };
      if (!e.participaciones || sinCarriersActivos(av)) return { accion: ACCION_ELEGIR_CARRIERS, quien: "Operador" };
      const plazo = plazoParaPublicar(e.plazo, hoy ?? hoyMexico());
      if (plazo) return { accion: plazo === "vencido" ? ACCION_CAMBIAR_PLAZO : ACCION_PONER_PLAZO, quien: "Administrador" };
      if (av) {
        // Restaurado con invitaciones ya enviadas: falta publicarlo de nuevo (D3).
        if (av.invitados > 0 && porInvitar(av) === 0) return { accion: ACCION_PUBLICAR_DE_NUEVO, quien: "Administrador" };
        if (av.invitados === 0 && porInvitar(av) === 0 && sinRevisar(av) > 0) return { accion: cuentaContactos(sinRevisar(av)), quien: "Administrador" };
      }
      return { accion: ACCION_PUBLICAR_E_INVITAR, quien: "Administrador" };
    }
    case "abierto": {
      const urgencia = urgenciaDePlazo(e.estado, e.plazo, hoy);
      // Sin invitaciones ni ofertas lo urgente es invitar, como en la página del evento.
      if (urgencia && !e.ofertas && !e.participaciones) return { accion: ACCION_INVITAR_URGENTE, quien: "Administrador" };
      // Cierra hoy sin ofertas: si aún hay carriers por invitar o por revisar, eso sigue siendo
      // el paso (la página dice lo mismo); si ya hay invitados, lo que queda es insistir.
      if (urgencia && !e.ofertas && av && !(av.invitados > 0 && porInvitar(av) === 0)) {
        if (porInvitar(av) > 0) return { accion: ACCION_HOY_POR_INVITAR, quien: "Administrador" };
        if (sinRevisar(av) > 0) return { accion: ACCION_HOY_REVISAR, quien: "Administrador" };
      }
      if (urgencia) return { accion: e.ofertas ? (urgencia === "hoy" ? ACCION_CIERRA_HOY : "Cerrar a ofertas") : urgencia === "hoy" ? ACCION_INSISTIR : ACCION_SIN_OFERTAS, quien: "Administrador" };
      // Sin ningún carrier elegido lo que sigue es elegirlos (antes decía «Esperar ofertas»).
      // invitation_count cuenta también las participaciones archivadas: con los campos nuevos manda el conteo de carriers activos.
      if (av && (!e.participaciones || sinCarriersActivos(av))) return { accion: ACCION_ELEGIR_CARRIERS, quien: "Operador" };
      if (av) {
        if (porInvitar(av) > 0) return { accion: ACCION_ENVIAR_INVITACIONES, quien: "Administrador" };
        if (av.invitados === 0 && sinRevisar(av) > 0) return { accion: cuentaContactos(sinRevisar(av)), quien: "Administrador" };
        // Todos los invitados respondieron y todos declinaron: sumar carriers o archivar (A4).
        if (av.invitados > 0 && av.sinResponder === 0 && !e.ofertas) return { accion: ACCION_TODOS_DECLINARON, quien: "Administrador" };
        return av.puedeCerrar ? { accion: "Cerrar a ofertas", quien: "Administrador" } : { accion: "Esperar ofertas", quien: "Carriers" };
      }
      return e.participaciones > 0 && e.ofertas >= e.participaciones ? { accion: "Cerrar a ofertas", quien: "Administrador" } : { accion: "Esperar ofertas", quien: "Carriers" };
    }
    case "cerrado":
      // Sin ofertas no hay a quién adjudicar (la página del evento dice lo mismo).
      return e.ofertas > 0 ? { accion: "Adjudicar y entregar", quien: "Administrador" } : { accion: ACCION_SIN_OFERTAS, quien: "Administrador" };
    case "adjudicado":
      // Todos los avisos de los primarios aceptados: no queda nada por hacer. Sin saberlo (null), se confirma en la página.
      if (av?.entregado === true && av.avisosPendientes === 0) return { accion: ACCION_RECORRIDO_COMPLETO, quien: "—" };
      return { accion: "Avisar a los carriers", quien: "Administrador" };
    default:
      return { accion: "—", quien: "—" };
  }
}

export const ESTADO_EVENTO: Record<EstadoEvento, { texto: string; tono: "" | "ok" | "warn" | "info" | "err" }> = {
  borrador: { texto: "Borrador", tono: "" },
  abierto: { texto: "Abierto", tono: "info" },
  cerrado: { texto: "Cerrado a ofertas", tono: "warn" },
  adjudicado: { texto: "Entregado", tono: "ok" },
  archivado: { texto: "Archivado", tono: "" }
};

// Un borrador cuyo plazo ya pasó no es trabajo de hoy: queda aparte.
export const borradorVencido = (e: ResumenEvento, hoy: string) => e.estado === "borrador" && !!e.plazo && e.plazo.slice(0, 10) < hoy;

// Lo urgente primero: adjudicar, cerrar, avisar y al final publicar. Dentro de
// cada grupo, el plazo más cercano; al adjudicar, el que cerró más reciente
// (sus ofertas siguen vigentes; uno cerrado hace meses no tapa al de esta
// semana, recorrido como Administrador 24-nov-2026).
const PRIORIDAD: Record<string, number> = { "Adjudicar y entregar": 0, [ACCION_CIERRA_HOY]: 0.5, "Cerrar a ofertas": 1, [ACCION_INVITAR_URGENTE]: 1.1, [ACCION_HOY_POR_INVITAR]: 1.1, [ACCION_HOY_REVISAR]: 1.1, [ACCION_INSISTIR]: 1.2, [ACCION_SIN_OFERTAS]: 1.5, "Avisar a los carriers": 2, [ACCION_TODOS_DECLINARON]: 1.6, [ACCION_ENVIAR_INVITACIONES]: 2.5, [ACCION_PUBLICAR_E_INVITAR]: 3, [ACCION_PUBLICAR_DE_NUEVO]: 3, [ACCION_CAMBIAR_PLAZO]: 3, [ACCION_PONER_PLAZO]: 3, [ACCION_ELEGIR_CARRIERS]: 3.1, [ACCION_AGREGAR_RUTAS]: 3.2 };
const prioridad = (accion: string) => (esRevisarContactos(accion) ? 2.6 : PRIORIDAD[accion] ?? 9);
export function porUrgencia(a: ResumenEvento, b: ResumenEvento) {
  return porUrgenciaEn()(a, b);
}
// Con «hoy», los que cierran hoy o ya vencieron suben antes que cerrar o publicar.
export const porUrgenciaEn = (hoy?: string) => (a: ResumenEvento, b: ResumenEvento) => {
  const pa = prioridad(siguiente(a, hoy).accion);
  const pb = prioridad(siguiente(b, hoy).accion);
  if (pa !== pb) return pa - pb;
  if (pa === PRIORIDAD["Adjudicar y entregar"]) return (b.plazo || "").localeCompare(a.plazo || "");
  return (a.plazo || "9999").localeCompare(b.plazo || "9999");
};

export type Grupo = "te_toca" | "carriers" | "entregados" | "borradores_viejos" | "pruebas" | "archivados" | "todos";

export function grupoDe(e: ResumenEvento, hoy: string, esAdmin: boolean): Exclude<Grupo, "todos"> | null {
  // Archivado va aparte, aunque sea de prueba: ya salió de las listas activas (B6).
  if (e.estado === "archivado") return "archivados";
  if (e.prueba) return "pruebas";
  if (borradorVencido(e, hoy)) return "borradores_viejos";
  if (e.estado === "adjudicado") return "entregados";
  // El plazo solo reordena el trabajo del Administrador; los demás ven lo de antes.
  const sig = siguiente(e, esAdmin ? hoy : undefined);
  if (e.estado === "abierto" && sig.quien === "Carriers") return "carriers";
  // El Administrador también hace lo del Operador (misma regla que «te toca» en la página).
  if (esAdmin && (sig.quien === "Administrador" || sig.quien === "Operador")) return "te_toca";
  return null;
}

// «Monterrey, NL → Dallas, TX · Dry Van» → «Monterrey → Dallas».
const ciudad = (x: string) => x.split(",")[0].trim();
export function resumenRutas(rutas: string[]): string {
  const pares = rutas.map((r) => r.split(" · ")[0]).map((r) => r.split("→").map((x) => x.trim()));
  if (!pares.length) return "";
  if (pares.length === 1) return pares[0].join(" → ");
  const lista = (xs: string[]) => {
    const u = [...new Set(xs.map(ciudad))];
    return u.length > 2 ? `${u.slice(0, 2).join(", ")} +${u.length - 2}` : u.join(", ");
  };
  return `${lista(pares.map((p) => p[0] ?? ""))} → ${lista(pares.map((p) => p[1] ?? ""))}`;
}

// Nombres que Rateware deja a medias en los spots sin ruta («Spot — → — · …»).
// Es el mismo nombre en Hoy, en Eventos y en la página del evento.
export function nombreEvento(e: Pick<ResumenEvento, "nombre" | "shipper" | "folio">): string {
  const n = e.nombre.replace(/—\s*→\s*—/g, "ruta sin capturar").trim();
  if (!n || /^Spot\s+ruta sin capturar/i.test(n)) return e.shipper && e.shipper !== "—" ? `${e.shipper} · spot sin ruta` : n || e.folio;
  return n;
}

// Los eventos creados desde el chat llevan un UUID en el folio
// («FR8-ec3eecfc-8424-…»): se muestra solo su primer bloque.
export function folioCorto(folio: string): string {
  const m = /^(FR8-)?([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(folio.trim());
  return m ? `${m[1] ?? ""}${m[2].toUpperCase()}` : folio;
}

// El shipper como dato aparte, solo si hay uno y el nombre no lo dice ya.
export function shipperAparte(e: Pick<ResumenEvento, "nombre" | "shipper" | "folio">): string | null {
  const s = e.shipper?.trim();
  if (!s || s === "—") return null;
  return nombreEvento(e).toLowerCase().includes(s.toLowerCase()) ? null : s;
}

export function cuantasRutas(e: ResumenEvento): number {
  return e.rutas.length || e.numRutas || 0;
}

const carriers = (n: number) => `${n} ${n === 1 ? "carrier" : "carriers"}`;

// Fila de Eventos (rediseño 25-nov): una frase de qué pasa y un solo botón.
export function quePasa(e: ResumenEvento, fecha: (iso: string | null) => string, hoy?: string): string {
  const urgencia = urgenciaDePlazo(e.estado, e.plazo, hoy);
  // Sin plazo se dice, no «cierra —» (C1).
  const cierra = urgencia ? "cierra hoy" : e.plazo ? `cierra ${fecha(e.plazo)}` : "sin plazo";
  const ofertas = `${e.ofertas.toLocaleString("es-MX")} ${e.ofertas === 1 ? "oferta" : "ofertas"}`;
  switch (e.estado) {
    case "borrador": {
      const plazo = plazoParaPublicar(e.plazo, hoy ?? hoyMexico());
      const av = e.avance ?? null;
      if (!plazo && av && siguiente(e, hoy).accion === ACCION_PUBLICAR_DE_NUEVO)
        return `${carriers(av.invitados)} invitados · falta publicarlo de nuevo.`;
      if (!plazo && av && esRevisarContactos(siguiente(e, hoy).accion)) return "Sin publicar. Faltan revisar los contactos de los carriers.";
      return plazo === "sin_plazo" ? "Sin publicar y sin plazo." : plazo === "vencido" ? `Sin publicar. El plazo (${fecha(e.plazo)}) ya pasó.` : `Sin publicar. Plazo ${fecha(e.plazo)}.`;
    }
    case "abierto": {
      const av = e.avance ?? null;
      if (av) {
        // Mismo diagnóstico que la página del evento (R2): lo dicen los datos del listado.
        const s = siguiente(e, hoy).accion;
        const declinaron = av.declinaron ? ` · ${av.declinaron} ${av.declinaron === 1 ? "declinó" : "declinaron"}` : "";
        if (s === ACCION_ENVIAR_INVITACIONES || s === ACCION_HOY_POR_INVITAR) return `${carriers(porInvitar(av))} por invitar · ${cierra}.`;
        if (s === ACCION_HOY_REVISAR) return `Faltan revisar los contactos de los carriers · ${cierra}.`;
        if (esRevisarContactos(s)) return `Faltan revisar los contactos de los carriers · ${cierra}.`;
        if (s === ACCION_TODOS_DECLINARON) return `Los ${carriers(av.invitados)} invitados declinaron · ${cierra}.`;
        if (s === "Cerrar a ofertas") return `${ofertas}${declinaron} · respondieron todos los invitados · ${urgencia ? `${cierra}, ` : ""}puedes cerrar.`;
        if (s === "Esperar ofertas") return `${ofertas} de ${e.participaciones.toLocaleString("es-MX")} ${e.participaciones === 1 ? "invitación" : "invitaciones"}${declinaron} · ${cierra}.`;
      }
      if (e.participaciones > 0 && e.ofertas >= e.participaciones) return `${ofertas} de ${e.participaciones.toLocaleString("es-MX")} ${e.participaciones === 1 ? "invitación" : "invitaciones"} · ${urgencia ? `${cierra}, ` : ""}puedes cerrar.`;
      // participaciones = invitaciones por carrier y ruta, no ofertas esperadas.
      if (!e.participaciones) return `Sin invitaciones todavía · ${cierra}.`;
      return `${ofertas} de ${e.participaciones.toLocaleString("es-MX")} ${e.participaciones === 1 ? "invitación" : "invitaciones"} · ${cierra}.`;
    }
    case "cerrado": {
      // e.plazo no es la fecha de cierre: cerrar a mano lo mueve a ayer (B5). La
      // fecha sale de la nota de cierre si el listado la trae; si no, no se dice.
      const cerro = e.cierre ? ` · cerrado el ${fecha(e.cierre.el)}` : "";
      return e.ofertas ? `${ofertas}${cerro}. Elige primario y respaldo.` : `Cerrado sin ofertas${cerro}.`;
    }
    case "adjudicado":
      // Sin los campos nuevos el listado no trae los avisos: se confirman en la página del evento.
      if (e.avance?.entregado === true && e.avance.avisosPendientes === 0) return "Entregado a Rateware y avisados los ganadores.";
      if (e.avance?.entregado === true && e.avance.avisosPendientes) return `Entregado a Rateware. ${e.avance.avisosPendientes === 1 ? "Falta 1 aviso" : `Faltan ${e.avance.avisosPendientes} avisos`} por aprobar.`;
      return "Adjudicado. Confirma la entrega a Rateware y los avisos.";
    default:
      return "Archivado.";
  }
}

export function botonFila(e: ResumenEvento, hoy?: string): string {
  const accion = siguiente(e, hoy).accion;
  if (esRevisarContactos(accion)) return "Revisar contactos";
  switch (accion) {
    case ACCION_CIERRA_HOY:
      return `Revisar ${e.ofertas.toLocaleString("es-MX")} ${e.ofertas === 1 ? "oferta" : "ofertas"}`;
    case ACCION_INSISTIR:
      return "Revisar";
    case ACCION_PUBLICAR_E_INVITAR:
      return "Invitar";
    case ACCION_PUBLICAR_DE_NUEVO:
      return "Publicar";
    case ACCION_CAMBIAR_PLAZO:
      return "Cambiar plazo";
    case ACCION_PONER_PLAZO:
      return "Poner plazo";
    case ACCION_ELEGIR_CARRIERS:
      return "Elegir carriers";
    case ACCION_AGREGAR_RUTAS:
      return "Agregar rutas";
    case ACCION_ENVIAR_INVITACIONES:
      return "Enviar invitaciones";
    case ACCION_TODOS_DECLINARON:
      return "Sumar carriers";
    case ACCION_RECORRIDO_COMPLETO:
      return "Ver";
    case ACCION_INVITAR_URGENTE:
    case ACCION_HOY_POR_INVITAR:
      // Puede faltar elegirlos o solo enviarlas: la página del evento lo dice.
      return "Ir a invitar";
    case ACCION_HOY_REVISAR:
      return "Revisar contactos";
    case "Cerrar a ofertas":
      return "Cerrar a ofertas";
    case "Esperar ofertas":
      return "Ver ofertas";
    case "Adjudicar y entregar":
      return "Adjudicar";
    case ACCION_SIN_OFERTAS:
      return "Archivar";
    case "Avisar a los carriers":
      return "Revisar";
    default:
      return "Abrir";
  }
}

// Qué muestra la página del evento arriba del paso (4-dic, concepto A):
// «tarjeta» oscura con botón cuando te toca en otra etapa; «aviso» de una línea
// cuando ya estás en la etapa pero el plazo es hoy (nunca se calla lo urgente);
// nada si ya estás en el paso y no es urgente; «linea» cuando esperas a otros.
export function avisoSiguiente(
  r: { actual: unknown; siguiente: { teToca: boolean; urgente?: boolean; accion: string } },
  enDestino: boolean,
  accionConFicha: string | readonly string[]
): "tarjeta" | "aviso" | "nada" | "linea" {
  const teToca = Boolean(r.actual || r.siguiente.urgente) && r.siguiente.teToca;
  if (!teToca) return "linea";
  const conFicha = typeof accionConFicha === "string" ? [accionConFicha] : accionConFicha;
  if (enDestino && !conFicha.includes(r.siguiente.accion)) return r.siguiente.urgente ? "aviso" : "nada";
  return "tarjeta";
}

// «Cierra hoy sin ofertas» abre Seguimiento si ahí hay algo que hacer (sin
// responder, rebote o respondió sin tarifa); si todos declinaron u ofertaron,
// Respuestas por correo.
export const fichaCierraHoy = (estados: readonly EstadoSeguimiento[]) =>
  estados.some((e) => e !== "declino" && e !== "oferto") ? "seguimiento" : "respuestas";
