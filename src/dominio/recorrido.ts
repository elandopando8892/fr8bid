// recorrido(): función pura que calcula los 11 pasos del evento, sus candados y
// el siguiente paso con su responsable. La Mesa del evento solo pinta lo que
// esta función decide; las pruebas del §9 se escriben contra ella.

import { nombreModelo } from "./modelo.js";
import { audienciaInvitacion } from "./revision.js";
import type { Aviso, Detalle, EntregaLocal, OfertaVersion, Participacion, Rol, Ruta } from "./tipos.js";

export type EstadoPaso = "hecho" | "actual" | "bloqueado" | "pendiente";
export type Quien = "Administrador" | "Operador" | "Carriers" | "Sistema" | "Nadie";

export interface Paso {
  n: number;
  clave: ClavePaso;
  titulo: string;
  estado: EstadoPaso;
  detalle: string;
  quien: Quien;
}

export type ClavePaso =
  | "necesidad"
  | "evento"
  | "carriers"
  | "invitacion"
  | "ofertas"
  | "comparar"
  | "cierre"
  | "adjudicar"
  | "entrega"
  | "aviso"
  | "loads";

export interface Candado {
  regla: string;
  ok: boolean;
  texto: string;
  // Un candado confirmable no bloquea si el Administrador lo confirma (D4).
  confirmable?: boolean;
}

export interface Contexto {
  rol: Rol;
  hoy: string; // AAAA-MM-DD en America/Mexico_City
  entrega: EntregaLocal;
}

export interface Recorrido {
  pasos: Paso[];
  actual: Paso | null;
  // clave: el paso al que lleva el botón del siguiente paso (puede no ser el
  // «actual» del riel cuando manda el plazo). urgente: el plazo es hoy o ya pasó.
  siguiente: { accion: string; quien: Quien; teToca: boolean; clave?: ClavePaso; porque?: string; urgente?: boolean };
  entregaConfirmada: boolean;
}

const TITULOS: Record<ClavePaso, string> = {
  necesidad: "Necesidad",
  evento: "Evento",
  carriers: "Carriers",
  invitacion: "Invitación",
  ofertas: "Ofertas",
  comparar: "Comparar",
  cierre: "Cierre a ofertas",
  adjudicar: "Adjudicar",
  entrega: "Entregar a Rateware",
  aviso: "Avisar al carrier",
  loads: "Visible en Loads"
};

export function hoyMexico(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(ahora);
}

export function versionVigente(p: Participacion): OfertaVersion | null {
  if (!p.versiones.length) return null;
  return p.versiones.reduce((a, b) => (b.numero > a.numero ? b : a));
}

export function activas(ruta: Ruta): Participacion[] {
  return ruta.participaciones.filter((p) => p.estado !== "excluida");
}

export function conOferta(ruta: Ruta): Participacion[] {
  return activas(ruta).filter((p) => p.estado !== "declino" && versionVigente(p));
}

export function primario(ruta: Ruta): Participacion | null {
  return activas(ruta).find((p) => p.rol === "primario") ?? null;
}

export function respaldosActivos(ruta: Ruta): Participacion[] {
  return activas(ruta).filter((p) => p.rol === "respaldo");
}

export function rutaDecidida(ruta: Ruta): boolean {
  return Boolean(ruta.desiertaMotivo) || Boolean(primario(ruta));
}

export function entregaConfirmada(detalle: Detalle, entrega: EntregaLocal): boolean {
  if (entrega.estado === "confirmada" || detalle.recibo) return true;
  // Tras recargar, la prueba del recibo es el propio Rateware: el evento queda
  // adjudicado y cada primario con rateware_closeout_at.
  const primarios = detalle.rutas.map(primario).filter(Boolean) as Participacion[];
  // Con todas las rutas desiertas no hay primarios: basta el evento adjudicado
  // (solo la entrega lo deja así) con cada ruta decidida.
  if (detalle.evento.estado !== "adjudicado" || !detalle.rutas.length || !detalle.rutas.every(rutaDecidida)) return false;
  return primarios.every((p) => p.entregadaEn);
}

// Hay una versión posterior a la adjudicada (I2): la adjudicación no la sigue.
export function versionMasReciente(p: Participacion): OfertaVersion | null {
  const vigente = versionVigente(p);
  if (!p.adjudicada || !vigente) return null;
  return vigente.numero > p.adjudicada.numero ? vigente : null;
}

export function bloqueoVersionEntrega(p: Participacion): "sin_version" | "cambio" | "sin_moneda" | null {
  const vigente = versionVigente(p);
  if (!vigente) return "sin_version";
  // Con evidencia registrada, la RPC coteja la decisión bajo bloqueo en el mismo commit.
  if (!p.operacionEvidencia) {
    if (!p.adjudicada) return "sin_version";
    if (p.adjudicada.numero !== vigente.numero || p.adjudicada.huella !== vigente.huella) return "cambio";
  }
  return vigente.moneda ? null : "sin_moneda";
}

// Condiciones de ruta (R1): una obligatoria con «no cumple», sin respuesta o
// contestada en una revisión anterior bloquea adjudicar; una deseable en esa
// situación, o cualquier excepción, solo se marca.
export function revisarCondiciones(ruta: Ruta, p: Participacion) {
  const bloquean: string[] = [];
  const marcadas: string[] = [];
  const noAplica: string[] = [];
  let cumplidas = 0;
  for (const c of ruta.condiciones) {
    const r = p.condiciones[c.clave];
    const vieja = !r || r.revision === null || r.revision < c.revision;
    const falla = vieja || r.estado === "sin_respuesta" || r.estado === "no_puedo";
    if (falla) (c.obligatoria ? bloquean : marcadas).push(c.etiqueta);
    // «No aplica» en una obligatoria no la cumple: el equipo tiene que confirmarlo con el carrier.
    else if (r.estado === "no_aplica") {
      (c.obligatoria ? bloquean : marcadas).push(c.etiqueta);
      if (c.obligatoria) noAplica.push(c.etiqueta);
    }
    else if (r.estado === "excepcion") marcadas.push(c.etiqueta);
    else cumplidas += 1;
  }
  return { bloquean, marcadas, noAplica, cumplidas, total: ruta.condiciones.length };
}

// I3, I4 y D4, a la vista antes de pulsar «Adjudicar».
export function candadosAdjudicacion(
  detalle: Detalle,
  ruta: Ruta,
  p: Participacion,
  ctx: Contexto,
  rol: "primario" | "respaldo" = "primario"
): Candado[] {
  const v = versionVigente(p);
  const prim = primario(ruta);
  const negativas = Object.entries(p.rubros).filter(([, e]) => e === "no_puedo").map(([k]) => k);
  const cerrado = detalle.evento.estado === "cerrado";
  const entregado = entregaConfirmada(detalle, ctx.entrega);
  const candados: Candado[] = [
    ...(p.estado === "excluida" ? [{ regla: "I3", ok: false, texto: "La participación está archivada" }] : []),
    { regla: "I3", ok: cerrado, texto: cerrado ? "Evento cerrado a ofertas" : "El evento debe estar cerrado a ofertas" },
    { regla: "I3", ok: Boolean(v), texto: v ? `Versión vigente v${v.numero}` : "Sin oferta vigente" },
    // Sin moneda la entrega a Rateware se detiene (bloqueoVersionEntrega): se pide antes de adjudicar.
    ...(v && !v.moneda ? [{ regla: "I3", ok: false, texto: "La oferta no tiene moneda: confírmala con el carrier antes de adjudicar" }] : []),
    // El modelo es opcional para el carrier (23-nov-2026): sin modelo propio y
    // sin un modelo único del evento, el equipo lo define antes de adjudicar.
    ...(v
      ? [
          {
            regla: "I3",
            ok: Boolean(v.modeloComercial),
            texto: v.modeloComercial
              ? `Modelo comercial: ${nombreModelo(v.modeloComercial)}${v.modeloDelEvento ? " (el del evento)" : ""}`
              : "Sin modelo comercial: defínelo antes de adjudicar"
          }
        ]
      : []),
    {
      regla: "I3",
      ok: negativas.length === 0,
      texto: negativas.length ? `Rubro «no puedo»: ${negativas.join(", ")}` : "Ningún rubro «no puedo»"
    },
    ...(ruta.condiciones.length
      ? [
          (() => {
            const { bloquean, noAplica } = revisarCondiciones(ruta, p);
            return {
              regla: "I3",
              ok: bloquean.length === 0,
              texto: bloquean.length
                ? `Condición obligatoria sin cumplir o por confirmar: ${bloquean.join(", ")}${noAplica.length ? `. El carrier marcó «no aplica» en ${noAplica.join(", ")}. Su Bid Room todavía no le deja corregir condiciones de ruta, así que en esta ruta elige a otro carrier o déjala desierta.` : ""}`
                : "Condiciones obligatorias cumplidas"
            };
          })()
        ]
      : []),
    { regla: "I3", ok: !p.carrierBloqueado, texto: p.carrierBloqueado ? "Carrier bloqueado en CRM" : "Carrier no bloqueado en CRM" },
    { regla: "I3", ok: ctx.rol === "admin", texto: ctx.rol === "admin" ? "Tu rol: Administrador" : "Solo el Administrador adjudica" },
    { regla: "I4", ok: !ruta.desiertaMotivo, texto: ruta.desiertaMotivo ? "La ruta está declarada desierta" : "Ruta no desierta" },
    { regla: "I5", ok: !entregado, texto: entregado ? "El evento ya se entregó a Rateware" : "Aún no entregado" }
  ];
  if (rol === "primario") {
    candados.push({
      regla: "I4",
      ok: !prim || prim.id === p.id,
      texto: prim && prim.id !== p.id ? `Ya hay primario: ${prim.carrier}` : "Sin otro primario vigente"
    });
  } else {
    candados.push({ regla: "I4", ok: Boolean(prim) && prim!.id !== p.id, texto: prim ? "Respaldo con primario de otro carrier" : "El respaldo requiere primario" });
  }
  if (v) {
    if (!v.vigenteHasta) {
      candados.push({ regla: "D4", ok: false, confirmable: true, texto: "Sin vigencia declarada: confirma para adjudicar" });
    } else {
      const vigente = v.vigenteHasta >= ctx.hoy;
      candados.push({ regla: "I3", ok: vigente, texto: vigente ? `Vigente hasta ${v.vigenteHasta}` : `Vencida el ${v.vigenteHasta}` });
    }
  }
  return candados;
}

export function puedeAdjudicar(candados: Candado[], confirmaVigencia: boolean): boolean {
  return candados.every((c) => c.ok || (c.confirmable && confirmaVigencia));
}

// Adjudicar en lote: para cada ruta sin decidir, la oferta más barata (all-in)
// que pasa todos sus candados sin confirmaciones extra. Una ruta sin oferta así
// (p. ej. la más barata no declara vigencia) se adjudica a mano, nunca se
// salta en silencio a una más cara.
export type PropuestaPrimario = { ruta: Ruta; p: Participacion; motivo?: undefined } | { ruta: Ruta; p: null; motivo: string };

// Qué se ve al abrir Ofertas con varias rutas (concepto A, 4-dic): «todas» es
// el resumen, donde está el lote; si no hay al menos dos rutas que se puedan
// adjudicar de un jalón, la primera ruta por decidir que tenga ofertas.
export function vistaInicialOfertas(detalle: Detalle, ctx: Contexto): string {
  const lote = detalle.evento.estado === "cerrado" && ctx.rol === "admin" ? propuestaPrimarios(detalle, ctx).filter((x) => x.p).length : 0;
  if (lote >= 2) return "todas";
  return (detalle.rutas.find((r) => !rutaDecidida(r) && conOferta(r).length > 0) ?? detalle.rutas[0])?.id ?? "todas";
}

export function propuestaPrimarios(detalle: Detalle, ctx: Contexto): PropuestaPrimario[] {
  return detalle.rutas
    .filter((ruta) => !rutaDecidida(ruta))
    .map((ruta): PropuestaPrimario => {
      const libres = conOferta(ruta).filter((p) => !p.rol);
      if (!libres.length) return { ruta, p: null, motivo: "sin ofertas" };
      // Importes en monedas distintas no se ordenan entre sí: esa ruta se
      // adjudica a mano.
      if (!ruta.moneda || libres.some((p) => versionVigente(p)!.moneda !== ruta.moneda)) return { ruta, p: null, motivo: "otra moneda o moneda sin declarar: revisión a mano" };
      const filas = libres.sort((a, b) => versionVigente(a)!.tarifaAllIn - versionVigente(b)!.tarifaAllIn);
      const mejor = filas[0];
      if (puedeAdjudicar(candadosAdjudicacion(detalle, ruta, mejor, ctx, "primario"), false)) return { ruta, p: mejor };
      return { ruta, p: null, motivo: `la más barata (${mejor.carrier}) necesita revisión a mano` };
    });
}

export function avisoDe(detalle: Detalle, participacionId: string, tipo: Aviso["tipo"]): Aviso | null {
  return detalle.avisos.find((a) => a.tipo === tipo && (a.participacionId === participacionId || a.participaciones.includes(participacionId))) ?? null;
}

// I7 e I8: el aviso de adjudicación se envía solo con recibo y solo la versión
// exacta que el Administrador tiene a la vista (Rateware rechaza con 409
// OUTREACH_VERSION_CONFLICT si el texto cambió desde entonces).
export function avisoEnviable(aviso: Aviso): boolean {
  return !aviso.reciboProveedor && !aviso.entregaContradictoria && !aviso.entregaConfirmada &&
    !aviso.enviadoEn && !aviso.envioPrevio &&
    (aviso.estado === "borrador" || aviso.estado === "fallido" || aviso.estado === "en_cola");
}

export function candadosAviso(detalle: Detalle, aviso: Aviso, ctx: Contexto): Candado[] {
  const recibo = entregaConfirmada(detalle, ctx.entrega);
  // «en_cola» (pausado por cuota de Gmail) se puede volver a enviar con su versión nueva.
  const enviable = avisoEnviable(aviso);
  return [
    { regla: "I8", ok: aviso.tipo !== "adjudicacion" || recibo, texto: recibo ? "Recibo de Rateware confirmado" : "Requiere el recibo de Rateware" },
    { regla: "I7", ok: Boolean(aviso.version), texto: aviso.version ? "Se envía solo esta versión exacta del texto" : "Sin versión del texto: vuelve a cargar" },
    { regla: "I7", ok: enviable, texto: !enviable && (aviso.entregaContradictoria || aviso.estado === "fallido") ? "Conciliar el intento previo en Rateware" : aviso.estado === "por_verificar" ? "Aprobación no verificada: revisa en Rateware" : aviso.estado === "incierto" ? "Envío incierto: conciliar en la Cola antes de otro intento" : aviso.estado === "en_cola" ? "En cola en Rateware: aún no salió" : enviable ? "Sin envío previo" : "Ya salió" },
    { regla: "rol", ok: ctx.rol === "admin", texto: ctx.rol === "admin" ? "Tu rol: Administrador" : "Solo el Administrador aprueba y envía avisos" }
  ];
}

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
// «2026-10-31» → «31 oct», igual que el resto de la Mesa.
export function diaCorto(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MESES[Number(m[2]) - 1]}` : iso;
}
const cuenta = (n: number, uno: string, varios = `${uno}s`) => `${n} ${n === 1 ? uno : varios}`;

function paso(clave: ClavePaso, n: number, estado: EstadoPaso, detalle: string, quien: Quien): Paso {
  return { n, clave, titulo: TITULOS[clave], estado, detalle, quien };
}

export function recorrido(detalle: Detalle, ctx: Contexto): Recorrido {
  const { evento, rutas } = detalle;
  const todas = rutas.flatMap(activas);
  const preseleccionadas = todas.filter((p) => p.estado === "preseleccionada");
  const respondieron = todas.filter((p) => versionVigente(p));
  const abierto = evento.estado === "abierto";
  const cerradoOMas = ["cerrado", "adjudicado", "archivado"].includes(evento.estado);
  const decididas = rutas.filter(rutaDecidida).length;
  const todasDecididas = rutas.length > 0 && decididas === rutas.length;
  const confirmada = entregaConfirmada(detalle, ctx.entrega);
  const primarios = rutas.map(primario).filter(Boolean) as Participacion[];
  const avisosAdj = primarios.map((p) => avisoDe(detalle, p.id, "adjudicacion"));
  const avisosAceptados = avisosAdj.filter((a) => a && a.estado === "aceptado").length;
  const visiblesLoads = primarios.filter((p) => p.entregadaEn).length;

  const pasos: Paso[] = [];
  pasos.push(paso("necesidad", 1, "hecho", `${evento.shipper} · manual`, "Operador"));
  pasos.push(
    paso("evento", 2, rutas.length ? "hecho" : cerradoOMas ? "pendiente" : "actual", rutas.length ? `${cuenta(rutas.length, "ruta")}${evento.cierre?.plazoOriginal ? ` · plazo original ${diaCorto(evento.cierre.plazoOriginal)}` : evento.plazo ? ` · plazo ${diaCorto(evento.plazo)}` : ""}` : "Agregar al menos una ruta", "Operador")
  );
  pasos.push(
    paso("carriers", 3, !rutas.length ? "pendiente" : todas.length ? "hecho" : cerradoOMas ? "pendiente" : "actual", todas.length ? cuenta(new Set(todas.map((p) => p.carrierId)).size, "carrier") : "Elegir carriers", "Operador")
  );
  // Los carriers sin «Revisado» no se invitan y no detienen el paso; si la
  // revisión no se pudo consultar, nadie cuenta como omitido a propósito.
  // Las cifras del riel cuentan carriers, no participaciones (carrier × ruta):
  // una invitación por carrier, aunque tenga ocho rutas.
  const carriers = (ps: { carrierId: string }[]) => new Set(ps.map((p) => p.carrierId)).size;
  const { aptas, omitidas } = audienciaInvitacion(detalle);
  // Una invitación por carrier cubre todas sus rutas: un carrier ya invitado
  // en una ruta no queda «por invitar» en las demás (26-nov: la página decía
  // «Enviar las invitaciones» con las seis ya enviadas).
  const yaInvitados = new Set(todas.filter((p) => p.estado !== "preseleccionada").map((p) => p.carrierId));
  const sinInvitar = (ps: Participacion[]) => ps.filter((p) => !yaInvitados.has(p.carrierId));
  const porInvitar = detalle.revisiones ? carriers(sinInvitar(aptas)) : carriers(sinInvitar(preseleccionadas));
  const invitadas = yaInvitados.size;
  // Cerrado a ofertas ya no se invita: el paso queda atrás aunque falte alguien.
  const invitacionHecha = invitadas > 0 && evento.estado !== "borrador" && (porInvitar === 0 || cerradoOMas);
  const omitidasSinInvitar = sinInvitar(omitidas.map((o) => o.p));
  const sinRevisar = detalle.revisiones ? carriers(omitidasSinInvitar) : 0;
  const sinRevision = detalle.revisiones && omitidasSinInvitar.length ? ` · ${carriers(omitidasSinInvitar)} sin revisión (no se invitan)` : "";
  // Borrador restaurado con invitaciones ya enviadas: falta publicarlo de nuevo, no enviar (D3).
  const republicar = evento.estado === "borrador" && invitadas > 0 && porInvitar === 0;
  // Publicar pide un plazo de hoy en adelante (A1 y C1).
  const plazoPublicar = evento.estado === "borrador" ? plazoParaPublicar(evento.plazo, ctx.hoy) : null;
  pasos.push(
    paso(
      "invitacion",
      4,
      // Cerrado sin haber invitado ya no se invita (A2): el paso queda atrás sin hacerse.
      !todas.length ? "pendiente" : invitacionHecha ? "hecho" : cerradoOMas ? "pendiente" : "actual",
      invitacionHecha
        ? `${cuenta(invitadas, "invitación aceptada", "invitaciones aceptadas")}` + sinRevision
        : cerradoOMas
          ? invitadas ? `${cuenta(invitadas, "carrier invitado", "carriers invitados")} · ya cerró a ofertas` : "Nadie invitado · ya cerró a ofertas"
        : plazoPublicar
          ? plazoPublicar === "vencido" ? "Plazo vencido: cámbialo antes de publicar" : "Sin plazo: ponle uno antes de publicar"
        : republicar
          ? `${cuenta(invitadas, "carrier invitado", "carriers invitados")} · falta publicarlo de nuevo`
        : porInvitar === 0 && sinRevisar > 0
          ? `${cuenta(sinRevisar, "carrier")} sin revisión: revisa sus contactos para invitarlos`
          : `${porInvitar} por aprobar y enviar` + sinRevision,
      "Administrador"
    )
  );
  // Todos respondieron o declinaron: ya no se espera a los carriers, toca cerrar.
  const sinPendientes = todas.filter((p) => p.estado !== "preseleccionada").every((p) => versionVigente(p) || p.estado === "declino");
  // Todos declinaron y nadie ofertó: el paso sigue abierto, hace falta sumar carriers o archivar (A4).
  const todosDeclinaron = abierto && invitacionHecha && sinPendientes && respondieron.length === 0;
  const ofertasEstado: EstadoPaso = !invitacionHecha ? "pendiente" : abierto && (!sinPendientes || todosDeclinaron) ? "actual" : "hecho";
  pasos.push(paso("ofertas", 5, ofertasEstado, todosDeclinaron ? `Los ${cuenta(invitadas, "invitado", "invitados")} declinaron` : `${carriers(respondieron)} de ${invitadas} respondieron`, "Carriers"));
  pasos.push(
    paso("comparar", 6, !invitacionHecha || !respondieron.length ? "pendiente" : cerradoOMas || sinPendientes ? "hecho" : "actual", "Comparativo por ruta", "Administrador")
  );
  pasos.push(
    paso(
      "cierre",
      7,
      cerradoOMas ? "hecho" : abierto && respondieron.length ? "actual" : "pendiente",
      cerradoOMas
        ? `Cerrado${evento.cierre ? ` el ${diaCorto(evento.cierre.el)} (plazo original ${evento.cierre.plazoOriginal ? diaCorto(evento.cierre.plazoOriginal) : "sin plazo"})` : ""}`
        : "Cerrar antes de adjudicar",
      "Administrador"
    )
  );
  pasos.push(
    paso(
      "adjudicar",
      8,
      todasDecididas ? "hecho" : evento.estado === "cerrado" ? "actual" : "bloqueado",
      todasDecididas ? primarios.map((p) => `${p.carrier} · v${p.adjudicada?.numero ?? "?"}`).join(", ") || "Rutas desiertas" : `${decididas} de ${cuenta(rutas.length, "ruta decidida", "rutas decididas")}`,
      "Administrador"
    )
  );
  const entregaDetalle: Record<string, string> = {
    sin_preparar: "Lista para entregar",
    preparada: "Preparada, sin escrituras externas",
    enviada: "Enviada, esperando recibo",
    confirmada: "Recibo confirmado · tarifa en Revisión",
    rechazada: ctx.entrega.error || "Rechazada por Rateware",
    incierta: "Incierta: reintentar con la misma operación"
  };
  pasos.push(
    paso(
      "entrega",
      9,
      confirmada ? "hecho" : todasDecididas ? "actual" : "bloqueado",
      confirmada ? "Recibo confirmado · tarifa en Revisión" : todasDecididas ? entregaDetalle[ctx.entrega.estado] : "Requiere adjudicación",
      "Administrador"
    )
  );
  // Todas las rutas desiertas: no hay ganador que avisar ni carga que publicar en
  // Loads; solo se avisa a quienes ofertaron que no hubo adjudicación.
  const sinGanadores = confirmada && primarios.length === 0;
  if (sinGanadores) {
    const avisos = detalle.avisos.filter((a) => a.tipo === "adjudicacion");
    const enviados = avisos.length > 0 && avisos.every((a) => a.estado === "aceptado");
    pasos.push(paso("aviso", 10, enviados ? "hecho" : "actual", enviados ? "Sin ganadores · avisos aceptados por Gmail" : "Sin ganadores · avisar a quienes ofertaron", "Administrador"));
    pasos.push(paso("loads", 11, "hecho", "Sin rutas adjudicadas: nada que publicar", "Sistema"));
  } else {
    const avisoHecho = primarios.length > 0 && avisosAceptados === primarios.length;
    pasos.push(
      paso("aviso", 10, avisoHecho ? "hecho" : confirmada && primarios.length ? "actual" : "bloqueado", avisoHecho ? "Aviso aceptado por Gmail" : confirmada ? "Aprobar y enviar el texto" : "Requiere recibo", "Administrador")
    );
    const loadsHecho = primarios.length > 0 && visiblesLoads === primarios.length;
    pasos.push(
      paso("loads", 11, loadsHecho && confirmada ? "hecho" : confirmada ? "actual" : "bloqueado", loadsHecho && confirmada ? "Inferido del recibo de Rateware" : confirmada ? "Esperando a Loads" : "Requiere recibo", "Sistema")
    );
  }

  if (evento.estado === "archivado") for (const p of pasos) if (p.estado !== "hecho") p.estado = "pendiente";

  const actual = pasos.find((p) => p.estado === "actual") ?? null;
  const siguiente = siguientePaso(actual, ctx.rol);
  // Nada por enviar y carriers sin revisión: lo que sigue es revisarlos, no
  // «Enviar las invitaciones» (recorrido 22-nov, Spot Palos Garza).
  if (actual?.clave === "invitacion" && porInvitar === 0 && sinRevisar > 0 && !republicar) siguiente.accion = `Revisar ${cuenta(sinRevisar, "contacto")}`;
  // Borrador listo para publicar: lo que sigue es publicarlo (y enviar), como en
  // Hoy y Eventos. Primero el plazo, si ya pasó o no hay (A1 y C1).
  if (actual?.clave === "invitacion" && evento.estado === "borrador") {
    if (plazoPublicar) {
      siguiente.accion = plazoPublicar === "vencido" ? ACCION_CAMBIAR_PLAZO : ACCION_PONER_PLAZO;
      siguiente.quien = "Administrador";
      siguiente.teToca = ctx.rol === "admin";
      siguiente.porque = plazoPublicar === "vencido"
        ? "El plazo ya pasó: publicado así, cerraría a ofertas al instante. Muévelo con «Cambiar plazo», junto al título."
        : "Sin plazo el evento nunca cierra solo. Ponle uno con «Poner plazo», junto al título.";
    } else if (republicar) {
      siguiente.accion = ACCION_PUBLICAR_DE_NUEVO;
      siguiente.porque = `Ya tiene ${cuenta(invitadas, "carrier invitado", "carriers invitados")}: al publicarlo vuelven a poder ofertar.`;
    } else if (porInvitar > 0) siguiente.accion = ACCION_PUBLICAR_E_INVITAR;
  }
  // Todos los invitados declinaron (A4): sumar carriers o archivar.
  if (actual?.clave === "ofertas" && todosDeclinaron) {
    siguiente.accion = ACCION_TODOS_DECLINARON;
    siguiente.quien = "Administrador";
    siguiente.teToca = ctx.rol === "admin";
    siguiente.porque = "Nadie quedó por responder. Suma carriers en «Sumar carriers» o, si ya no hace falta, archiva el evento.";
  }
  // Cerrado sin ninguna oferta no hay a quién adjudicar ni nada que entregar:
  // lo que sigue es archivarlo, igual que dicen Hoy y Eventos.
  if (actual?.clave === "adjudicar" && respondieron.length === 0) {
    siguiente.accion = ACCION_SIN_OFERTAS;
    siguiente.porque = "Cerró sin ofertas: no hay nada que adjudicar ni entregar. Para reabrirlo con un plazo nuevo, pídelo en el chat de Fr8Bid.";
  }
  // Archivado: fuera de las listas activas; nada sigue hasta restaurarlo (A4).
  if (evento.estado === "archivado") {
    siguiente.accion = ACCION_ARCHIVADO;
    siguiente.quien = "Nadie";
    siguiente.teToca = false;
    // Con rutas decididas no se restaura (bloqueoRestaurar): no se promete.
    const decidido = rutas.some((r) => r.desiertaMotivo || r.participaciones.some((p) => p.rol));
    siguiente.porque = decidido ? "Está fuera de las listas activas." : "Está fuera de las listas activas. Restáuralo a borrador si se vuelve a necesitar.";
    delete siguiente.clave;
  }
  // El reloj manda (4-dic, comparación con Fr8Link): abierto con el plazo hoy o
  // (abierto con plazo pasado ya llega como «cerrado» desde el mapeador), lo
  // urgente es decidir antes del cierre, no invitar ni esperar.
  // Mapposa y O-I cerraban ese día y la página pedía «Enviar las invitaciones».
  // Sin nadie invitado y sin ofertas, lo urgente sigue siendo invitar: no hay a
  // quién insistir y Seguimiento estaría vacío.
  const urgencia = urgenciaDePlazo(evento.estado, evento.plazo, ctx.hoy);
  // Si aún hay carriers por invitar, invitar sigue siendo el paso (y cubre más).
  if (urgencia && (respondieron.length > 0 || (invitadas > 0 && porInvitar === 0))) {
    const n = respondieron.length;
    siguiente.quien = "Administrador";
    siguiente.teToca = ctx.rol === "admin";
    siguiente.urgente = true;
    // Solo acciones que la página ofrece: cerrar (Ofertas) o insistir
    // (Seguimiento). Abierto no se sugiere archivar: una oferta puede estar en
    // Respuestas por correo sin capturar. Extender el plazo no está en la página.
    siguiente.clave = n ? "cierre" : "ofertas";
    siguiente.accion = n ? `Cierra hoy: revisa ${cuenta(n, "oferta")}` : ACCION_HOY_SIN_OFERTAS;
    siguiente.porque = n
      ? "Compara por ruta y cierra a ofertas para adjudicar."
      : todas.filter((p) => p.estado !== "preseleccionada").every((p) => p.estado === "declino")
        ? "Todos declinaron. Si en Respuestas por correo no hay una oferta sin capturar, no hay nada más que hacer hoy: el evento cierra solo y mañana lo archivas."
        : "Mira en Seguimiento a quién todavía se le puede insistir y revisa Respuestas por correo: una oferta puede estar ahí sin capturar.";
  } else if (urgencia && todas.length === 0) {
    // Cierra hoy y nadie está elegido: elegir carriers es el paso (el Administrador
    // también puede), y se dice que cierra hoy, igual que Hoy y Eventos.
    siguiente.urgente = true;
    siguiente.teToca = ctx.rol !== "viewer";
    siguiente.accion = ACCION_HOY_ELEGIR;
    siguiente.porque = "Nadie está invitado todavía.";
  } else if (urgencia && respondieron.length === 0 && porInvitar > 0) {
    // Cierra hoy sin ofertas y aún hay carriers por invitar: invitar sigue
    // siendo el paso, pero se dice que cierra hoy, igual que Hoy y Eventos.
    siguiente.urgente = true;
    siguiente.accion = ACCION_HOY_POR_INVITAR;
    siguiente.porque = "Aún hay carriers por invitar y nadie ha ofertado.";
  } else if (urgencia && respondieron.length === 0 && sinRevisar > 0) {
    // Solo quedan carriers sin revisión: revisarlos sigue siendo el paso, y cierra hoy.
    siguiente.urgente = true;
    siguiente.accion = ACCION_HOY_REVISAR;
    siguiente.porque = "Los carriers sin revisión no se invitan.";
  }
  return { pasos, actual, siguiente, entregaConfirmada: confirmada };
}

// Abierto con el plazo hoy. El plazo pasado no cuenta: mapear.ts ya entrega ese
// evento como «cerrado» (la liga no acepta versiones). Mismo criterio en
// Hoy, Eventos y la página del evento. Las fechas son AAAA-MM-DD de Ciudad de México.
export function urgenciaDePlazo(estado: string, plazo: string | null | undefined, hoy: string | undefined): "hoy" | null {
  if (estado !== "abierto" || !plazo || !hoy) return null;
  const dia = plazo.slice(0, 10);
  return dia === hoy ? "hoy" : null;
}

// Mismo texto en Hoy, Eventos y la página del evento.
export const ACCION_SIN_OFERTAS = "Archivar el evento";
export const ACCION_PUBLICAR_E_INVITAR = "Publicar e invitar";
export const ACCION_PUBLICAR_DE_NUEVO = "Publicar de nuevo";
export const ACCION_CAMBIAR_PLAZO = "Cambiar el plazo";
export const ACCION_PONER_PLAZO = "Poner plazo";
export const ACCION_TODOS_DECLINARON = "Sumar carriers o archivar";
export const ACCION_ARCHIVADO = "Archivado";

// Publicar abre el evento a ofertas hasta su plazo. Sin plazo nunca cerraría
// solo, y con el plazo vencido Rateware lo daría por cerrado al instante, sin
// salida desde la página (revisión general 4-dic, A1 y C1): primero se mueve el
// plazo. Las fechas son AAAA-MM-DD de Ciudad de México, como en mapear.ts.
export type MotivoPlazoPublicar = "sin_plazo" | "vencido";
// El plazo leído de Rateware puede traer hora; el que se escribe es solo la fecha (esFecha).
export function plazoParaPublicar(plazo: unknown, hoy: string): MotivoPlazoPublicar | null {
  const dia = typeof plazo === "string" ? plazo.trim().slice(0, 10) : "";
  if (!esFecha(dia)) return "sin_plazo";
  return dia < hoy ? "vencido" : null;
}
// AAAA-MM-DD completo y que existe en el calendario (nada de 2026-02-30 ni «2026-12-11basura»).
export function esFecha(dia: unknown): dia is string {
  if (typeof dia !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const f = new Date(`${dia}T12:00:00Z`);
  return !Number.isNaN(f.getTime()) && f.toISOString().slice(0, 10) === dia;
}
export const TEXTO_PLAZO_PUBLICAR: Record<MotivoPlazoPublicar, string> = {
  sin_plazo: "El evento no tiene plazo: ponle uno con «Poner plazo» antes de publicarlo. Sin plazo nunca cierra solo.",
  vencido: "El plazo ya pasó: muévelo con «Cambiar plazo» antes de publicarlo. Publicado así, cerraría a ofertas al instante."
};
// Abierto, cierra hoy y nada llegó: Seguimiento abierto y «Archivar» a la mano.
export const ACCION_HOY_SIN_OFERTAS = "Cierra hoy sin ofertas";
export const ACCION_HOY_ELEGIR = "Cierra hoy sin ofertas: elige carriers";
export const ACCION_HOY_REVISAR = "Cierra hoy sin ofertas: revisa los contactos";
export const ACCION_HOY_POR_INVITAR = "Cierra hoy sin ofertas: envía las invitaciones";

function siguientePaso(actual: Paso | null, rol: Rol): Recorrido["siguiente"] {
  if (!actual) return { accion: "Recorrido completo", quien: "Nadie", teToca: false };
  const acciones: Record<ClavePaso, string> = {
    necesidad: "Registrar la necesidad",
    evento: "Agregar rutas",
    carriers: "Elegir carriers",
    invitacion: "Enviar las invitaciones",
    ofertas: "Esperar ofertas",
    comparar: "Comparar ofertas",
    cierre: "Cerrar a ofertas",
    adjudicar: "Adjudicar",
    entrega: "Entregar a Rateware",
    aviso: "Avisar a los carriers",
    loads: "Confirmar vista en Loads"
  };
  const teToca =
    (actual.quien === "Administrador" && rol === "admin") || (actual.quien === "Operador" && (rol === "operator" || rol === "admin"));
  return { accion: acciones[actual.clave], quien: actual.quien, teToca, clave: actual.clave };
}
