// Cómo se presenta un evento en las listas (Hoy y Eventos): qué sigue, a quién
// le toca, en qué grupo cae y cómo se nombra sin repetir ocho rutas.
import { ACCION_SIN_OFERTAS, urgenciaDePlazo } from "../dominio/recorrido";
import type { EstadoEvento, ResumenEvento } from "../dominio/tipos";
import type { EstadoSeguimiento } from "../dominio/seguimiento";

export type Siguiente = { accion: string; quien: "Administrador" | "Carriers" | "—" };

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
export function siguiente(e: ResumenEvento, hoy?: string): Siguiente {
  switch (e.estado) {
    case "borrador":
      return { accion: "Publicar e invitar", quien: "Administrador" };
    case "abierto": {
      const urgencia = urgenciaDePlazo(e.estado, e.plazo, hoy);
      // Sin invitaciones ni ofertas lo urgente es invitar, como en la página del evento.
      if (urgencia && !e.ofertas && !e.participaciones) return { accion: ACCION_INVITAR_URGENTE, quien: "Administrador" };
      if (urgencia) return { accion: e.ofertas ? (urgencia === "hoy" ? ACCION_CIERRA_HOY : "Cerrar a ofertas") : urgencia === "hoy" ? ACCION_INSISTIR : ACCION_SIN_OFERTAS, quien: "Administrador" };
      return e.participaciones > 0 && e.ofertas >= e.participaciones ? { accion: "Cerrar a ofertas", quien: "Administrador" } : { accion: "Esperar ofertas", quien: "Carriers" };
    }
    case "cerrado":
      // Sin ofertas no hay a quién adjudicar (la página del evento dice lo mismo).
      return e.ofertas > 0 ? { accion: "Adjudicar y entregar", quien: "Administrador" } : { accion: ACCION_SIN_OFERTAS, quien: "Administrador" };
    case "adjudicado":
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
const PRIORIDAD: Record<string, number> = { "Adjudicar y entregar": 0, [ACCION_CIERRA_HOY]: 0.5, "Cerrar a ofertas": 1, [ACCION_INVITAR_URGENTE]: 1.1, [ACCION_INSISTIR]: 1.2, [ACCION_SIN_OFERTAS]: 1.5, "Avisar a los carriers": 2, "Publicar e invitar": 3 };
export function porUrgencia(a: ResumenEvento, b: ResumenEvento) {
  return porUrgenciaEn()(a, b);
}
// Con «hoy», los que cierran hoy o ya vencieron suben antes que cerrar o publicar.
export const porUrgenciaEn = (hoy?: string) => (a: ResumenEvento, b: ResumenEvento) => {
  const pa = PRIORIDAD[siguiente(a, hoy).accion] ?? 9;
  const pb = PRIORIDAD[siguiente(b, hoy).accion] ?? 9;
  if (pa !== pb) return pa - pb;
  if (pa === PRIORIDAD["Adjudicar y entregar"]) return (b.plazo || "").localeCompare(a.plazo || "");
  return (a.plazo || "9999").localeCompare(b.plazo || "9999");
};

export type Grupo = "te_toca" | "carriers" | "entregados" | "borradores_viejos" | "pruebas" | "todos";

export function grupoDe(e: ResumenEvento, hoy: string, esAdmin: boolean): Exclude<Grupo, "todos"> | null {
  if (e.prueba) return "pruebas";
  if (borradorVencido(e, hoy)) return "borradores_viejos";
  if (e.estado === "adjudicado") return "entregados";
  // El plazo solo reordena el trabajo del Administrador; los demás ven lo de antes.
  const sig = siguiente(e, esAdmin ? hoy : undefined);
  if (e.estado === "abierto" && sig.quien === "Carriers") return "carriers";
  if (esAdmin && sig.quien === "Administrador") return "te_toca";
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

// Fila de Eventos (rediseño 25-nov): una frase de qué pasa y un solo botón.
export function quePasa(e: ResumenEvento, fecha: (iso: string | null) => string, hoy?: string): string {
  const urgencia = urgenciaDePlazo(e.estado, e.plazo, hoy);
  const cierra = urgencia ? "cierra hoy" : `cierra ${fecha(e.plazo)}`;
  const ofertas = `${e.ofertas.toLocaleString("es-MX")} ${e.ofertas === 1 ? "oferta" : "ofertas"}`;
  switch (e.estado) {
    case "borrador":
      return e.plazo ? `Sin publicar. Plazo ${fecha(e.plazo)}.` : "Sin publicar.";
    case "abierto":
      if (e.participaciones > 0 && e.ofertas >= e.participaciones) return `${ofertas} de ${e.participaciones.toLocaleString("es-MX")} ${e.participaciones === 1 ? "invitación" : "invitaciones"} · ${urgencia ? `${cierra}, ` : ""}puedes cerrar.`;
      // participaciones = invitaciones por carrier y ruta, no ofertas esperadas.
      if (!e.participaciones) return `Sin invitaciones todavía · ${cierra}.`;
      return `${ofertas} de ${e.participaciones.toLocaleString("es-MX")} ${e.participaciones === 1 ? "invitación" : "invitaciones"} · ${cierra}.`;
    case "cerrado":
      // e.plazo es la fecha límite; el evento pudo cerrarse antes.
      return e.ofertas ? `${ofertas} · plazo ${fecha(e.plazo)}. Elige primario y respaldo.` : `Cerrado sin ofertas · plazo ${fecha(e.plazo)}.`;
    case "adjudicado":
      // El listado no trae el recibo ni los avisos: se confirman en la página del evento.
      return "Adjudicado. Confirma la entrega a Rateware y los avisos.";
    default:
      return "Archivado.";
  }
}

export function botonFila(e: ResumenEvento, hoy?: string): string {
  switch (siguiente(e, hoy).accion) {
    case ACCION_CIERRA_HOY:
      return `Revisar ${e.ofertas.toLocaleString("es-MX")} ${e.ofertas === 1 ? "oferta" : "ofertas"}`;
    case ACCION_INSISTIR:
      return "Revisar";
    case "Publicar e invitar":
      return "Invitar";
    case ACCION_INVITAR_URGENTE:
      // Puede faltar elegirlos o solo enviarlas: la página del evento lo dice.
      return "Ir a invitar";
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
  accionConFicha: string
): "tarjeta" | "aviso" | "nada" | "linea" {
  const teToca = Boolean(r.actual || r.siguiente.urgente) && r.siguiente.teToca;
  if (!teToca) return "linea";
  if (enDestino && r.siguiente.accion !== accionConFicha) return r.siguiente.urgente ? "aviso" : "nada";
  return "tarjeta";
}

// «Cierra hoy sin ofertas» abre Seguimiento si ahí hay algo que hacer (sin
// responder, rebote o respondió sin tarifa); si todos declinaron u ofertaron,
// Respuestas por correo.
export const fichaCierraHoy = (estados: readonly EstadoSeguimiento[]) =>
  estados.some((e) => e !== "declino" && e !== "oferto") ? "seguimiento" : "respuestas";
