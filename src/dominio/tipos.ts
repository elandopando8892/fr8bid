// Modelo normalizado que usa la Mesa del evento. Con la opción (a) de D1 la
// verdad vive en las tablas RFx de rateware-prod; estos tipos son la forma en
// que Fr8Bid lee esa verdad, no una base propia.

import type { MarcaRevision } from "./revision.js";

export type Rol = "admin" | "operator" | "viewer";

export type EstadoEvento = "borrador" | "abierto" | "cerrado" | "adjudicado" | "archivado";

export type EstadoParticipacion =
  | "preseleccionada"
  | "invitada"
  | "vista"
  | "respondio"
  | "declino"
  | "excluida";

export type RubroEstado = "de_acuerdo" | "excepcion" | "no_puedo" | "no_aplica" | "sin_respuesta";

// Condición de ruta (parche R1 de Rateware): la elige el equipo por ruta,
// obligatoria o deseable, y el carrier la contesta con dato.
export interface CondicionRuta {
  clave: string;
  grupo: string;
  etiqueta: string;
  tipo: "text" | "number" | "money" | "boolean" | "choice";
  unidad: string | null;
  comparador: "min" | "max" | "eq" | null;
  opciones: string[] | null;
  obligatoria: boolean;
  objetivo: string | number | boolean | null;
  nota: string | null;
  revision: number;
}

export interface RespuestaCondicion {
  estado: RubroEstado;
  valor: string | number | boolean | null;
  comentario: string | null;
  revision: number | null; // revisión de la condición que contestó
}

export type ModeloComercial = "fee_plus" | "cost_plus" | "sell_share" | "brokerage";

export interface OfertaVersion {
  numero: number;
  tarifaAllIn: number;
  moneda: string | null;
  // Modelo con el que cuenta la oferta: el suyo o, si nadie lo eligió, el único
  // que acepta el evento. null = «sin elegir»: el equipo lo define antes de
  // adjudicar (decisión de Jose, 23 y 24-nov-2026).
  modeloComercial: ModeloComercial | string | null;
  // La oferta no trae modelo propio: cuenta con el único que acepta el evento.
  modeloDelEvento?: boolean;
  carrierSharePct: number | null;
  margenPct: number | null;
  capacidadSemanal: number | null;
  transitoDias: number | null;
  vigenteHasta: string | null; // AAAA-MM-DD
  esFinal: boolean;
  fuente: "portal_carrier" | "captura_equipo" | "importacion";
  actor: string;
  nota: string | null;
  creadaEn: string;
  huella: string;
}

export interface Participacion {
  id: string; // rfx_lane_vendors.id
  carrierId: string;
  carrier: string;
  correo: string | null;
  carrierBloqueado: boolean;
  estado: EstadoParticipacion;
  rubros: Record<string, RubroEstado>;
  condiciones: Record<string, RespuestaCondicion>; // por clave del catálogo
  // Historial completo si la fuente lo da; con Rateware real hoy solo llega la vigente.
  versiones: OfertaVersion[];
  // rfx_lane_vendors.updated_at: la versión de la fila que se mostró (rechazar solo esa).
  actualizadaEn?: string | null;
  rol: "primario" | "respaldo" | null;
  // Identificador público de la decisión cuya evidencia privada comprueba Rateware al entregar.
  operacionEvidencia?: string | null;
  motivo: string | null;
  // Versión que el Administrador adjudicó (número y huella en el momento de decidir).
  adjudicada: { numero: number; huella: string; por: string; en: string } | null;
  // rateware_closeout_at: la entrega con recibo cubrió esta participación.
  entregadaEn: string | null;
  // rfx-bid-api pone viewed_at la primera vez que el carrier abre su liga.
  vistaEn: string | null;
  respondioEn: string | null;
}

export interface SegmentoRuta {
  operacion: string;
  caja: string;
  paisOrigen: string | null;
  paisDestino: string | null;
  estadoOrigen: string | null;
  estadoDestino: string | null;
}

export interface Ruta {
  id: string;
  numero: number;
  origen: string;
  destino: string;
  equipo: string;
  volumenSemanal: number | null;
  objetivo: number | null;
  moneda: string | null;
  desiertaMotivo: string | null;
  // Datos crudos del segmento (operación, caja y países) para la sugerencia
  // por historial. Opcional: un evento viejo puede no traerlos.
  segmento?: SegmentoRuta;
  condiciones: CondicionRuta[];
  participaciones: Participacion[];
  // Fila de la ruta tal como la entrega Rateware (sin invitaciones), para corregirla.
  cruda?: Record<string, unknown>;
}

export type TipoAviso = "invitacion" | "adjudicacion";
// «en_cola»: Rateware lo tiene en cola o enviando (p. ej. pausado por la cuota
// de Gmail). Nunca se muestra como enviado.
export type EstadoAviso = "por_verificar" | "borrador" | "en_cola" | "aceptado" | "rebotado" | "fallido" | "incierto";
export type ResultadoAviso = "adjudicado" | "respaldo" | "no_adjudicado";

// Mensaje de la Cola de Rateware (outreach_messages). Rateware no tiene estado
// «aprobado»: la aprobación es la versión exacta (updated_at) que el
// Administrador vio; send_outreach_messages la exige y responde 409 si cambió.
export interface Aviso {
  id: string;
  tipo: TipoAviso;
  participacionId: string;
  participaciones: string[]; // un aviso por carrier puede cubrir varias rutas
  resultado: ResultadoAviso | null;
  canal: "gmail";
  destinatario: string;
  asunto: string;
  cuerpo: string;
  huella: string;
  version: string; // updated_at de Rateware
  estado: EstadoAviso;
  reciboProveedor: string | null;
  proveedorCorreo?: "gmail" | "resend";
  entregaConfirmada?: boolean;
  entregaContradictoria?: boolean;
  envioPrevio?: boolean;
  motivo: string | null; // delivery_error o last_error de Rateware
  enviadoEn: string | null; // sent_at
  // vendors(whatsapp_phone, whatsapp_do_not_contact) que list_outreach_messages
  // trae junto a cada mensaje: con eso se arma el intento por WhatsApp.
  whatsapp?: string | null;
  whatsappNoContactar?: boolean;
  // Intento de seguimiento (draft_bid_room_carrier_message, metadata.source
  // «bid_room_carrier_ask»), no la invitación original.
  intento?: boolean;
  // Rateware responde en el hilo solo si encuentra un correo del carrier; si
  // no, el intento sale como correo nuevo (gmail_reply_mode «new_email»).
  enHilo?: boolean;
  // Píxel de apertura (Rateware, 7-nov-2026). Sin el campo: el correo salió sin
  // píxel (antes del cambio) y no se sabe si lo abrieron.
  apertura?: AperturaCorreo;
}

// abiertoEn: el proxy de imágenes de Gmail bajó el píxel (la persona abrió el
// correo). posibleEn: Apple Mail u otro cliente lo precargó (puede no haberlo leído).
export interface AperturaCorreo {
  abiertoEn: string | null;
  posibleEn: string | null;
}

export interface Recibo {
  operationId: string;
  insertados: number;
  enlazados: number;
  enRevision: number;
  conservadosAprobados: number;
  stagingIds: string[];
  estadoDestino: "pending_review";
  momento: string;
}

export interface Evento {
  id: string;
  folio: string;
  nombre: string;
  shipper: string;
  estado: EstadoEvento;
  plazo: string | null;
  prueba: boolean; // «PRUEBA CONTROLADA» (D5)
  // Cerrar a ofertas mueve due_date a ayer; Fr8Bid deja el plazo original en
  // las notas del evento para no perderlo.
  cierre?: { el: string; plazoOriginal: string | null } | null;
}

export interface Detalle {
  evento: Evento;
  rutas: Ruta[];
  avisos: Aviso[];
  recibo: Recibo | null;
  // rfx_master_package del evento (preselección de carriers, solo lectura).
  paqueteMaestro?: unknown;
  // Modelos comerciales que el evento acepta de sus carriers
  // (carrier_commercial_policy del paquete). null o sin el campo: todos.
  modelosAceptados?: ModeloComercial[] | null;
  // Política bloqueada (solo XBF compra-venta, puesta en Rateware): no se edita.
  modelosBloqueados?: boolean;
  // Marca «Revisado» vigente por carrier (vendor_id). null: no se pudo
  // consultar, y entonces no se invita a nadie.
  revisiones?: Record<string, MarcaRevision> | null;
  // Respuestas del carrier por correo o en el chat del Bid Room, por
  // participación (list_rfx_carrier_replies, parche R2). null: no se pudo
  // revisar, y entonces no se preparan intentos; sin el campo: no se consultó.
  respuestas?: Record<string, RespuestaCarrier> | null;
  // true cuando respuestas es null porque Gmail pidió una pausa (cuota por minuto).
  gmailOcupado?: boolean;
  // true en la primera pintura de la página del evento: lo demás ya llegó y Gmail
  // (lo más lento) todavía se está consultando; respuestas es null mientras tanto.
  leyendoGmail?: boolean;
}

export interface RespuestaCarrier {
  participacionId: string;
  canales: ("correo" | "chat" | "whatsapp")[];
  primeraEn: string;
  ultimaEn: string;
  // Correos de esa respuesta (más recientes primero), para traer su contenido
  // y leerlo con IA. Vacío si Rateware todavía no los entrega.
  correos?: CorreoRespuesta[];
}

export interface CorreoRespuesta {
  id: string; // gmail_message_id
  en: string;
  de: string | null;
}

export type EstadoEntrega = "sin_preparar" | "preparada" | "enviada" | "confirmada" | "rechazada" | "incierta";

export interface EntregaLocal {
  estado: EstadoEntrega;
  operationId: string | null;
  error: string | null;
}

export interface ResumenEvento {
  id: string;
  folio: string;
  nombre: string;
  shipper: string;
  estado: EstadoEvento;
  plazo: string | null;
  prueba: boolean;
  rutas: string[];
  /** Rateware real no manda las rutas en el listado, solo cuántas son. */
  numRutas?: number;
  ofertas: number;
  participaciones: number;
  /** Nota de cierre de Fr8Bid, si el listado trae las notas (B5). */
  cierre?: { el: string; plazoOriginal: string | null } | null;
  /**
   * Lo que el listado de Rateware sabe de las respuestas, las invitaciones y la
   * entrega (R2). null = el listado todavía no trae esos campos: la lista cae
   * al comportamiento de antes, sin inventar ceros.
   */
  avance?: AvanceEvento | null;
}

export interface AvanceEvento {
  /** Carrier × ruta que declinaron o retiraron. */
  declinaron: number;
  /** Invitadas (enviadas) sin oferta ni declinación. */
  sinResponder: number;
  /** Sin carriers revisados por invitar, todos los invitados respondieron y hay al menos una oferta. */
  puedeCerrar: boolean;
  /** Carriers distintos con invitación enviada. */
  invitados: number;
  /** Carriers distintos elegidos que aún no se invitan. */
  sinInvitar: number;
  /** De ellos, los revisados (los que sí se invitan); null = no se leyeron las revisiones. */
  sinInvitarRevisados: number | null;
  /** null = el listado no lo dijo: no se da por entregado ni por pendiente. */
  entregado: boolean | null;
  /** Avisos de adjudicación por enviar; null = desconocido, no es cero. */
  avisosPendientes: number | null;
}
