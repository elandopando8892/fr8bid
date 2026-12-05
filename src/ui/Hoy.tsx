// Inicio del equipo, como «Hoy» de Fr8Growth: un siguiente paso grande, lo
// demás que te espera y lo que está en manos de los carriers.
import { ACCION_CAMBIAR_PLAZO, ACCION_PONER_PLAZO, ACCION_PUBLICAR_DE_NUEVO, ACCION_HOY_POR_INVITAR, ACCION_HOY_REVISAR, ACCION_PUBLICAR_E_INVITAR, ACCION_SIN_OFERTAS, ACCION_TODOS_DECLINARON, hoyMexico, urgenciaDePlazo } from "../dominio/recorrido";
import type { ResumenEvento } from "../dominio/tipos";
import { Desactualizado, EstadoVista, fecha, ir, Liga, plural, Prueba } from "./comun";
import { useEventosCompartidos, useReleerAlVolver } from "./Eventos";
import { ACCION_AGREGAR_RUTAS, ACCION_CIERRA_HOY, ACCION_ELEGIR_CARRIERS, ACCION_ENVIAR_INVITACIONES, ACCION_INSISTIR, ACCION_INVITAR_URGENTE, cuantasRutas, esRevisarContactos, folioCorto, grupoDe, nombreEvento, porUrgenciaEn, resumenRutas, shipperAparte, siguiente } from "./eventosVista";
import * as I from "./Iconos";
import { useSesion } from "./sesion";
import { useBandeja } from "./Respuestas";
import { useAsync } from "../bidware/components/useAsync";
import { awaitsTeam, listShipperProjects } from "../bidware/features/shipper-intake/intake.service";
import { listPendingRates } from "../bidware/features/rate-review/rateReview.service";
import { pendingSummary } from "../bidware/features/rate-review/readiness";

/**
 * Lo que el Panel mostraba y Hoy no tenía (decisión de Jose, 5-nov): solo lo que
 * espera al equipo, y solo si hay algo.
 */
function Indicadores() {
  const tarifasPendientes = useAsync(listPendingRates, []);
  const proyectos = useAsync(listShipperProjects, []);
  // Sin marca explícita de prueba en las solicitudes, no se oculta ninguna por su nombre.
  const solicitudes = proyectos.data?.filter(awaitsTeam).length ?? 0;
  // Cuentan todas las que esperan revisión (la lista llega hasta 1,000 filas,
  // el total viene aparte); ninguna se oculta por su nombre.
  // Solo lo que el equipo puede hacer hoy (recorrido 26-nov): las que esperan adjudicación no cuentan.
  // «Por revisar», no «listas»: si se aprueban lo decide la pantalla de tarifas (catálogo y valores normalizados).
  const lectura = tarifasPendientes.data;
  const resumen = pendingSummary(lectura?.rows ?? []);
  const masDeLasQueCaben = Boolean(lectura && lectura.total > lectura.rows.length);
  const tarifas = resumen.review;
  if (!solicitudes && !tarifas && !resumen.fix) return null;
  return (
    <div className="atajos-chips indicadores">
      {solicitudes > 0 && (
        <Liga a="/intake" className="chip-liga acento"><I.Bandeja size={15} />{plural(solicitudes, "solicitud nueva", "solicitudes nuevas")}</Liga>
      )}
      {tarifas > 0 && (
        <Liga a="/tarifas" className="chip-liga acento"><I.Etiqueta size={15} />{masDeLasQueCaben ? "Más de " : ""}{plural(tarifas, "tarifa")} por revisar</Liga>
      )}
      {resumen.fix > 0 && (
        <Liga a="/tarifas" className="chip-liga"><I.Etiqueta size={15} />{plural(resumen.fix, "tarifa")} por corregir o archivar</Liga>
      )}
    </div>
  );
}

// Bandeja de respuestas (prioridad 6): cuántas contestaciones de carriers, ya leídas por la IA,
// esperan a alguien del equipo. Solo si hay alguna.
// Lo que la IA ya leyó se cuenta aparte de lo que no pudo leer: así el número dice cuánto se resuelve con un clic.
type CargaBandeja = ReturnType<typeof useBandeja>["carga"];
const contarBandeja = (carga: CargaBandeja) => {
  if (carga.tipo !== "ok") return { leidas: 0, sinLeer: 0, incompletas: 0, hayMas: false };
  const leidas = carga.datos.respuestas.filter((r) => r.tipo !== "fallo").length;
  return { leidas, sinLeer: carga.datos.respuestas.length - leidas, incompletas: carga.datos.incompletas ?? 0, hayMas: carga.datos.hayMas };
};

// Sin evento por decidir, la tarjeta grande depende de la bandeja: mientras se
// lee no se afirma «nada pendiente», y si falla se dice (revisión escéptica 4-dic).
export type TarjetaSinEvento = "cargando" | "respuestas" | "tranquilo" | "tranquilo_sin_bandeja";
export function tarjetaSinEvento(carga: CargaBandeja, leeBandeja: boolean): TarjetaSinEvento {
  if (!leeBandeja) return "tranquilo";
  if (carga.tipo === "cargando") return "cargando";
  if (carga.tipo !== "ok") return "tranquilo_sin_bandeja";
  // Lo que la IA no pudo leer también se atiende en Respuestas. Lo incompleto no
  // aparece ahí (se abre desde su evento): se avisa en la tarjeta tranquila.
  const { leidas, sinLeer } = contarBandeja(carga);
  return leidas + sinLeer > 0 ? "respuestas" : "tranquilo";
}

function RespuestasPorAtender({ carga }: { carga: CargaBandeja }) {
  if (carga.tipo !== "ok") return null;
  const { respuestas, hayMas } = carga.datos;
  const leidas = respuestas.filter((r) => r.tipo !== "fallo").length;
  const sinLeer = respuestas.length - leidas;
  if (!leidas && !sinLeer) return null;
  return (
    <div className="atajos-chips indicadores">
      {leidas > 0 && (
        <Liga a="/respuestas" className="chip-liga acento"><I.Sobre size={15} />{hayMas ? "Más de " : ""}{plural(leidas, "respuesta")} de carriers por atender</Liga>
      )}
      {sinLeer > 0 && (
        <Liga a="/respuestas" className="chip-liga"><I.Sobre size={15} />{plural(sinLeer, "correo")} que la IA no pudo leer</Liga>
      )}
    </div>
  );
}

function saludo(ahora = new Date()) {
  const h = Number(ahora.toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/Mexico_City" }));
  return h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches";
}

// «miércoles 5 nov», en la hora de Ciudad de México.
const fechaDeHoy = (ahora = new Date()) =>
  ahora.toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "short", timeZone: "America/Mexico_City" }).replace(",", "").replace(" de ", " ").replace(".", "");

const detalleRutas = (e: ResumenEvento) => {
  const n = cuantasRutas(e);
  return [resumenRutas(e.rutas) || null, (n > 1 || (!e.rutas.length && n)) && !/\bruta/i.test(nombreEvento(e)) ? plural(n, "ruta") : null].filter(Boolean).join(" · ");
};

function porQue(e: ResumenEvento, hoy: string): string {
  const s = siguiente(e, hoy).accion;
  if (s === ACCION_CIERRA_HOY) return `Cierra hoy con ${plural(e.ofertas, "oferta")}. Compara por ruta y cierra a ofertas para adjudicar.`;
  if (s === ACCION_HOY_POR_INVITAR) return "Cierra hoy, nadie ha ofertado y todavía hay carriers por invitar. Abre el evento para enviar las invitaciones.";
  if (s === ACCION_HOY_REVISAR) return "Cierra hoy y los carriers elegidos no están revisados, así que no se invitan. Revisa sus contactos.";
  if (s === ACCION_INVITAR_URGENTE) return "Cierra hoy y no hay ningún carrier invitado. En la página del evento ves si falta elegirlos o enviar las invitaciones.";
  if (s === ACCION_INSISTIR) return "Cierra hoy y no ha llegado ninguna oferta. Abre el evento para ver qué falta: invitar, revisar contactos, insistir o capturar una respuesta por correo.";
  if (s === ACCION_SIN_OFERTAS) return "Cerró sin ofertas: no hay nada que adjudicar ni entregar. Archívalo para sacarlo de tu lista.";
  if (s === "Adjudicar y entregar") return `Cerrado a ofertas con ${plural(e.ofertas, "oferta")}. Elige primario y respaldo por ruta y entrégalo a Rateware.`;
  if (s === "Cerrar a ofertas") return e.avance
    ? `Ya respondieron todos los carriers invitados (${plural(e.ofertas, "oferta")}). Puedes cerrar antes del plazo.`
    : `Ya llegaron todas las ofertas (${e.ofertas} de ${e.participaciones} invitaciones por ruta). Puedes cerrar antes del plazo.`;
  if (s === ACCION_ENVIAR_INVITACIONES) return "Ya hay carriers elegidos y revisados que todavía no reciben la invitación. Abre el evento para enviarla.";
  if (esRevisarContactos(s)) return "Hay carriers elegidos sin revisar: revisa sus contactos para poder invitarlos.";
  if (s === ACCION_TODOS_DECLINARON) return "Todos los carriers invitados declinaron y no llegó ninguna oferta. Suma carriers o archiva el evento.";
  if (s === ACCION_PUBLICAR_DE_NUEVO) return "Restaurado con invitaciones ya enviadas: los carriers no pueden ofertar hasta publicarlo de nuevo.";
  if (s === "Avisar a los carriers") return "Entregado a Rateware. Falta aprobar los avisos a los carriers.";
  if (s === ACCION_PUBLICAR_E_INVITAR) return `Sigue en borrador; el plazo es el ${fecha(e.plazo)}. Los carriers no pueden ofertar hasta publicarlo.`;
  if (s === ACCION_CAMBIAR_PLAZO) return `Sigue en borrador y su plazo (${fecha(e.plazo)}) ya pasó: muévelo antes de publicarlo.`;
  if (s === ACCION_PONER_PLAZO) return "Sigue en borrador y sin plazo: ponle uno antes de publicarlo.";
  if (s === ACCION_ELEGIR_CARRIERS) return "Sigue en borrador y sin carriers: elige a quién invitar.";
  if (s === ACCION_AGREGAR_RUTAS) return "Sigue en borrador y sin rutas: agrégalas antes de elegir carriers.";
  return "";
}

export function Hoy() {
  const { rol, modo } = useSesion();
  const lectura = useEventosCompartidos();
  const { carga, leer } = lectura;
  useReleerAlVolver(lectura);
  const eventos = carga.tipo === "ok" ? carga.datos : [];
  const hoy = hoyMexico();
  const esAdmin = rol === "admin";
  const tuyos = eventos.filter((e) => grupoDe(e, hoy, esAdmin) === "te_toca").sort(porUrgenciaEn(hoy));
  const bandeja = useBandeja(rol !== "viewer");
  const respuestas = contarBandeja(bandeja.carga);
  const sinEvento = tarjetaSinEvento(bandeja.carga, rol !== "viewer");
  const enCarriers = eventos.filter((e) => grupoDe(e, hoy, esAdmin) === "carriers").sort((a, b) => (a.plazo || "9999").localeCompare(b.plazo || "9999"));
  const viejos = eventos.filter((e) => grupoDe(e, hoy, esAdmin) === "borradores_viejos").length;
  const pruebas = eventos.filter((e) => grupoDe(e, hoy, esAdmin) === "pruebas").length;
  const [primero, ...resto] = tuyos;
  const puedeCrear = modo === "rateware" && rol !== "viewer";

  return (
    <section className="pagina hoy">
      <header className="cabecera">
        <div>
          <p className="miga">Hoy</p>
          <h1>{saludo()}</h1>
          <p className="tenue">{fechaDeHoy()}</p>
        </div>
      </header>
      {carga.tipo === "ok" && <Desactualizado leidoEn={carga.leidoEn} actualizar={leer} />}
      <EstadoVista carga={carga} reintentar={leer} />
      {carga.tipo === "ok" && (
        <div className="hoy-columna">
          {/* Un siguiente paso grande, como Fr8Link (4-dic): tarjeta oscura con un
              solo botón. Sin eventos por decidir, manda la bandeja de respuestas;
              «nada espera» solo cuando de verdad no hay nada. */}
          {primero ? (
            <div className={`tarjeta siguiente-paso oscuro${urgenciaDePlazo(primero.estado, primero.plazo, hoy) ? " urgente" : ""}`}>
              <p className="ceja">{nombreEvento(primero)} · Siguiente paso</p>
              <h2>{siguiente(primero, hoy).accion}</h2>
              <p>{porQue(primero, hoy)}</p>
              <p className="tenue">
                {[shipperAparte(primero), detalleRutas(primero) || null, `folio ${folioCorto(primero.folio)}`].filter(Boolean).join(" · ")}
                {primero.prueba && <> <Prueba /></>}
              </p>
              <div>
                <button className="btn-primario grande" onClick={() => ir(`/eventos/${primero.id}`)}>
                  Ir al paso <I.Flecha size={16} />
                </button>
              </div>
            </div>
          ) : sinEvento === "cargando" ? (
            <div className="tarjeta siguiente-paso tranquilo" role="status">
              <p className="tenue">Revisando si hay respuestas de carriers por atender…</p>
            </div>
          ) : sinEvento === "respuestas" ? (
            <div className="tarjeta siguiente-paso oscuro">
              <p className="ceja">Respuestas · Siguiente paso</p>
              <h2>Atiende {respuestas.hayMas ? "más de " : ""}{plural(respuestas.leidas + respuestas.sinLeer, "respuesta")} de carriers</h2>
              <p>
                {respuestas.leidas ? "La IA ya leyó " + plural(respuestas.leidas, "respuesta") + ". Confirma cada oferta o marca quién declinó; nada se guarda sin ti." : "La IA no pudo leerlas: ábrelas y captúralas tú."}
                {respuestas.sinLeer > 0 && respuestas.leidas > 0 && ` ${plural(respuestas.sinLeer, "correo")} sin leer por la IA.`}
              </p>
              <div>
                <Liga a="/respuestas" className="btn-primario grande">Ver respuestas <I.Flecha size={16} /></Liga>
              </div>
            </div>
          ) : (
            <div className="tarjeta siguiente-paso tranquilo">
              {respuestas.incompletas > 0 ? (
                <h2>{plural(respuestas.incompletas, "respuesta llegó incompleta", "respuestas llegaron incompletas")}</h2>
              ) : (
                <h2 className="fila-icono"><I.Check size={20} />{esAdmin ? "Ningún evento espera una decisión tuya" : "Nada pendiente para tu rol"}</h2>
              )}
              <p className="tenue">{enCarriers.length ? `${plural(enCarriers.length, "evento")} ${enCarriers.length === 1 ? "espera" : "esperan"} ofertas de los carriers.` : "No hay eventos abiertos."}</p>
              {respuestas.incompletas > 0 && (
                <p className="tenue">Rateware no mandó su evento o su correo completos, así que no salen en Respuestas: ábrelas desde la página de su evento.</p>
              )}
              {sinEvento === "tranquilo_sin_bandeja" && (
                <p className="tenue">No se pudo leer la bandeja de respuestas. <Liga a="/respuestas">Ábrela en Respuestas</Liga> para revisarla.</p>
              )}
              {puedeCrear && (
                <div>
                  <Liga a="/rfx/new" className="btn-primario grande">
                    <I.Mas size={16} /> Nuevo evento
                  </Liga>
                </div>
              )}
            </div>
          )}

          {resto.length > 0 && (
            <div className="tarjeta">
              <h3 className="fila-icono"><I.Mano size={16} />También te toca</h3>
              {resto.slice(0, 8).map((e) => (
                <Liga key={e.id} a={`/eventos/${e.id}`} className="pendiente">
                  <span className="crece">
                    <b>{nombreEvento(e)}</b>
                    <span className="tenue"> · {detalleRutas(e) || folioCorto(e.folio)}{e.plazo ? ` · plazo ${fecha(e.plazo)}` : ""}</span>
                  </span>
                  <span className="pendiente-cta">{siguiente(e, hoy).accion} <I.Flecha size={14} /></span>
                </Liga>
              ))}
              {resto.length > 8 && (
                <Liga a="/eventos" className="pendiente mas">
                  <span className="crece tenue">{plural(resto.length - 8, "evento")} más</span>
                  <span className="pendiente-cta">Ver en Eventos <I.Flecha size={14} /></span>
                </Liga>
              )}
            </div>
          )}

          {enCarriers.length > 0 && (
          <div className="tarjeta">
            <h3 className="fila-icono"><I.Reloj size={16} />Esperando a los carriers</h3>
            {enCarriers.slice(0, 8).map((e) => (
                <Liga key={e.id} a={`/eventos/${e.id}`} className="pendiente">
                  <span className="crece">
                    <b>{nombreEvento(e)}</b>
                    <span className="tenue"> · {detalleRutas(e) || folioCorto(e.folio)}</span>
                  </span>
                  <span className="mono tenue pendiente-dato">{plural(e.ofertas, "oferta")} · {e.plazo ? `plazo ${fecha(e.plazo)}` : "sin plazo"}</span>
                </Liga>
              ))}
          </div>
          )}

          {rol !== "viewer" && <RespuestasPorAtender carga={bandeja.carga} />}
          {modo === "rateware" && <Indicadores />}
          <div className="atajos-chips">
            {/* Sin nada pendiente, la tarjeta ya trae «Nuevo evento»: no se repite. */}
            {puedeCrear && primero && (
              <Liga a="/rfx/new" className="chip-liga">
                <I.Mas size={15} />Nuevo evento
              </Liga>
            )}
            <Liga a="/quotedesk" className="chip-liga" title="Cotiza un spot con tarifario y margen">
              <I.Calculadora size={15} />Cotizar un spot
            </Liga>
            <Liga a="/crm" className="chip-liga" title="Ficha, etapa y contacto de cada carrier">
              <I.Camion size={15} />Carriers
            </Liga>
          </div>
          {(viejos > 0 || pruebas > 0) && (
            <p className="nota">
              {/* Cada liga abre su grupo en Eventos, no «Te toca» (B6). */}
              {viejos > 0 && <Liga a="/eventos?grupo=borradores_viejos" title="No cuentan como pendientes">{plural(viejos, "borrador vencido", "borradores vencidos")}</Liga>}
              {viejos > 0 && pruebas > 0 && " · "}
              {pruebas > 0 && <Liga a="/eventos?grupo=pruebas" title="No cuentan como pendientes">{`${plural(pruebas, "evento")} de prueba`}</Liga>}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
