// Restricciones de cada acción del equipo, compartidas por la Mesa y el MCP.
// Cada función devuelve null si la acción procede o el motivo por el que no.
// El MCP las aplica al preparar y otra vez al confirmar (el evento pudo cambiar).

import { MOTIVO_SIN_AVISOS, esProtegido, eventoSinAvisos } from "./protegidos.js";
import { estadoRevision } from "./revision.js";
import { plazoParaPublicar, TEXTO_PLAZO_PUBLICAR, versionVigente } from "./recorrido.js";
import type { SeguimientoCarrier } from "./seguimiento.js";
import type { Detalle, Participacion, Ruta } from "./tipos.js";

const editable = (d: Detalle) => d.evento.estado === "abierto" || d.evento.estado === "borrador";

export function bloqueoEvento(d: Detalle): string | null {
  return esProtegido(d.evento.id) ? "Evento protegido." : null;
}

// Captura del equipo: no en eventos adjudicados o archivados, ni en participaciones
// preseleccionadas (sin invitar), que declinaron o ya adjudicadas.
export function bloqueoCaptura(d: Detalle, p: Participacion): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado === "adjudicado" || d.evento.estado === "archivado") return "El evento ya está adjudicado o archivado.";
  if (p.estado === "preseleccionada") return `${p.carrier} aún no está invitado.`;
  if (p.estado === "declino") return `${p.carrier} declinó.`;
  if (p.rol) return `${p.carrier} ya está adjudicado en esta ruta.`;
  return null;
}
export const candidatasCaptura = (d: Detalle, ruta: Ruta) => ruta.participaciones.filter((p) => !bloqueoCaptura(d, p));

// «Ya respondió» sin tarifa. Se decide por lo GUARDADO en la participación
// (rfx_lane_vendors): invitada o vista, sin oferta y sin adjudicar. Un correo o
// WhatsApp detectado (seguimiento → «respondió por correo») NO la bloquea: es
// justo el caso de esta acción (contestó por correo sin tarifa) y solo es contexto.
export function motivoNoMarcable(p: Participacion): string | null {
  if (p.versiones.length > 0 || versionVigente(p)) return "ya ofertó";
  if (p.rol) return "adjudicado";
  if (p.estado === "invitada" || p.estado === "vista") return null;
  return p.estado === "respondio" ? "ya marcado como respondió" : p.estado === "declino" ? "declinó" : p.estado === "preseleccionada" ? "no invitado" : p.estado === "excluida" ? "excluida" : "no pendiente";
}
export const marcablesRespondio = <T extends { participacion: Participacion }>(filas: T[]): T[] => filas.filter((f) => !motivoNoMarcable(f.participacion));

export function bloqueoRespondioEvento(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  return d.evento.estado !== "abierto" ? "Solo con el evento abierto a ofertas." : null;
}
// Evento abierto y al menos una ruta del carrier por marcar.
export function bloqueoRespondio(d: Detalle, s: Pick<SeguimientoCarrier, "carrier" | "pendientes">): string | null {
  const e = bloqueoRespondioEvento(d);
  if (e) return e;
  if (!marcablesRespondio(s.pendientes).length) return `${s.carrier} no tiene rutas por marcar (ya ofertó, declinó o ya está marcado).`;
  return null;
}

// «Revisado»: evento abierto o en borrador, carrier sin revisión y con correo.
export function bloqueoRevision(d: Detalle, p: Pick<Participacion, "carrierId" | "carrier" | "correo">): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (!editable(d)) return "Solo en eventos abiertos o en borrador.";
  const e = estadoRevision(d, p.carrierId);
  if (e === "sin_consulta") return "No se pudo consultar la revisión.";
  if (e === "revisado") return `${p.carrier} ya tiene «Revisado» vigente.`;
  if (e === "revocada") return `La revisión de ${p.carrier} fue revocada; se vuelve a dar en Revisión de contactos.`;
  if (!p.correo) return `${p.carrier} no tiene correo.`;
  return null;
}

// Volver a dar «Revisado» a una revisión revocada: solo el Administrador desde
// la página del evento (el MCP sigue sin poder hacerlo). Mismas condiciones que
// una revisión nueva, pero solo aplica a la revocada.
export function bloqueoReRevision(d: Detalle, p: Pick<Participacion, "carrierId" | "carrier" | "correo">): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (!editable(d)) return "Solo en eventos abiertos o en borrador.";
  if (estadoRevision(d, p.carrierId) !== "revocada") return `La revisión de ${p.carrier} no está revocada.`;
  if (!p.correo) return `${p.carrier} no tiene correo.`;
  return null;
}

// Intentos de seguimiento: evento abierto y respuestas consultadas.
export function bloqueoIntentos(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (eventoSinAvisos(d.evento)) return `${MOTIVO_SIN_AVISOS}.`;
  if (d.evento.estado !== "abierto") return "Solo con el evento abierto a ofertas.";
  if (d.respuestas == null) return d.leyendoGmail ? "Revisando en Gmail quién ya respondió…" : "No se pudo saber quién ya respondió; intenta más tarde.";
  return null;
}

export function bloqueoBorradoresInvitacion(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (!editable(d)) return "Solo en eventos abiertos o en borrador.";
  if (!d.revisiones) return "No se pudo consultar la revisión; no se invita a nadie.";
  return null;
}

export function bloqueoEnvioInvitacion(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "abierto") return "El evento no está abierto a ofertas; primero se publica desde la página del evento.";
  if (!d.revisiones) return "No se pudo consultar la revisión; no se envía nada.";
  return null;
}

// Extender plazo: solo hacia adelante, evento abierto o en borrador.
export function bloqueoPlazo(d: Detalle, nueva: string, hoy: string): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (!editable(d)) return "Solo se extiende el plazo de eventos abiertos o en borrador.";
  if (nueva <= hoy) return "La fecha nueva debe ser posterior a hoy; no se cierra ni se adelanta el plazo.";
  const actual = d.evento.plazo ? d.evento.plazo.slice(0, 10) : null;
  if (actual && nueva <= actual) return `Solo hacia adelante: la fecha nueva debe ser posterior al plazo actual (${actual}).`;
  return null;
}

// AAAA-MM-DD que existe en el calendario (nada de 2026-02-30 ni 2026-99-99).
function fechaReal(dia: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
  const f = new Date(`${dia}T12:00:00Z`);
  return !Number.isNaN(f.getTime()) && f.toISOString().slice(0, 10) === dia;
}

// Cambiar el plazo desde la página del evento (Administrador): solo hacia
// adelante y solo con el evento abierto o en borrador. Así no hay adjudicación
// posible (adjudicar exige el evento cerrado, y cerrar mueve el plazo: Rateware ya
// no lo aplicaría). Reabrir uno cerrado sigue en el chat de Fr8Bid, que usa la
// reapertura atómica de Rateware.
export function bloqueoCambioPlazo(d: Detalle, nueva: string, hoy: string): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado === "cerrado") return "El evento ya cerró a ofertas: por ahora se reabre desde el chat de Fr8Bid.";
  if (!editable(d)) return "El evento ya está adjudicado o archivado: su plazo ya no cambia.";
  // Aunque Rateware lo marque abierto: con primario, respaldo, rutas desiertas o
  // entrega no se mueve (adjudicar exige cerrarlo antes).
  if (d.recibo || d.rutas.some((r) => r.desiertaMotivo || r.participaciones.some((p) => p.rol)))
    return "El evento ya tiene adjudicaciones o rutas desiertas: su plazo ya no cambia.";
  if (!fechaReal(nueva)) return "Elige la fecha nueva.";
  if (nueva <= hoy) return "La fecha nueva debe ser posterior a hoy. Para cerrar hoy usa «Cerrar a ofertas».";
  const actual = d.evento.plazo ? d.evento.plazo.slice(0, 10) : null;
  if (actual && nueva <= actual) return `La fecha nueva debe ser posterior al plazo actual (${actual}). Para cerrar antes usa «Cerrar a ofertas».`;
  return null;
}

// Publicar: solo un borrador con plazo de hoy en adelante (A1 y C1; la regla del
// plazo vive en recorrido.ts, que también la usan las listas).
export function bloqueoPublicar(d: Detalle, hoy: string): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "borrador") return "Solo se publica un evento en borrador.";
  const motivo = plazoParaPublicar(d.evento.plazo, hoy);
  return motivo ? TEXTO_PLAZO_PUBLICAR[motivo] : null;
}

// Archivar: Rateware no archiva un evento entregado, y Fr8Bid tampoco uno con
// primario o respaldo en alguna ruta (la adjudicación quedaría huérfana). Mismo
// texto en la página y en el servidor; entregar no lo destraba (A5).
export const MOTIVO_ARCHIVAR_ADJUDICADO = "El evento tiene rutas adjudicadas: quita el primario y el respaldo de cada ruta antes de archivarlo.";
export const MOTIVO_ARCHIVAR_ENTREGADO = "Un evento entregado a Rateware no se archiva desde Fr8Bid.";
// Una ruta desierta tampoco: restaurado, el borrador no podría mover su plazo
// ni reabrir la ruta, y quedaría sin salida (revisión de Codex).
export const MOTIVO_ARCHIVAR_DESIERTA = "El evento tiene rutas desiertas: reábrelas antes de archivarlo, o entrégalo a Rateware.";
export function bloqueoArchivar(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado === "archivado") return "El evento ya está archivado.";
  if (d.evento.estado === "adjudicado") return MOTIVO_ARCHIVAR_ENTREGADO;
  if (d.rutas.some((r) => r.participaciones.some((p) => p.rol))) return MOTIVO_ARCHIVAR_ADJUDICADO;
  if (d.rutas.some((r) => r.desiertaMotivo)) return MOTIVO_ARCHIVAR_DESIERTA;
  return null;
}

// Restaurar a borrador: solo sin rutas decididas. Con primario, respaldo o ruta
// desierta, el borrador no podría mover su plazo ni volver a publicarse (un
// archivado así viene de antes de este candado o de Rateware): se queda archivado.
export const MOTIVO_RESTAURAR_DECIDIDO = "Tiene rutas adjudicadas o desiertas: restaurado a borrador quedaría sin salida, así que se queda archivado.";
export function bloqueoRestaurar(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "archivado") return "Solo se restaura un evento archivado.";
  if (d.rutas.some((r) => r.desiertaMotivo || r.participaciones.some((p) => p.rol))) return MOTIVO_RESTAURAR_DECIDIDO;
  return null;
}

// Un evento sin actividad: ninguna invitación salió (todas siguen
// preseleccionadas, que es «shortlisted» o «drafted» en Rateware), sin ofertas
// ni adjudicaciones. La misma regla que usa Rateware para dejar borrarlo.
export function sinActividad(d: Pick<Detalle, "rutas">): boolean {
  return d.rutas.every((r) => r.participaciones.every((p) => p.estado === "preseleccionada" && !p.versiones.length && !p.rol));
}

// «Desierta»: la ruta se cierra sin adjudicar (set_rfx_lane_no_award). Solo con
// el evento cerrado a ofertas, como adjudicar; la ruta no debe tener primario ni
// respaldo (Rateware lo exige: lane_has_award) y no debe estar ya desierta.
// Rateware no entrega un evento sin ninguna oferta: declarar desiertas sus rutas lo dejaría atorado.
export const SIN_OFERTAS = "Sin ninguna oferta no hay nada que entregar a Rateware: archiva el evento.";
const conOfertas = (d: Pick<Detalle, "rutas">) => d.rutas.some((r) => r.participaciones.some((p) => p.versiones.length));

export function bloqueoDesierta(d: Detalle, ruta: Ruta): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "cerrado") return "Solo con el evento cerrado a ofertas.";
  if (ruta.desiertaMotivo) return `La ruta ${ruta.numero} ya está desierta.`;
  if (ruta.participaciones.some((p) => p.rol)) return `La ruta ${ruta.numero} tiene primario o respaldo: quítalos antes de declararla desierta.`;
  if (!conOfertas(d)) return SIN_OFERTAS;
  return null;
}

// Reabrir una ruta desierta para adjudicarla: mismo momento (evento cerrado a ofertas).
export function bloqueoReabrirRuta(d: Detalle, ruta: Ruta): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "cerrado") return "Solo con el evento cerrado a ofertas.";
  if (!ruta.desiertaMotivo) return `La ruta ${ruta.numero} no está desierta.`;
  return null;
}

// Rutas que faltan por decidir: sin primario ni respaldo y sin declararse desiertas.
export const rutasSinDecidir = (d: Pick<Detalle, "rutas">): Ruta[] => d.rutas.filter((r) => !r.desiertaMotivo && !r.participaciones.some((p) => p.rol));

// «Cerrar sin adjudicar»: declara desiertas las rutas que faltan por decidir;
// después se entrega a Rateware como siempre, y eso cierra el evento. Rateware
// no entrega un evento sin ninguna oferta: ese se archiva.
export function bloqueoCerrarSinAdjudicar(d: Detalle): string | null {
  if (bloqueoEvento(d)) return bloqueoEvento(d);
  if (d.evento.estado !== "cerrado") return "Solo con el evento cerrado a ofertas.";
  if (!rutasSinDecidir(d).length) return "Todas las rutas ya están decididas.";
  if (!conOfertas(d)) return SIN_OFERTAS;
  return null;
}
