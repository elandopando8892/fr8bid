// Seguimiento de la invitación por carrier (idea 3 de la sesión Codex): quién
// abrió su liga, quién ofertó, quién declinó y quién no ha respondido, más un
// recordatorio para los que no responden. Fr8Bid no envía el recordatorio: lo
// abre como borrador en Gmail y el Administrador decide si lo manda.

import { clasificarTelefono, type PistaCarrier, type Telefono } from "./telefonos.js";
import { eventoSinAvisos } from "./protegidos.js";
import { versionVigente } from "./recorrido.js";
import type { Aviso, Detalle, Participacion, Ruta } from "./tipos.js";

export type EstadoSeguimiento = "rebote" | "sin_abrir" | "abrio_correo" | "abrio" | "respondio" | "oferto" | "declino";

// Quien sigue sin responder: aún recibe intentos y recordatorios.
export const esperaRespuesta = (estado: EstadoSeguimiento) => estado === "sin_abrir" || estado === "abrio_correo" || estado === "abrio";

export interface SeguimientoCarrier {
  carrierId: string;
  carrier: string;
  correo: string | null;
  estado: EstadoSeguimiento;
  rutas: number;
  ofertadas: number;
  declinadas: number;
  invitadaEn: string | null; // sent_at de la invitación aceptada por Gmail
  intentos: number; // invitaciones que Gmail aceptó (1 = solo la original)
  ultimoEnvio: string | null;
  borradorEnCola: boolean; // ya hay un intento preparado en la Cola sin enviar
  vistaEn: string | null;
  // Píxel de apertura de los correos que Gmail aceptó (7-nov-2026). correoMedido:
  // al menos uno salió con píxel, así que «sin_abrir» quiere decir que no abrió el correo.
  correoMedido: boolean;
  correoAbiertoEn: string | null;
  // Solo precarga de Apple Mail u otro cliente: no confirma que lo leyó.
  aperturaPosibleEn: string | null;
  // Canales donde Rateware vio su respuesta (correo, chat del Bid Room, WhatsApp de Meta).
  respondioPor: ("correo" | "chat" | "whatsapp")[];
  diasSinRespuesta: number | null;
  pendientes: { participacion: Participacion; ruta: Ruta }[];
  invitacion: Aviso | null;
  // vendors.whatsapp_phone tal como lo tiene Rateware (sin normalizar).
  whatsapp: string | null;
  whatsappNoContactar: boolean;
}

export const ETIQUETA_SEGUIMIENTO: Record<EstadoSeguimiento, string> = {
  rebote: "rebotó la invitación",
  sin_abrir: "no ha abierto la liga",
  abrio_correo: "abrió el correo, no la liga",
  abrio: "abrió la liga, sin oferta",
  respondio: "respondió sin tarifa",
  oferto: "ofertó",
  declino: "declinó"
};

const CANAL: Record<"correo" | "chat" | "whatsapp", string> = { correo: "correo", chat: "chat del Bid Room", whatsapp: "WhatsApp" };

// Etiqueta del renglón: con píxel, «sin_abrir» ya dice que no abrió el correo.
export function etiquetaSeguimiento(s: Pick<SeguimientoCarrier, "estado" | "correoMedido" | "aperturaPosibleEn" | "respondioPor">): string {
  if (s.estado === "respondio" && s.respondioPor.length) return `respondió sin tarifa por ${s.respondioPor.map((c) => CANAL[c]).join(" y ")}`;
  if (s.estado === "sin_abrir" && s.correoMedido) return s.aperturaPosibleEn ? "sin apertura confirmada (Apple Mail precarga)" : "no abrió el correo";
  return ETIQUETA_SEGUIMIENTO[s.estado];
}

const dia = (iso: string) => iso.slice(0, 10);

export function diasEntre(desde: string, hasta: string): number {
  return Math.max(0, Math.round((Date.parse(`${dia(hasta)}T12:00:00Z`) - Date.parse(`${dia(desde)}T12:00:00Z`)) / 86_400_000));
}

const minimo = (xs: (string | null)[]) => xs.filter((x): x is string => Boolean(x)).sort()[0] ?? null;

// Un renglón por carrier (puede estar en varias rutas). No cuenta a los
// preseleccionados que no se invitaron ni a los excluidos.
export function seguimiento(d: Detalle, hoy: string): SeguimientoCarrier[] {
  const porCarrier = new Map<string, { participacion: Participacion; ruta: Ruta }[]>();
  for (const ruta of d.rutas) {
    for (const p of ruta.participaciones) {
      if (p.estado === "preseleccionada" || p.estado === "excluida") continue;
      porCarrier.set(p.carrierId, [...(porCarrier.get(p.carrierId) || []), { participacion: p, ruta }]);
    }
  }
  const invitaciones = d.avisos.filter((a) => a.tipo === "invitacion");
  return [...porCarrier.values()].map((filas) => {
    const p0 = filas[0].participacion;
    const ids = new Set(filas.map((f) => f.participacion.id));
    const suyas = invitaciones.filter((a) => a.participaciones.some((id) => ids.has(id)));
    const aceptadas = suyas.filter((a) => a.estado === "aceptado");
    const ofertadas = filas.filter((f) => f.participacion.estado !== "declino" && versionVigente(f.participacion)).length;
    const declinadas = filas.filter((f) => f.participacion.estado === "declino").length;
    const vistaEn = minimo(filas.map((f) => f.participacion.vistaEn));
    const contestadas = filas.map((f) => d.respuestas?.[f.participacion.id]).filter((r): r is NonNullable<typeof r> => Boolean(r));
    const respondioPor = [...new Set(contestadas.flatMap((r) => r.canales))];
    const vista = Boolean(vistaEn) || filas.some((f) => ["vista", "respondio"].includes(f.participacion.estado));
    const medidas = aceptadas.filter((a) => a.apertura);
    const correoAbiertoEn = minimo(medidas.map((a) => a.apertura!.abiertoEn));
    const aperturaPosibleEn = minimo(medidas.map((a) => a.apertura!.posibleEn));
    const estado: EstadoSeguimiento =
      ofertadas > 0 ? "oferto"
      : declinadas === filas.length ? "declino"
      // Respondió sin tarifa (preguntó por volumen, etc.): por correo, WhatsApp o
      // el chat del Bid Room (detectados solos desde R2, 24-oct-2026). Desde el
      // 16-nov-2026 (Jose) sigue en la cadencia, pero solo con el recordatorio
      // 48 h y 24 h antes del cierre (siguienteIntento).
      : filas.some((f) => f.participacion.estado === "respondio") || contestadas.length > 0 ? "respondio"
      : suyas.some((a) => a.estado === "rebotado") && !aceptadas.length ? "rebote"
      : vista ? "abrio"
      : correoAbiertoEn ? "abrio_correo"
      : "sin_abrir";
    const invitadaEn = minimo(aceptadas.map((a) => a.enviadoEn));
    const envios = aceptadas.map((a) => a.enviadoEn).filter((x): x is string => Boolean(x)).sort();
    return {
      carrierId: p0.carrierId,
      carrier: p0.carrier,
      correo: p0.correo,
      estado,
      rutas: filas.length,
      ofertadas,
      declinadas,
      invitadaEn,
      intentos: envios.length,
      ultimoEnvio: envios[envios.length - 1] ?? null,
      borradorEnCola: suyas.some((a) => a.estado === "borrador" || a.estado === "en_cola"),
      vistaEn,
      correoMedido: medidas.length > 0,
      correoAbiertoEn,
      aperturaPosibleEn,
      respondioPor,
      diasSinRespuesta: invitadaEn && esperaRespuesta(estado) ? diasEntre(invitadaEn, hoy) : null,
      pendientes: filas.filter((f) => f.participacion.estado !== "declino" && !versionVigente(f.participacion)),
      invitacion: aceptadas[0] ?? suyas[0] ?? null,
      whatsapp: suyas.map((a) => a.whatsapp).find((x): x is string => Boolean(x)) ?? null,
      whatsappNoContactar: suyas.some((a) => a.whatsappNoContactar === true)
    };
  });
}

// Solo con el evento abierto, a quien no ha ofertado ni declinado y tiene correo.
export function candidatosRecordatorio(d: Detalle, hoy: string): SeguimientoCarrier[] {
  if (d.evento.estado !== "abierto" || d.respuestas === null || eventoSinAvisos(d.evento)) return [];
  return seguimiento(d, hoy).filter((s) => esperaRespuesta(s.estado) && s.correo);
}

// Cadencia de Jose (23-oct-2026) cuando una ruta no junta suficientes ofertas:
// 2º intento a las 8 h del envío, 3º 12 h después del 2º y luego WhatsApp.
// Cada paso cuenta desde el envío anterior que Gmail aceptó. Fr8Bid solo dice
// cuándo toca y a quién; cada envío lo aprueba el Administrador.
export const PROFUNDIDAD_MINIMA = 3;

export interface PasoCadencia {
  intento: number;
  canal: "correo" | "whatsapp";
  horasDesdeAnterior: number;
}

export const CADENCIA: PasoCadencia[] = [
  { intento: 2, canal: "correo", horasDesdeAnterior: 8 },
  { intento: 3, canal: "correo", horasDesdeAnterior: 12 },
  { intento: 4, canal: "whatsapp", horasDesdeAnterior: 12 }
];

export interface SiguienteIntento extends Omit<PasoCadencia, "horasDesdeAnterior"> {
  // null en el recordatorio antes del cierre: cuenta desde el plazo, no desde el envío.
  horasDesdeAnterior: number | null;
  // 48 o 24: recordatorio a quien respondió sin tarifa; null en la cadencia normal.
  antesDelCierre: number | null;
  tocaEn: string;
  vencido: boolean;
  enCola: boolean;
}

// Rutas abiertas con menos ofertas vigentes que el mínimo.
export function rutasSinProfundidad(d: Detalle, minimoOfertas = PROFUNDIDAD_MINIMA): { ruta: Ruta; ofertas: number }[] {
  if (d.evento.estado !== "abierto") return [];
  return d.rutas
    .map((ruta) => ({ ruta, ofertas: ruta.participaciones.filter((p) => p.estado !== "declino" && versionVigente(p)).length }))
    .filter((x) => x.ofertas < minimoOfertas);
}

// Regla de Jose (16-nov-2026): solo salen de la cadencia quien ofertó o declinó.
// Quien respondió sin tarifa recibe un recordatorio para cotizar antes del
// cierre: 48 h y 24 h antes, en vez de la cadencia de 8/12 h.
export const RECORDATORIOS_CIERRE = [48, 24] as const;

// Cierre del evento: rfx-bid-api cierra la liga al terminar el día de due_date
// (23:59, hora del centro de México, UTC−6 sin horario de verano). null sin plazo.
export function cierreDelPlazo(d: Detalle): number | null {
  const plazo = d.evento.plazo?.slice(0, 10);
  if (!plazo || !/^\d{4}-\d{2}-\d{2}$/.test(plazo)) return null;
  return Date.parse(`${plazo}T23:59:00-06:00`);
}

// Cada recordatorio tiene su ventana: el de 48 h, de 48 h a 24 h antes del
// cierre; el de 24 h, hasta el cierre. Un envío aceptado dentro (o después) de la
// ventana la da por hecha; una ventana que pasó sin envío se salta.
function recordatorioCierre(d: Detalle, s: SeguimientoCarrier, ahora: Date): SiguienteIntento | null {
  const cierre = cierreDelPlazo(d);
  const t = ahora.getTime();
  if (cierre === null || t >= cierre) return null;
  const ultimo = s.ultimoEnvio ? Date.parse(s.ultimoEnvio) : -Infinity;
  for (let i = 0; i < RECORDATORIOS_CIERRE.length; i++) {
    const h = RECORDATORIOS_CIERRE[i];
    const desde = cierre - h * 3_600_000;
    const siguiente = RECORDATORIOS_CIERRE[i + 1];
    const hasta = siguiente === undefined ? cierre : cierre - siguiente * 3_600_000;
    if (ultimo >= desde || t >= hasta) continue;
    return { intento: s.intentos + 1, canal: "correo", horasDesdeAnterior: null, antesDelCierre: h, tocaEn: new Date(desde).toISOString(), vencido: desde <= t, enCola: s.borradorEnCola };
  }
  return null;
}

// Siguiente paso para un carrier que no ha ofertado ni declinado en alguna ruta
// sin profundidad. null: no le toca seguimiento o ya se agotó la cadencia.
export function siguienteIntento(d: Detalle, s: SeguimientoCarrier, ahora: Date, minimoOfertas = PROFUNDIDAD_MINIMA): SiguienteIntento | null {
  // PRIMA: ni 2º/3º intento, ni WhatsApp, ni recordatorio 48 h/24 h.
  if (eventoSinAvisos(d.evento)) return null;
  if (s.estado !== "respondio" && (!esperaRespuesta(s.estado) || !s.ultimoEnvio)) return null;
  const flacas = new Set(rutasSinProfundidad(d, minimoOfertas).map((x) => x.ruta.id));
  if (!s.pendientes.some((f) => flacas.has(f.ruta.id))) return null;
  if (s.estado === "respondio") return recordatorioCierre(d, s, ahora);
  const paso = CADENCIA.find((c) => c.intento === s.intentos + 1);
  if (!paso || !s.ultimoEnvio) return null;
  const tocaEn = new Date(Date.parse(s.ultimoEnvio) + paso.horasDesdeAnterior * 3_600_000).toISOString();
  return { ...paso, antesDelCierre: null, tocaEn, vencido: Date.parse(tocaEn) <= ahora.getTime(), enCola: s.borradorEnCola };
}

// Carriers a los que aún se les puede mandar un intento preparado: quien sigue sin
// responder y, dentro de la ventana antes del cierre, quien respondió sin tarifa.
// Sin la revisión de respuestas (Gmail aún leyendo o falló) no se sabe quién ya
// contestó: conjunto vacío, nadie recibe otro intento. undefined (Rateware sin la
// lectura de respuestas) sigue como antes, igual que intentosPorPreparar.
export function carriersPorEscribir(d: Detalle, hoy: string, ahora: Date): Set<string> {
  if (d.respuestas === null) return new Set();
  return new Set(
    seguimiento(d, hoy)
      .filter((x) => {
        if (esperaRespuesta(x.estado)) return true;
        const paso = x.estado === "respondio" ? siguienteIntento(d, x, ahora) : null;
        return Boolean(paso?.antesDelCierre && paso.vencido);
      })
      .map((x) => x.carrierId)
  );
}

// Intentos por correo que ya tocan y no tienen borrador en la Cola: lo que
// «Preparar intento» deja como borrador en Rateware. Incluye el recordatorio
// antes del cierre a quien respondió sin tarifa (paso.antesDelCierre).
export function intentosPorPreparar(d: Detalle, ahora: Date, hoy: string): { s: SeguimientoCarrier; paso: SiguienteIntento; participacion: Participacion; ruta: Ruta }[] {
  // Sin la revisión de respuestas no se sabe a quién ya no hay que escribirle.
  if (d.respuestas === null) return [];
  const flacas = new Set(rutasSinProfundidad(d).map((x) => x.ruta.id));
  return seguimiento(d, hoy).flatMap((s) => {
    const paso = siguienteIntento(d, s, ahora);
    const pendiente = s.pendientes.find((f) => flacas.has(f.ruta.id));
    if (!paso || !paso.vencido || paso.enCola || paso.canal !== "correo" || !s.correo || !pendiente) return [];
    return [{ s, paso, participacion: pendiente.participacion, ruta: pendiente.ruta }];
  });
}

// Texto del intento. Es del bid completo, no de una ruta: Rateware
// (draft_bid_room_carrier_message con scope «event») lo pone como pregunta dentro
// de su plantilla, con el libro de rutas del evento y el botón a la liga privada;
// acepta hasta 600 caracteres. El asunto sale «Seguimiento <folio> · <evento> ·
// N rutas». Responde en el hilo solo si encuentra un correo del carrier; a quien
// no ha contestado le llega como correo nuevo.
export const LIMITE_TEXTO_INTENTO = 600;

// Fecha del plazo en español neutro: «31 de diciembre de 2026».
const fechaPlazo = (plazo: string) =>
  new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${plazo.slice(0, 10)}T12:00:00Z`));

export function textoIntento(d: Detalle, paso: Pick<PasoCadencia, "intento"> & { antesDelCierre?: number | null }): string {
  const rutas = d.rutas.length;
  const moneda = d.rutas.find((r) => r.moneda)?.moneda;
  const cuales = rutas === 1 ? "la ruta" : `las ${rutas} rutas`;
  const recorte = (t: string) => (t.length > LIMITE_TEXTO_INTENTO ? t.slice(0, LIMITE_TEXTO_INTENTO - 1) + "…" : t);
  // Recordatorio a quien respondió sin tarifa: cotizar antes del cierre.
  if (paso.antesDelCierre && d.evento.plazo) {
    return recorte([
      `${paso.antesDelCierre <= 24 ? "Último recordatorio: el" : "Gracias por su respuesta. Le recordamos que el"} plazo para cotizar ${d.evento.folio} vence el ${fechaPlazo(d.evento.plazo)} a las 23:59 (hora del centro de México).`,
      `¿Nos comparte su tarifa all-in${moneda ? ` en ${moneda}` : ""} para ${rutas > 0 ? cuales : "las rutas"} con el botón «Abrir Private Bid Room»? Puede cotizar solo las rutas que le convengan o responder a este correo con su tarifa y la capturamos.`,
      "Si no tiene unidad disponible, responda «sin unidad» y no le volvemos a escribir por este evento."
    ].join(" "));
  }
  const texto = [
    `${paso.intento === 2 ? "Seguimos" : "Último aviso: seguimos"} buscando su tarifa all-in${moneda ? ` en ${moneda}` : ""} para ${rutas > 0 ? cuales : "las rutas"} de este evento.`,
    `¿Nos comparte su oferta con el botón «Abrir Private Bid Room»? Puede cotizar solo las rutas que le convengan. También puede responder a este correo con su tarifa y la capturamos.`,
    "Si no tiene unidad disponible, responda «sin unidad» y no le volvemos a escribir por este evento."
  ].join(" ");
  return texto.length > LIMITE_TEXTO_INTENTO ? texto.slice(0, LIMITE_TEXTO_INTENTO - 1) + "…" : texto;
}

// Intento por WhatsApp (4º de la cadencia). Rateware no tiene envío por
// WhatsApp aprobado (Meta sigue pendiente), así que Fr8Bid solo abre WhatsApp
// con el número y el texto: el Administrador lo envía desde su teléfono. El
// texto no lleva la liga privada (el proxy nunca la entrega): remite al correo.
// Número para wa.me con las reglas por lada de telefonos.ts (Rateware toma
// cualquier número de 10 dígitos como México; los 956 de Texas salían mal).
export const numeroWhatsapp = (valor: string | null | undefined, pista: PistaCarrier = {}): string | null => clasificarTelefono(valor, pista).numero;

export interface IntentoWhatsapp {
  s: SeguimientoCarrier;
  numero: string | null;
  // Cómo se decidió el país: regla por lada, IA o dudoso (por confirmar).
  telefono: Telefono;
  texto: string;
  liga: string | null;
  // Por qué no hay liga: sin número o marcado «no contactar por WhatsApp».
  motivo: string | null;
}

export function textoWhatsapp(d: Detalle, s: SeguimientoCarrier): string {
  const corta = (x: string) => x.split(",")[0].trim();
  const rutas = [...new Map(s.pendientes.map((f) => [f.ruta.id, f.ruta])).values()];
  const moneda = rutas[0]?.moneda;
  return [
    `Hola, ${s.carrier}. Le escribe Marksman.`,
    `Le enviamos por correo la invitación a cotizar ${d.evento.folio}: ${rutas.map((r) => `${corta(r.origen)} → ${corta(r.destino)} · ${r.equipo}`).join("; ")}.`,
    `¿Nos comparte su tarifa all-in${moneda ? ` en ${moneda}` : ""}? Puede responder aquí mismo o con el botón «Abrir Private Bid Room» del correo.`,
    "Si no tiene unidad disponible, responda «sin unidad» y no le volvemos a escribir por este evento.",
    d.evento.prueba ? "Prueba controlada, sin valor comercial." : ""
  ].filter(Boolean).join(" ");
}

// Carriers a los que ya toca el intento por WhatsApp. Sin la revisión de
// respuestas (R2) no se sabe a quién ya no hay que escribirle: lista vacía.
export function intentosWhatsapp(d: Detalle, ahora: Date, hoy: string, revisados: Map<string, Telefono> = new Map()): IntentoWhatsapp[] {
  if (d.respuestas === null) return [];
  return seguimiento(d, hoy).flatMap((s) => {
    const paso = siguienteIntento(d, s, ahora);
    if (!paso || !paso.vencido || paso.canal !== "whatsapp") return [];
    const telefono = revisados.get(s.carrierId) ?? clasificarTelefono(s.whatsapp, { carrier: s.carrier });
    const numero = telefono.numero;
    const texto = textoWhatsapp(d, s);
    const motivo = s.whatsappNoContactar
      ? "marcado «no contactar por WhatsApp» en Rateware"
      : !s.whatsapp
        ? "sin número de WhatsApp en Rateware"
        : !numero
          ? `número no usable: ${telefono.motivo}`
          : null;
    const liga = motivo ? null : `https://wa.me/${numero}?text=${encodeURIComponent(texto)}`;
    return [{ s, numero: motivo ? null : numero, telefono, texto, liga, motivo }];
  });
}

// Misma clave en cada clic: Rateware devuelve el borrador existente en vez de
// crear otro.
// Clave de idempotencia del intento. «-bid»: el seguimiento del bid completo es otro
// correo que el de una ruta (claves sin sufijo, hasta el 12-nov); con la misma clave
// Rateware devolvería el borrador viejo aunque esté archivado. El recordatorio antes
// del cierre lleva «cierre-48h» / «cierre-24h» en vez del número: no choca con los
// intentos de la cadencia ni entre sí. El proxy exige el prefijo «fr8bid-intento-».
export const claveIntento = (eventoId: string, participacionId: string, intento: number, antesDelCierre?: number | null) =>
  antesDelCierre ? `fr8bid-intento-cierre-${antesDelCierre}h-${eventoId}-${participacionId}-bid` : `fr8bid-intento-${intento}-${eventoId}-${participacionId}-bid`;

export interface Recordatorio {
  para: string;
  asunto: string;
  cuerpo: string;
  gmail: string;
}

// El texto no lleva la liga privada (el proxy nunca la entrega): remite a la
// invitación original y ofrece reenviarla.
export function recordatorio(d: Detalle, s: SeguimientoCarrier): Recordatorio {
  const prueba = d.evento.prueba ? "[PRUEBA CONTROLADA] " : "";
  const original = s.invitacion?.asunto?.replace(/^\s*(re|fw|rv):\s*/i, "");
  const asunto = original ? `Re: ${original}` : `${prueba}Recordatorio: ${d.evento.folio} · ${d.evento.nombre}`;
  const rutas = s.pendientes.map((f) => `- ${f.ruta.origen} → ${f.ruta.destino} · ${f.ruta.equipo}`);
  const cuerpo = [
    `Hola, ${s.carrier}:`,
    "",
    `Le recordamos nuestra invitación a cotizar ${d.evento.nombre} (${d.evento.folio}).` +
      (s.estado === "abrio" ? " Vimos que ya abrió la liga, pero aún no recibimos su oferta." : ""),
    d.evento.plazo ? `El plazo vence el ${d.evento.plazo}.` : "",
    "",
    rutas.length > 1 ? "Rutas pendientes:" : "Ruta pendiente:",
    ...rutas,
    "",
    `Puede ofertar con la liga privada del correo de invitación${s.invitadaEn ? ` del ${dia(s.invitadaEn)}` : ""}. Si no la encuentra, responda a este correo y se la reenviamos.`,
    d.evento.prueba ? "Prueba controlada, sin valor comercial." : "",
    "",
    "Saludos,",
    "Marksman"
  ]
    .filter((linea, i, xs) => !(linea === "" && xs[i - 1] === ""))
    .join("\n")
    .trim();
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(s.correo || "")}&su=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
  return { para: s.correo || "", asunto, cuerpo, gmail };
}

// «Preguntar al carrier» desde su oferta: borrador de Gmail en el hilo de la
// invitación, con la versión y la ruta a la vista. Fr8Bid no lo envía.
export function preguntaAlCarrier(d: Detalle, ruta: Ruta, p: Participacion, pregunta: string): Recordatorio {
  const v = versionVigente(p);
  const invitacion = d.avisos.find((a) => a.tipo === "invitacion" && a.participaciones.includes(p.id)) ?? null;
  const original = invitacion?.asunto?.replace(/^\s*(re|fw|rv):\s*/i, "");
  const asunto = original ? `Re: ${original}` : `${d.evento.prueba ? "[PRUEBA CONTROLADA] " : ""}Pregunta sobre su oferta · ${d.evento.folio}`;
  const cuerpo = [
    `Hola, ${p.carrier}:`,
    "",
    `Sobre su oferta para ${ruta.origen} → ${ruta.destino} · ${ruta.equipo} (${d.evento.folio})${v ? `, versión ${v.numero} de ${v.tarifaAllIn.toLocaleString("es-MX")} ${v.moneda ?? "(moneda sin declarar)"} all-in` : ""}:`,
    "",
    pregunta.trim(),
    "",
    "Gracias,",
    "Marksman"
  ].join("\n");
  const para = p.correo || "";
  const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(para)}&su=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
  return { para, asunto, cuerpo, gmail };
}
