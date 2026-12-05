import { nombreProveedorCorreoRfx } from "../dominio/correo-rfx.js";
import { createContext, lazy, useContext, Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AdjudicacionesEvento, useAdjudicacion } from "./AdjudicacionPendiente";
import { ErrorApi, type AvanceEnvio } from "../cliente/api";
import { proyeccionLoads } from "../dominio/loads";
import { operacionAdjudicacion } from "../dominio/operacion";
import {
  avisoDe,
  avisoEnviable,
  activas,
  bloqueoVersionEntrega,
  candadosAdjudicacion,
  candadosAviso,
  conOferta,
  hoyMexico,
  primario,
  propuestaPrimarios,
  vistaInicialOfertas,
  puedeAdjudicar,
  recorrido,
  revisarCondiciones,
  respaldosActivos,
  rutaDecidida,
  versionMasReciente,
  versionVigente,
  type Candado,
  type ClavePaso,
  type Contexto,
  ACCION_SIN_OFERTAS,
  ACCION_HOY_SIN_OFERTAS,
  ACCION_TODOS_DECLINARON
} from "../dominio/recorrido";
import { ContextoEventos } from "./Eventos";
import { audienciaInvitacion, estadoRevision, MOTIVO_OMISION, resumenOmisiones } from "../dominio/revision";
import { hojaComparativo, nombreArchivo } from "../dominio/exportar";
import { cambiosComerciales, describirModelo, modeloDeCaptura, MODELOS, nombreModelo, porcentajeModelo, tarifaVenta, textoModelosAceptados } from "../dominio/modelo";
import { SIN_OFERTAS, bloqueoArchivar, bloqueoRestaurar, bloqueoBorradoresInvitacion, bloqueoCambioPlazo, bloqueoCerrarSinAdjudicar, bloqueoPublicar, bloqueoDesierta, bloqueoReabrirRuta, bloqueoReRevision, bloqueoRespondio, bloqueoRevision, candidatasCaptura, marcablesRespondio, rutasSinDecidir, sinActividad } from "../dominio/acciones-mesa";
import { eventoSinAvisos } from "../dominio/protegidos.js";
import { candidatosRecordatorio, carriersPorEscribir, claveIntento, esperaRespuesta, etiquetaSeguimiento, intentosPorPreparar, intentosWhatsapp, preguntaAlCarrier, PROFUNDIDAD_MINIMA, recordatorio, rutasSinProfundidad, seguimiento, siguienteIntento, textoIntento, type EstadoSeguimiento } from "../dominio/seguimiento";
import { crearXlsx } from "../dominio/xlsx";
import { dentroDeObjetivo, fueraDeAceptados, masBajaComparable, modelosMixtos, ofertasOrdenadas, rangoRutas, respaldosDisponibles, resumenPorRuta, sinModelo, type OfertaSinModelo } from "../dominio/resumenOfertas";
import type { CarrierFit } from "../dominio/carrierFit";
import type { Telefono } from "../dominio/telefonos";
import { ContactosDeMesa, contextoDeContactos } from "./ContactosDeMesa";
import * as I from "./Iconos";
import { NOMBRE_FAMILIA, type HistorialSegmento } from "../dominio/segmento";
import { planearTandas, TAMANO_TANDA } from "../dominio/tandas";
import type { Aviso, Detalle, EntregaLocal, ModeloComercial, OfertaVersion, Participacion, Recibo, Ruta } from "../dominio/tipos";
import { EditorCondiciones, ListaCondiciones, MatrizCondiciones } from "./condiciones";
import { aCarga, avisar, Confirmar, Desactualizado, dinero, dineroOferta, EstadoVista, fecha, Liga, monedaComun, plural, sinMoneda, Prueba, type Carga } from "./comun";
import { useSesion } from "./sesion";
import { ReportarFr8Desk } from "./fr8desk";
import { pluralize } from "../bidware/i18n/language";
import { avisoSiguiente, fichaCierraHoy, folioCorto, nombreEvento, shipperAparte } from "./eventosVista";
import { LecturaIA } from "./LecturaIA";
import { Bw } from "./bidware";
import { PanelPropuesta } from "./PropuestaShipper";
import { cargarPantalla } from "./recargaVersion";
import { leerMonto, leerNumero, monedaDistinta } from "../dominio/montos";

// Corregir una ruta y ver la preselección de carriers: módulos de Bidware, cargados al usarse.
const Preseleccion = lazy(() => cargarPantalla(() => import("../bidware/features/rfx-admin/CarrierPreselection")).then((m) => ({ default: m.CarrierPreselection })));

// Fecha corta sin hora, para columnas angostas.
const dia = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" }) : "—";
const TONO_SEGUIMIENTO: Record<EstadoSeguimiento, string> = { oferto: "ok", sin_abrir: "warn", abrio_correo: "warn", abrio: "warn", rebote: "err", respondio: "info", declino: "" };

const SIN_ENTREGA: EntregaLocal = { estado: "sin_preparar", operationId: null, error: null };
const ESTADO_ENTREGA: Record<EntregaLocal["estado"], string> = { sin_preparar: "por entregar", preparada: "preparada", enviada: "enviada", confirmada: "confirmada", rechazada: "rechazada", incierta: "incierta" };

// Los 11 pasos se agrupan en cinco etapas: cada etapa es una vista. Así cada
// clic en el riel cambia lo que se ve y no hay pasos que muestren lo mismo.
type ClaveEtapa = "evento" | "carriers" | "ofertas" | "entrega" | "aviso";
const ETAPAS: { clave: ClaveEtapa; titulo: string; pasos: ClavePaso[] }[] = [
  { clave: "evento", titulo: "Necesidad y evento", pasos: ["necesidad", "evento"] },
  { clave: "carriers", titulo: "Carriers e invitación", pasos: ["carriers", "invitacion"] },
  { clave: "ofertas", titulo: "Ofertas y adjudicación", pasos: ["ofertas", "comparar", "cierre", "adjudicar"] },
  { clave: "entrega", titulo: "Entrega a Rateware", pasos: ["entrega", "loads"] },
  { clave: "aviso", titulo: "Aviso al carrier", pasos: ["aviso"] }
];
const etapaDe = (clave: ClavePaso): ClaveEtapa => ETAPAS.find((e) => e.pasos.includes(clave))!.clave;

const FocoContactos = createContext<(id: string) => void>(() => {});
// Abre «Cambiar plazo» del encabezado desde un paso (publicar pide plazo vigente, A1 y C1).
const AbrirPlazo = createContext<() => void>(() => {});

export function Mesa({ id }: { id: string }) {
  const s = useSesion();
  const location = useLocation();
  const [parametros, setParametros] = useSearchParams();
  // Llegó desde la bandeja de Respuestas: se abre en Ofertas con ese borrador.
  const respuesta = parametros.get("respuesta");
  const [carga, setCarga] = useState<Carga<Detalle>>({ tipo: "cargando" });
  const [entrega, setEntrega] = useState<EntregaLocal>(SIN_ENTREGA);
  const [recibo, setRecibo] = useState<Recibo | null>(null);
  const [vista, setVista] = useState<ClaveEtapa | null>(null);
  // Ficha abierta en el panel lateral (Respuestas, Seguimiento, Sumar carriers, Contactos, Fr8Desk); null = la de omisión.
  const [pestana, setPestana] = useState<string | null>(null);
  const [porRevisar, setPorRevisar] = useState(0);
  const [aviso, setAvisoMsg] = useState<{ tipo: "ok" | "error"; texto: string } | null>(null);
  const [plazoAbierto, setPlazoAbierto] = useState(false);
  // Hoy, Eventos y el contador del menú se releen tras cada acción (A3).
  const listas = useContext(ContextoEventos);
  const actualPrevio = useRef<string | null>(null);
  const secuencia = useRef(0);
  const contexto = JSON.stringify([s.identidad, s.modo, s.rol, s.correo, s.usuarioSimulado]);
  const origen = useMemo(() => ({ api: s.api, id, recibo, listo: s.listo, contexto }), [s.api, id, recibo, s.listo, contexto]);
  const dueno = useRef<typeof origen | null>(null);
  // Origen (evento, sesión, recibo) que ya se leyó completo: la primera lectura de cada uno pinta sin esperar a Gmail.
  const leidoDe = useRef<typeof origen | null>(null);

  // No pintar el detalle ni conservar estado local de otra fuente, evento o sesión.
  useLayoutEffect(() => {
    setCarga({ tipo: "cargando" });
    setEntrega(SIN_ENTREGA);
    setRecibo(null);
    setVista(null);
    setPestana(null);
    setPorRevisar(0);
    setAvisoMsg(null);
    setPlazoAbierto(false);
    actualPrevio.current = null;
  }, [s.api, id, s.listo, contexto]);
  // El recibo también pertenece a la lectura: una clausura anterior no debe releer sin él.
  useLayoutEffect(() => {
    dueno.current = origen.listo ? origen : null;
    secuencia.current++;
    return () => { dueno.current = null; secuencia.current++; };
  }, [origen]);

  const leer = useCallback(async () => {
    if (!origen.listo || dueno.current !== origen) return false;
    const lectura = ++secuencia.current;
    const vigente = () => secuencia.current === lectura && dueno.current === origen;
    try {
      // Primera apertura: se pinta en cuanto llega lo de Rateware y Gmail se completa después.
      // Al releer tras una acción ya hay algo en pantalla y se espera la lectura completa.
      const primera = leidoDe.current !== origen;
      const datos = await origen.api.detalle(origen.id, origen.recibo, primera ? (previo) => { if (vigente()) setCarga((c) => (c.tipo === "ok" ? c : { tipo: "ok", datos: previo, leidoEn: Date.now() })); } : undefined);
      if (vigente()) {
        leidoDe.current = origen;
        setCarga({ tipo: "ok", datos, leidoEn: Date.now() });
        return true;
      }
    } catch (e) {
      if (vigente()) setCarga(aCarga(e));
    }
    return false;
  }, [origen]);
  useEffect(() => {
    void leer();
  }, [leer]);

  // La fecha se vuelve a leer con cada carga («Actualizar»): pasada la medianoche
  // el plazo de hoy cambia y con él lo urgente.
  const ctx: Contexto = useMemo(() => ({ rol: s.rol, hoy: hoyMexico(), entrega }), [s.rol, entrega, carga]);
  const r = carga.tipo === "ok" ? recorrido(carga.datos, ctx) : null;
  const claveActual = r ? (r.actual?.clave ?? "fin") : null;
  // Cuando el recorrido avanza (se cerró, se adjudicó, llegó el recibo…), la
  // Mesa sigue al paso nuevo aunque antes se haya elegido otra etapa a mano.
  useEffect(() => {
    if (claveActual === null) return;
    if (actualPrevio.current !== null && actualPrevio.current !== claveActual) setVista(null);
    actualPrevio.current = claveActual;
  }, [claveActual]);

  // Desde la bandeja: la etapa de Ofertas queda elegida aunque luego se quite ?respuesta de la dirección.
  useEffect(() => {
    // La ficha queda elegida: LecturaIA quita ?respuesta al abrir el borrador y el panel no debe cerrarse solo.
    if (respuesta) { setVista("ofertas"); setPestana("respuestas"); }
  }, [respuesta, id]);

  // En móvil el riel es una tira horizontal: que la etapa a la vista no quede fuera.
  useEffect(() => {
    if (window.matchMedia("(max-width: 860px)").matches) document.querySelector(".riel .visto")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [vista, claveActual]);

  if (carga.tipo !== "ok" || !r) return <EstadoVista carga={carga} reintentar={leer} />;
  const d = carga.datos;
  // Con el plazo encima manda el siguiente paso, aunque no quede un paso «actual»
  // (por ejemplo, todos los invitados declinaron): así se ve «Archivar» o Seguimiento.
  // Archivado: abre en el evento, donde está «Restaurar a borrador» (A4).
  const etapaActual: ClaveEtapa = r.siguiente.urgente && r.siguiente.clave ? etapaDe(r.siguiente.clave) : r.actual ? etapaDe(r.actual.clave) : d.evento.estado === "archivado" ? "evento" : "aviso";
  const actual = vista ?? (respuesta ? "ofertas" : etapaActual);
  // Falta profundidad (o hay carriers sumados por invitar): en Ofertas también
  // se ven los sugeridos y la invitación, para sumar sin cambiar de etapa.
  const audiencia = audienciaInvitacion(d);
  const sumarCarriers = d.evento.estado === "abierto" && (rutasSinProfundidad(d).length > 0 || audiencia.aptas.length + audiencia.omitidas.length > 0);
  const verInvitacion = actual === "carriers" || (actual === "ofertas" && sumarCarriers);
  const sinOfertasPorArchivar = actual === "ofertas" && r.siguiente.accion === ACCION_SIN_OFERTAS && ctx.rol === "admin";

  const accion = async <T,>(f: () => Promise<T>, ok?: string | ((r: T) => string)) => {
    setAvisoMsg(null);
    try {
      const r = await f();
      if (ok) avisar(typeof ok === "function" ? ok(r) : ok);
    } catch (e) {
      // Sin nombres de variables ni claves internas en pantalla.
      const extra = e instanceof ErrorApi && e.code === "ESCRITURA_NO_AUTORIZADA" ? " Fr8Bid no tiene activadas las escrituras en Rateware." : e instanceof ErrorApi && e.code === "SOLO_BORRADORES" ? " Por ahora Fr8Bid solo puede dejar borradores en Rateware." : "";
      setAvisoMsg({ tipo: "error", texto: (e instanceof Error ? e.message : String(e)) + extra });
    }
    await leer();
    // Sin «Cargando…»: las listas conservan lo que muestran mientras se releen.
    void listas?.refrescar();
  };

  const etapas = ETAPAS.map((e) => {
    const pasos = r.pasos.filter((x) => e.pasos.includes(x.clave));
    const enCurso = pasos.find((x) => x.estado === "actual");
    const estado = enCurso ? "actual" : pasos.every((x) => x.estado === "hecho") ? "hecho" : pasos.find((x) => x.estado !== "hecho")!.estado;
    const foco = enCurso ?? pasos.find((x) => x.estado !== "hecho") ?? pasos[pasos.length - 1];
    return { ...e, n: ETAPAS.indexOf(e) + 1, pasos, estado, foco };
  });

  const p = { d, ctx, accion, entrega, setEntrega, recibo, setRecibo };
  const destino: ClaveEtapa = r.siguiente.clave ? etapaDe(r.siguiente.clave) : etapaActual;
  // Pestañas de apoyo: solo las que aplican a la etapa a la vista. Contactos ya no
  // se abre solo (listaba cada carrier del evento dentro de la página).
  const quitarRespuesta = () => setParametros((p) => { const next = new URLSearchParams(p); next.delete("respuesta"); return next; }, { replace: true });
  // La ficha cuenta lo que hay que atender en Seguimiento: sin respuesta, rebotes y respuestas sin tarifa.
  const sinResponder = d.evento.estado === "abierto" ? seguimiento(d, ctx.hoy).filter((x) => x.estado !== "declino" && x.estado !== "oferto").length : 0;
  const pestanas: PestanaEvento[] = [
    // Montada siempre: lee sola los correos nuevos y da el número de la ficha.
    ...(actual === "ofertas" ? [{ clave: "respuestas", titulo: "Respuestas por correo", cuenta: porRevisar, siempre: true, contenido: <LecturaIA d={d} accion={accion} advertenciaReal={ADVERTENCIA_REAL(s, d)} abrir={respuesta} alAbrir={quitarRespuesta} alContar={setPorRevisar} /> }] : []),
    ...(actual === "ofertas" && d.evento.estado === "abierto" ? [{ clave: "seguimiento", titulo: "Seguimiento", cuenta: sinResponder, contenido: <PanelSeguimiento d={d} ctx={ctx} accion={accion} /> }] : []),
    ...(actual === "ofertas" && sumarCarriers ? [{ clave: "sumar", titulo: "Sumar carriers", contenido: <><PanelInvitacion {...p} /><MasCarriers {...p} /></> }] : []),
    // Carriers: invitar es el paso; buscar más carriers es apoyo (4-dic).
    ...(actual === "carriers" ? [{ clave: "faltan", titulo: "¿Faltan carriers?", contenido: <MasCarriers {...p} /> }] : []),
    // Aviso: avisar es el paso; la propuesta al shipper es apoyo (4-dic).
    ...(actual === "aviso" ? [{ clave: "propuesta", titulo: "Propuesta al shipper", contenido: <PanelPropuesta d={d} ctx={ctx} accion={accion} /> }] : []),
    ...(verInvitacion || parametros.has("contacto") ? [{ clave: "contactos", titulo: "Contactos de carriers", contenido: <ContactosDeMesa detalle={d} actualizar={() => { void leer(); }} /> }] : []),
    { clave: "fr8desk", titulo: "Fr8Desk", contenido: <ReportarFr8Desk eventoId={id} asuntoInicial={`${d.evento.folio} · ${d.evento.nombre}`} /> }
  ];
  // Un paso, una pantalla (concepto A, 4-dic): el panel lateral no se abre solo,
  // salvo que la dirección pida un contacto o una respuesta de la bandeja.
  const porOmision = parametros.has("contacto") ? "contactos" : respuesta && actual === "ofertas" ? "respuestas" : "";
  // Si la pestaña elegida ya no aplica a esta etapa, vuelve la de omisión.
  const pestanaAbierta = pestana === "" ? "" : pestana && pestanas.some((x) => x.clave === pestana) ? pestana : porOmision;
  // «Cierra hoy sin ofertas» y «Sumar carriers o archivar» abren una ficha: la tarjeta sale aunque ya estés en la etapa.
  const verSiguiente = avisoSiguiente(r, destino === actual, [ACCION_HOY_SIN_OFERTAS, ACCION_TODOS_DECLINARON]);
  const claveIntento = "fr8bid.adjudicacion:" + JSON.stringify([id, contexto]);
  return (
    <AdjudicacionesEvento key={claveIntento} clave={claveIntento} d={d} ctx={ctx} accion={accion} actualizar={leer}>
    <FocoContactos.Provider value={empresa => {
      const contactosContexto = contextoDeContactos(id, s);
      setParametros(p => { const next = new URLSearchParams(p); if (location.state?.contactosContexto !== contactosContexto) next.delete("contactoFiltro"); next.set("contacto", empresa); return next; },
        { replace: true, state: { ...(typeof location.state === "object" && location.state ? location.state : {}), contactosContexto } });
      setPestana("contactos");
    }}>
    <AbrirPlazo.Provider value={() => { setPlazoAbierto(true); requestAnimationFrame(() => document.querySelector(".ajuste-evento")?.scrollIntoView({ block: "center", behavior: "smooth" })); }}>
    <section className="pagina-evento">
      <header className="cabecera">
        <div>
          <p className="miga">
            <Liga a="/eventos">Eventos</Liga> / <span className="mono" title={d.evento.folio}>{folioCorto(d.evento.folio)}</span>
          </p>
          {/* El mismo nombre que en Hoy y en Eventos; el shipper va aparte. */}
          <h1>{nombreEvento(d.evento)}</h1>
          {/* Una sola línea: el shipper solo cuando el título no lo dice ya. */}
          <p className="tenue">
            {[shipperAparte(d.evento), [...new Set(d.rutas.map((x) => x.equipo))].join(", ") || null, plural(d.rutas.length, "ruta"), (d.evento.cierre?.plazoOriginal ?? d.evento.plazo) ? `plazo ${fecha(d.evento.cierre?.plazoOriginal ?? d.evento.plazo)}` : "sin plazo"].filter(Boolean).join(" · ")}
          </p>
          <AjustesEvento d={d} ctx={ctx} accion={accion} archivar={s.modo === "rateware" && actual !== "evento" && !sinOfertasPorArchivar} abierto={plazoAbierto} setAbierto={setPlazoAbierto} />
        </div>
        <div className="etiquetas">
          {d.evento.prueba && <Prueba />}
          <span className="pill">{ESTADO[d.evento.estado]}</span>
        </div>
      </header>
      <Desactualizado leidoEn={carga.leidoEn} actualizar={leer} />
      {aviso && <div className={aviso.tipo === "ok" ? "estado estado-ok" : "estado estado-error"} role="status">{aviso.texto}</div>}

      <div className="mesa">
        <nav className="riel compacto" aria-label="Recorrido">
          <ol>
            {etapas.map((e) => (
              <li key={e.clave} className={`paso paso-${e.estado} ${actual === e.clave ? "visto" : ""}`}>
                <button onClick={() => setVista(e.clave)} aria-current={actual === e.clave ? "step" : undefined} title={e.pasos.length > 1 ? e.pasos.map((x) => `${x.estado === "hecho" ? "✓ " : ""}${x.titulo}`).join(" · ") : e.titulo}>
                  <span className="marca-paso">{e.estado === "hecho" ? "✓" : e.n}</span>
                  <span>
                    <b>{e.titulo}</b>
                    {e.estado === "actual" && <small>{e.foco.detalle}</small>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="centro">
          {/* Siguiente paso como Fr8Link (4-dic): tarjeta oscura con un solo botón
              cuando te toca; una línea tranquila cuando se espera a otros. */}
          {verSiguiente === "nada" ? null : verSiguiente === "aviso" ? (
            // Ya estás en el paso: sin tarjeta ni botón, pero lo urgente se dice (4-dic).
            <div className="siguiente urgente" role="status">
              <span className="fila-icono"><I.Reloj size={16} /><span><b>{r.siguiente.accion}</b>{r.siguiente.porque ? <> · {r.siguiente.porque}</> : null}</span></span>
            </div>
          ) : verSiguiente === "tarjeta" ? (
            <div className={`tarjeta siguiente-paso oscuro en-evento${r.siguiente.urgente ? " urgente" : ""}`}>
              <p className="ceja">Siguiente paso</p>
              <h2>{r.siguiente.accion}</h2>
              {r.siguiente.porque && <p>{r.siguiente.porque}</p>}
              <div>
                <button className="btn-primario" onClick={() => {
                  if (destino !== actual) setVista(destino);
                  // Seguimiento dice a quién se puede insistir: se abre aunque haya otra pestaña a la vista.
                  // Sin nadie a quién insistir (todos declinaron), Respuestas por correo.
                  const aFicha = r.siguiente.accion === ACCION_HOY_SIN_OFERTAS;
                  if (aFicha) setPestana(fichaCierraHoy(seguimiento(d, ctx.hoy).map((x) => x.estado)));
                  // Todos declinaron (A4): «Sumar carriers»; archivar está junto al título.
                  const aSumar = r.siguiente.accion === ACCION_TODOS_DECLINARON && sumarCarriers;
                  if (aSumar) setPestana("sumar");
                  if (!aFicha && !aSumar) requestAnimationFrame(() => document.getElementById("paso-actual")?.scrollIntoView({ block: "start", behavior: "smooth" }));
                }}>{r.siguiente.accion === ACCION_TODOS_DECLINARON && sumarCarriers ? "Sumar carriers" : "Ir al paso"} <I.Flecha size={15} /></button>
              </div>
            </div>
          ) : (
            <div className="siguiente">
              {r.actual || r.siguiente.urgente ? (
                <span className="fila-icono">
                  <I.Reloj size={16} />
                  <span>{r.siguiente.quien === "Carriers" ? "Esperando a los carriers" : r.siguiente.quien === "Sistema" ? "Esperando a Loads" : `Le toca al ${r.siguiente.quien}`}: <b>{r.siguiente.accion}</b></span>
                </span>
              ) : (
                // «Recorrido completo» o «Archivado»: lo dice el recorrido, no la página (A4).
                <span className="fila-icono">{d.evento.estado === "archivado" ? <I.Bandeja size={16} /> : <I.Check size={16} />}{r.siguiente.accion}{r.siguiente.porque ? <span className="tenue"> · {r.siguiente.porque}</span> : null}</span>
              )}
              {actual !== etapaActual && r.actual && <button className="btn-texto con-icono" onClick={() => setVista(null)}>Ir al paso actual<I.Flecha size={14} /></button>}
            </div>
          )}
          {/* Lo que se decide en esta etapa va arriba; lo de apoyo queda en
              pestañas abajo, como Bitácora y Contratos en Fr8Link (4-dic). */}
          <PestanasEvento
            pestanas={pestanas}
            abierta={pestanaAbierta}
            onAbrir={(c) => setPestana(c === pestanaAbierta ? "" : c)}
          />
          <div id="paso-actual" className="etapa-vista">
            {sinOfertasPorArchivar && <AccionesEvento d={d} accion={accion} />}
            {actual === "evento" && <PanelEvento {...p} />}
            {actual === "ofertas" && <PanelComparar {...p} />}
            {actual === "carriers" && <PanelInvitacion {...p} />}
            {actual === "entrega" && <PanelEntrega {...p} />}
            {actual === "aviso" && <PanelAviso {...p} />}
            {s.modo === "rateware" && (actual === "evento" || d.evento.estado === "archivado") && ctx.rol === "admin" && !sinOfertasPorArchivar && <AccionesEvento d={d} accion={accion} />}
          </div>
          {s.modo === "rateware" && <MasDelEvento id={id} borrador={d.evento.estado === "borrador"} />}
        </div>
      </div>
    </section>
    </AbrirPlazo.Provider>
    </FocoContactos.Provider>
    </AdjudicacionesEvento>
  );
}

// Archivar, restaurar y borrar viven en la página del evento (antes solo en la
// pantalla heredada «Detalle completo», ya retirada). Archivar lo saca de las listas activas y no cierra ni avisa nada.
// Borrar es definitivo y solo para un borrador sin actividad; Rateware lo vuelve
// a revisar y lo borra en un solo paso.
// Ajustes del evento a la mano en cualquier paso (4-dic, Jose: «no puedo
// modificar la fecha que cierra un evento»): cambiar el plazo y archivar. Solo el
// Administrador; el servidor repite cada candado.
function diaSiguiente(dia: string): string {
  const f = new Date(`${dia}T12:00:00Z`);
  f.setUTCDate(f.getUTCDate() + 1);
  return f.toISOString().slice(0, 10);
}

function AjustesEvento({ d, ctx, accion, archivar, abierto, setAbierto }: Pick<Props, "d" | "ctx" | "accion"> & { archivar: boolean; abierto: boolean; setAbierto: (v: boolean) => void }) {
  const s = useSesion();
  const plazoActual = d.evento.plazo ? d.evento.plazo.slice(0, 10) : null;
  const minimo = diaSiguiente(plazoActual && plazoActual > ctx.hoy ? plazoActual : ctx.hoy);
  const [nueva, setNueva] = useState(minimo);
  useEffect(() => { setNueva(minimo); }, [d.evento.id, minimo]);
  if (ctx.rol !== "admin") return null;
  // Si el plazo no se puede mover (cerrado, adjudicado, archivado, protegido…), el botón no aparece.
  const plazoPosible = !bloqueoCambioPlazo(d, "9999-12-31", ctx.hoy);
  const motivoPlazo = bloqueoCambioPlazo(d, nueva, ctx.hoy);
  // Solo donde el servidor lo acepta: sin rutas adjudicadas ni entrega (A5).
  const verArchivar = archivar && !bloqueoArchivar(d);
  if (!plazoPosible && !verArchivar) return null;
  return (
    <>
      <div className="ajustes-evento">
        {plazoPosible && (
          <button className={`btn-chico${abierto ? " activo" : ""}`} onClick={() => setAbierto(!abierto)} aria-expanded={abierto}>
            <I.Reloj size={13} />{plazoActual ? "Cambiar plazo" : "Poner plazo"}
          </button>
        )}
        {verArchivar && (
          <Confirmar
            etiqueta="Archivar"
            clase="btn-chico"
            icono={<I.Bandeja size={13} />}
            advertencia={<>Saca «{nombreEvento(d.evento)}» de las listas activas. Rutas, ofertas y borradores se quedan como están; no cierra el evento ni avisa a nadie. Se puede restaurar. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => accion(() => s.api.archivar(d.evento.id), "Evento archivado.")}
          />
        )}
      </div>
      {abierto && plazoPosible && (
        <div className="tarjeta ajuste-evento" role="group" aria-label={plazoActual ? "Cambiar plazo" : "Poner plazo"}>
          <label className="campo">
            <span>Plazo nuevo (hora de México, cierra a las 23:59)</span>
            <input type="date" value={nueva} min={minimo} onChange={(e) => setNueva(e.target.value)} />
          </label>
          <p className="tenue">Plazo actual: {plazoActual ? fecha(plazoActual) : "sin plazo"}. Solo se mueve hacia adelante; para cerrar antes usa «Cerrar a ofertas» en Ofertas. No avisa a nadie.</p>
          {motivoPlazo && nueva && <p className="tenue">{motivoPlazo}</p>}
          <Confirmar
            etiqueta={`Mover plazo al ${fecha(nueva)}`}
            icono={<I.Reloj size={15} />}
            deshabilitado={!!motivoPlazo}
            firma={JSON.stringify([d.evento.id, plazoActual, nueva])}
            advertencia={<>El plazo de «{nombreEvento(d.evento)}» pasa {plazoActual ? `del ${fecha(plazoActual)} ` : ""}al {fecha(nueva)}. Si alguien lo cambió mientras tanto, no se aplica. No envía nada a los carriers. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => { setAbierto(false); return accion(() => s.api.cambiarPlazo(d.evento.id, nueva, plazoActual), `Plazo movido al ${fecha(nueva)}.`); }}
          />
        </div>
      )}
    </>
  );
}

function AccionesEvento({ d, accion }: Pick<Props, "d" | "accion">) {
  const s = useSesion();
  const navegar = useNavigate();
  // Solo se ofrece archivar donde el servidor lo acepta: ni entregado ni con
  // rutas adjudicadas (A5); su entrega y sus avisos se comprueban con «adjudicado».
  const archivable = !bloqueoArchivar(d);
  const borrable = d.evento.estado === "borrador" && sinActividad(d);
  if (d.evento.estado === "archivado") {
    const motivo = bloqueoRestaurar(d);
    return (
      <div className="linea-accion">
        <span className="linea-icono"><I.Bandeja size={16} /></span>
        <p className="tenue">Este evento está archivado y fuera de las listas activas.{motivo ? ` ${motivo}` : ""}</p>
        {!motivo && <Confirmar
          etiqueta="Restaurar a borrador"
          clase="btn-secundario"
          icono={<I.Bandeja size={15} />}
          advertencia={<>«{nombreEvento(d.evento)}» vuelve a las listas como borrador, con sus rutas y ofertas como estaban. No lo publica ni avisa a nadie. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.restaurar(d.evento.id), "Evento restaurado a borrador.")}
        />}
      </div>
    );
  }
  if (!archivable && !borrable) return null;
  return (
    <div className="linea-accion">
      <span className="linea-icono"><I.Bandeja size={16} /></span>
      <p className="tenue">{borrable ? "¿Ya no se usará? Archívalo para sacarlo de las listas o bórralo: sigue en borrador y nadie lo ha visto." : "¿Ya no se usará? Archívalo para sacarlo de las listas activas."}</p>
      {archivable && (
        <Confirmar
          etiqueta="Archivar"
          clase="btn-secundario"
          icono={<I.Bandeja size={15} />}
          advertencia={<>Saca «{nombreEvento(d.evento)}» de las listas activas. Rutas, ofertas y borradores se quedan como están; no cierra el evento ni avisa a nadie. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.archivar(d.evento.id), "Evento archivado.")}
        />
      )}
      {borrable && (
        <Confirmar
          etiqueta="Borrar"
          clase="btn-secundario"
          advertencia={<>Borra «{nombreEvento(d.evento)}» con sus {plural(d.rutas.length, "ruta")} para siempre; no se puede deshacer. Rateware solo lo borra si sigue en borrador y sin invitaciones ni ofertas. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(async () => { await s.api.borrar(d.evento.id); navegar("/eventos"); }, "Evento borrado.")}
        />
      )}
    </div>
  );
}

// Las pantallas de Bidware del mismo evento, mientras se integran a la Mesa.
type PestanaEvento = { clave: string; titulo: string; contenido: JSX.Element; cuenta?: number; siempre?: boolean };

// Fichas del evento (concepto A, 4-dic): una fila de fichas con su número y un
// panel lateral que abre una a la vez. La página se queda con una sola decisión.
// Lo ya abierto sigue montado (oculto) para no perder lo que se estaba escribiendo.
function PestanasEvento({ pestanas, abierta, onAbrir }: { pestanas: PestanaEvento[]; abierta: string; onAbrir: (clave: string) => void }) {
  const [vistas, setVistas] = useState<string[]>([]);
  useEffect(() => {
    if (abierta && !vistas.includes(abierta)) setVistas((v) => [...v, abierta]);
  }, [abierta, vistas]);
  const activa = pestanas.find((x) => x.clave === abierta);
  const panel = useRef<HTMLElement>(null);
  // Panel modal: el foco entra al abrir, Tab no sale de él, Esc lo cierra y el
  // foco regresa a la ficha que lo abrió.
  useEffect(() => {
    if (!activa) return;
    const origen = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onAbrir(activa.clave); return; }
      if (e.key !== "Tab" || !panel.current) return;
      const dentro = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex='-1'])")].filter((x) => x.offsetParent !== null);
      if (!dentro.length) { e.preventDefault(); return; }
      const primero = dentro[0];
      const ultimo = dentro[dentro.length - 1];
      const enPanel = panel.current.contains(document.activeElement);
      if (e.shiftKey && (!enPanel || document.activeElement === primero || document.activeElement === panel.current)) { e.preventDefault(); ultimo.focus(); }
      else if (!e.shiftKey && (!enPanel || document.activeElement === ultimo)) { e.preventDefault(); primero.focus(); }
    };
    window.addEventListener("keydown", tecla);
    return () => { window.removeEventListener("keydown", tecla); origen?.focus(); };
  }, [activa?.clave]);
  return (
    <div className="pestanas-evento" id="pestanas-evento">
      <div className="fichas-evento" role="toolbar" aria-label="Más del evento">
        {pestanas.map((x) => (
          <button key={x.clave} type="button" aria-expanded={x.clave === abierta} aria-controls={x.siempre || x.clave === abierta || vistas.includes(x.clave) ? `panel-${x.clave}` : undefined} className={`ficha${x.clave === abierta ? " activa" : ""}${x.cuenta ? " con-cuenta" : ""}`} onClick={() => onAbrir(x.clave)}>
            {x.cuenta ? <b>{x.cuenta}</b> : null}{x.titulo}
          </button>
        ))}
      </div>
      {activa && <div className="panel-lateral-fondo" onClick={() => onAbrir(activa.clave)} aria-hidden />}
      <aside ref={panel} className="panel-lateral" hidden={!activa} role="dialog" aria-modal="true" aria-label={activa?.titulo} tabIndex={-1}>
        <header className="panel-lateral-cabecera">
          <h2>{activa?.titulo}</h2>
          <button type="button" className="btn-chico" onClick={() => activa && onAbrir(activa.clave)} aria-label="Cerrar el panel">Cerrar ✕</button>
        </header>
        <div className="panel-lateral-cuerpo">
          {pestanas
            .filter((x) => x.siempre || x.clave === abierta || vistas.includes(x.clave))
            .map((x) => (
              <div key={x.clave} id={`panel-${x.clave}`} role="region" aria-label={x.titulo} hidden={x.clave !== abierta}>
                {x.contenido}
              </div>
            ))}
        </div>
      </aside>
    </div>
  );
}

function MasDelEvento({ id, borrador }: { id: string; borrador: boolean }) {
  const ligas: { a: string; t: string; icono: (p: { size?: number }) => JSX.Element }[] = [
    ...(borrador ? [{ a: `/rfx/new/${id}`, t: "Editar el borrador", icono: I.Lapiz }] : []),
    { a: `/rfx/${id}/review`, t: "Revisión de contactos", icono: I.Lista },
    { a: `/rfx/${id}/message`, t: "Mensaje a carriers", icono: I.Sobre },
    { a: `/rfx/${id}/delivery`, t: "Cola de envío", icono: I.Bandeja },
    { a: `/rfx/${id}/chat`, t: "Chat con carriers", icono: I.Sobre }
  ];
  return (
    <nav className="mas-del-evento" aria-label="Más del evento">
      <span className="tenue">Más del evento</span>
      {ligas.map(({ a, t, icono: Ic }) => (
        <Liga key={a} a={a} className="chip-liga">
          <Ic size={14} /> {t}
        </Liga>
      ))}
    </nav>
  );
}

const ESTADO: Record<Detalle["evento"]["estado"], string> = {
  borrador: "Borrador",
  abierto: "Abierto a ofertas",
  cerrado: "Cerrado a ofertas",
  adjudicado: "Entregado",
  archivado: "Archivado"
};

type Props = {
  d: Detalle;
  ctx: Contexto;
  accion: <T>(f: () => Promise<T>, ok?: string | ((r: T) => string)) => Promise<void>;
  entrega: EntregaLocal;
  setEntrega: (e: EntregaLocal) => void;
  recibo: Recibo | null;
  setRecibo: (r: Recibo | null) => void;
};

// Cuando todos los candados están en orden basta una línea; se listan los que
// fallan o faltan por confirmar, y el resto se abre a pedido.
function Candados({ lista, titulo = "Candados" }: { lista: Candado[]; titulo?: string }) {
  const [ver, setVer] = useState(false);
  const pendientes = lista.filter((c) => !c.ok);
  const enOrden = lista.length - pendientes.length;
  const visibles = ver ? lista : pendientes;
  return (
    <div className="candados">
      {visibles.length > 0 && <h3>{titulo}</h3>}
      {visibles.length > 0 && (
        <ul>
          {visibles.map((c, i) => (
            <li key={i} className={c.ok ? "ok" : c.confirmable ? "confirmable" : "no"}>
              <span aria-hidden>{c.ok ? "✓" : c.confirmable ? "!" : "✕"}</span> {c.texto}
            </li>
          ))}
        </ul>
      )}
      {enOrden > 0 && (
        <p className="candados-ok">
          {!ver && <>✓ {pendientes.length ? `Los otros ${enOrden} candados` : `${enOrden} candados`} en orden </>}
          <button className="btn-texto" onClick={() => setVer(!ver)}>{ver ? "Ocultar los que están en orden" : "Ver"}</button>
        </p>
      )}
    </div>
  );
}

const ADVERTENCIA_REAL = (s: ReturnType<typeof useSesion>, d: Detalle) =>
  s.modo === "simulado"
    ? "Rateware simulado: nada sale de este navegador."
    : `Esto escribe en rateware-prod.${d.evento.prueba ? " Evento simulado: requiere la aprobación del propietario para esta acción." : ""}`;

// Solo en modo simulado: abrir la liga de cada carrier para probar el recorrido.
function LigasSimuladas({ d, ruta }: { d: Detalle; ruta?: Ruta }) {
  const s = useSesion();
  if (!s.sim || d.evento.estado !== "abierto") return null;
  return (
    <div className="nota">
      Ligas de carrier (simulado):{" "}
      {(ruta ? [ruta] : d.rutas).flatMap((r) => r.participaciones).map((p) => (
        // Misma pestaña: el Rateware simulado vive en la memoria de esta página.
        <Liga key={p.id} a={`/bid/${s.sim!.tokenDe(p.id)}`} className="liga-sim">
          {p.carrier}
        </Liga>
      ))}
    </div>
  );
}

function PanelEvento({ d, ctx, accion }: Props) {
  const editable = ctx.rol !== "viewer" && ["borrador", "abierto"].includes(d.evento.estado);
  // Una fila por ruta; las condiciones se abren debajo de su fila.
  const [abierta, setAbierta] = useState<string | null>(null);
  const [editando, setEditando] = useState<Ruta | null>(null);
  return (
    <div className="tarjeta">
      <h2>Rutas del evento</h2>
      {d.paqueteMaestro != null && <Bw><Preseleccion eventId={d.evento.id} master={d.paqueteMaestro} /></Bw>}
      <ModelosDelEvento d={d} ctx={ctx} accion={accion} />
      {editando?.cruda && <EditorRuta key={editando.id} eventoId={d.evento.id} ruta={editando} accion={accion} onCerrar={() => setEditando(null)} />}
      {d.evento.cierre && <p className="tenue">Cerrado a ofertas el {fecha(d.evento.cierre.el)} (plazo original {fecha(d.evento.cierre.plazoOriginal)}).</p>}
      <div className="tabla-envoltura">
        <table className="tabla tabla-rutas">
          <thead>
            <tr><th>Ruta</th><th>Equipo</th><th>Frecuencia</th><th>Objetivo</th><th>Condiciones</th></tr>
          </thead>
          <tbody>
            {d.rutas.map((r) => {
              const ver = abierta === r.id;
              return (
                <Fragment key={r.id}>
                  <tr className={ver ? "abierta" : undefined}>
                    <td><b>{r.origen} → {r.destino}</b></td>
                    <td>{r.equipo}</td>
                    <td>{r.volumenSemanal ?? "—"}/sem</td>
                    <td className="cifra">{dinero(r.objetivo, r.moneda)}</td>
                    <td>
                      {/* Un botón por fila (4-dic): las condiciones y «Corregir ruta» se abren debajo. */}
                      {editable || r.condiciones.length > 0 ? (
                        <button className="btn-texto fila-icono" onClick={() => setAbierta(ver ? null : r.id)} aria-expanded={ver}>
                          {r.condiciones.length ? <span className="pill info">{plural(r.condiciones.length, "condición", "condiciones")}</span> : <span className="tenue">sin condiciones</span>}
                          {editable && r.cruda && <span className="pill alerta">por corregir</span>}
                          <I.Chevron size={14} className={ver ? "girado" : undefined} />
                        </button>
                      ) : <span className="tenue">sin condiciones</span>}
                    </td>
                  </tr>
                  {ver && (
                    <tr className="fila-detalle">
                      <td colSpan={5}>
                        {editable && r.cruda && <p><button className="btn-chico" onClick={() => setEditando(r)}>Corregir ruta</button></p>}
                        <ListaCondiciones condiciones={r.condiciones} />
                        {editable && <EditorCondiciones d={d} ruta={r} accion={accion} inicialAbierto={!r.condiciones.length} />}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Qué modelos comerciales acepta el evento de sus carriers (decisión 4 del
// recorrido, 23-nov): el carrier solo ve esos en su Bid Room y elegir es
// opcional. Con uno solo, toda oferta sin modelo cuenta con ese; con varios,
// queda «sin elegir» y el equipo lo define antes de adjudicar.
function ModelosDelEvento({ d, ctx, accion }: { d: Detalle; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const actuales: readonly ModeloComercial[] = d.modelosAceptados ?? MODELOS;
  const adjudicado = d.rutas.some((r) => r.participaciones.some((p) => p.rol));
  const editable = ctx.rol !== "viewer" && !d.modelosBloqueados && !adjudicado && ["borrador", "abierto", "cerrado"].includes(d.evento.estado);
  const [abierto, setAbierto] = useState(false);
  const [sel, setSel] = useState<ModeloComercial[]>([...actuales]);
  const elegidos = MODELOS.filter((m) => sel.includes(m));
  const sinCambios = elegidos.length === actuales.length && elegidos.every((m) => actuales.includes(m));
  // Ofertas que ya tienen un modelo propio y quedarían fuera de la lista nueva.
  const fuera = d.rutas.flatMap((r) => conOferta(r)).filter((p) => {
    const v = versionVigente(p)!;
    return Boolean(v.modeloComercial) && !v.modeloDelEvento && !elegidos.includes(v.modeloComercial as ModeloComercial);
  }).length;
  return (
    <div className="modelos-evento">
      <p className="fila-icono">
        <span>Modelos comerciales que acepta: <b>{d.modelosAceptados?.length === 1 ? `solo ${nombreModelo(actuales[0])}` : textoModelosAceptados(d.modelosAceptados)}</b></span>
        {editable && !abierto && <button className="btn-chico" onClick={() => { setSel([...actuales]); setAbierto(true); }}>Cambiar</button>}
      </p>
      {(abierto || d.modelosBloqueados || adjudicado) && <p className="tenue ayuda">
        {d.modelosBloqueados
          ? "Fijo: este evento opera únicamente en compra-venta."
          : actuales.length === 1
            ? "El carrier no elige: toda oferta cuenta con este modelo."
            : "El carrier solo ve estos modelos y puede no elegir; en ese caso el equipo define el modelo antes de adjudicar."}
        {!d.modelosBloqueados && adjudicado && " Ya hay adjudicaciones: la lista ya no cambia."}
      </p>}
      {abierto && (
        <div className="aviso-caja" role="group" aria-label="Modelos comerciales que acepta el evento">
          <div className="fila-botones">
            {MODELOS.map((m) => (
              <label key={m} className="check">
                <input type="checkbox" checked={sel.includes(m)} onChange={(e) => setSel((x) => (e.target.checked ? [...x, m] : x.filter((y) => y !== m)))} />
                {nombreModelo(m)}
              </label>
            ))}
          </div>
          {!elegidos.length && <p className="error">Elige al menos un modelo.</p>}
          <div className="fila-botones">
            <Confirmar
              etiqueta={sinCambios ? "Sin cambios" : "Guardar modelos"}
              deshabilitado={sinCambios || !elegidos.length}
              advertencia={<>
                El evento aceptará {elegidos.length === MODELOS.length ? "todos los modelos" : elegidos.length === 1 ? `solo ${nombreModelo(elegidos[0])}` : textoModelosAceptados(elegidos)}.
                {elegidos.length === 1 ? " Las ofertas sin modelo contarán con ese." : " Una oferta sin modelo queda «sin elegir» hasta que el equipo lo defina."}
                {fuera > 0 && ` ${plural(fuera, "oferta ya recibida tiene", "ofertas ya recibidas tienen")} un modelo que queda fuera: se conserva y se avisa en Ofertas.`}
                {" "}{ADVERTENCIA_REAL(s, d)}
              </>}
              onConfirmar={async () => {
                await accion(() => s.api.fijarModelosAceptados(d.evento.id, elegidos.length === MODELOS.length ? null : elegidos), "Modelos comerciales del evento guardados.");
                setAbierto(false);
              }}
            />
            <button className="btn-texto" onClick={() => setAbierto(false)}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}

const CAMPOS_EDITABLES_RUTA: { clave: string; texto: string; numerico?: boolean; ancho?: boolean }[] = [
  { clave: "origin", texto: "Origen" },
  { clave: "origin_city", texto: "Ciudad de origen" },
  { clave: "origin_state", texto: "Estado de origen" },
  { clave: "origin_country", texto: "País de origen" },
  { clave: "destination", texto: "Destino" },
  { clave: "destination_city", texto: "Ciudad de destino" },
  { clave: "destination_state", texto: "Estado de destino" },
  { clave: "destination_country", texto: "País de destino" },
  { clave: "operation", texto: "Operación" },
  { clave: "service", texto: "Servicio" },
  { clave: "equipment", texto: "Equipo" },
  { clave: "trailer", texto: "Caja" },
  { clave: "weekly_volume", texto: "Cruces por semana", numerico: true },
  { clave: "annual_volume", texto: "Volumen anual", numerico: true },
  { clave: "target_rate", texto: "Objetivo de compra", numerico: true },
  { clave: "currency", texto: "Moneda" },
  { clave: "carrier_requirements", texto: "Requisitos del carrier", ancho: true },
  { clave: "notes", texto: "Notas", ancho: true }
];

// Corregir una ruta: solo viajan los campos que cambiaron.
function EditorRuta({ eventoId, ruta, accion, onCerrar }: { eventoId: string; ruta: Ruta; accion: Props["accion"]; onCerrar: () => void }) {
  const s = useSesion();
  const cruda = ruta.cruda ?? {};
  const inicial = useMemo(() => Object.fromEntries(CAMPOS_EDITABLES_RUTA.map((c) => [c.clave, cruda[c.clave] == null ? "" : String(cruda[c.clave])])), [ruta]);
  const [valores, setValores] = useState<Record<string, string>>(inicial);
  const cambiados = CAMPOS_EDITABLES_RUTA.filter((c) => valores[c.clave].trim() !== inicial[c.clave].trim());
  const numeroMalo = cambiados.find((c) => {
    const v = valores[c.clave].trim();
    return c.numerico && v !== "" && !(Number.isFinite((leerNumero(v) ?? NaN)) && (leerNumero(v) ?? NaN) >= 0);
  });
  // «17500 MXN» en una ruta en dólares no se guarda como 17 500 USD (séptima ronda de Codex).
  const monedaMala = valores.target_rate.trim() ? monedaDistinta(valores.target_rate, valores.currency.trim() || ruta.moneda || "") : null;
  const puede = cambiados.length > 0 && valores.origin.trim() !== "" && valores.destination.trim() !== "" && !numeroMalo && !monedaMala;
  const guardar = () => {
    const patch: Record<string, unknown> = {};
    for (const c of cambiados) {
      const v = valores[c.clave].trim();
      patch[c.clave] = c.numerico ? (v ? (leerNumero(v) ?? NaN) : null) : v || null;
    }
    onCerrar();
    return accion(() => s.api.corregirRuta(eventoId, ruta.id, patch), "Ruta corregida.");
  };
  return (
    <div className="tarjeta" role="group" aria-label="Corregir ruta">
      <h3>Corregir ruta {ruta.numero}</h3>
      <div className="rejilla-campos">
        {CAMPOS_EDITABLES_RUTA.map((c) => (
          <label key={c.clave} className="campo" style={c.ancho ? { gridColumn: "1 / -1" } : undefined}>
            <span>{c.texto}</span>
            {c.ancho ? (
              <textarea rows={2} value={valores[c.clave]} onChange={(e) => setValores((v) => ({ ...v, [c.clave]: e.target.value }))} />
            ) : (
              <input value={valores[c.clave]} inputMode={c.numerico ? "decimal" : undefined} onChange={(e) => setValores((v) => ({ ...v, [c.clave]: e.target.value }))} />
            )}
          </label>
        ))}
      </div>
      {numeroMalo && <p className="error">«{numeroMalo.texto}» debe ser un número, cero o mayor.</p>}
      {monedaMala && <p className="error" role="alert">Objetivo de compra: {monedaMala}</p>}
      <div className="fila-icono">
        <button className="btn-chico" onClick={onCerrar}>Cancelar</button>
        <button className="btn-primario" disabled={!puede} onClick={guardar}>{cambiados.length ? `Guardar ${plural(cambiados.length, "cambio", "cambios")}` : "Sin cambios"}</button>
      </div>
    </div>
  );
}

const ESTADO_INVITACION: Record<string, string> = {
  borrador: "borrador",
  en_cola: "en cola (sin enviar)",
  aceptado: "aceptada por el proveedor",
  rebotado: "rebotada",
  fallido: "falló",
  incierto: "incierta"
};

const ESTADO_ENVIADAS: Record<string, string> = {
  aceptado: "aceptadas por el proveedor",
  rebotado: "rebotadas",
  incierto: "inciertas"
};

function PanelInvitacion({ d, ctx, accion }: Props) {
  const s = useSesion();
  const [avance, setAvance] = useState<AvanceEnvio | null>(null);
  // Los intentos de seguimiento se aprueban en «Seguimiento».
  const invitaciones = d.avisos.filter((a) => a.tipo === "invitacion" && !a.intento);
  const todas = d.rutas.flatMap((r) => r.participaciones);
  const carrierDe = (a: Aviso) => todas.find((x) => x.id === a.participacionId);
  // Solo salen invitaciones de carriers con «Revisado» vigente (el servidor lo
  // vuelve a comprobar); las demás se quedan y se dice por qué.
  const revisada = (a: Aviso) => {
    const p = carrierDe(a);
    return Boolean(p && estadoRevision(d, p.carrierId) === "revisado");
  };
  const enviables = invitaciones.filter(avisoEnviable);
  const porEnviar = enviables.filter(revisada);
  const detenidas = enviables.filter((a) => !revisada(a));
  const audiencia = audienciaInvitacion(d);
  const sinBorrador = audiencia.aptas.filter((p) => !invitaciones.some((a) => a.participaciones.includes(p.id)));
  const tandas = planearTandas(porEnviar).length;
  const [verEnviadas, setVerEnviadas] = useState(false);
  const [verTextos, setVerTextos] = useState(false);
  const [otroCanal, setOtroCanal] = useState(false);
  // Lo ya enviado se resume en una línea; el texto completo solo importa en lo
  // que falta aprobar (un texto de muestra y los demás a pedido).
  const enviadas = invitaciones.filter((a) => !enviables.includes(a));
  const entregadas = enviadas.filter((a) => a.estado === "aceptado" && a.entregaConfirmada).length;
  const aceptadas = enviadas.filter((a) => a.estado === "aceptado" && !a.entregaConfirmada).length;
  const otros = [...new Set(enviadas.filter((a) => a.estado !== "aceptado").map((a) => a.estado))]
    .map((e) => `${enviadas.filter((a) => a.estado === e).length} ${ESTADO_ENVIADAS[e] ?? e}`);
  const porEstado = [entregadas ? `${entregadas} entregadas` : "", aceptadas ? `${aceptadas} aceptadas por el proveedor` : "", ...otros].filter(Boolean).join(", ");
  // La lista completa solo se despliega a pedido; sale sola cuando alguna
  // invitación ya no es un simple borrador (en cola, fallida) o hay textos abiertos.
  const [verLista, setVerLista] = useState(false);
  const listaSola = enviables.some((a) => a.estado !== "borrador");
  const mostrarLista = verLista || verTextos || listaSola;
  const omitidas = [...new Map(audiencia.omitidas.map((o) => [o.p.carrierId, o])).values()];
  // Un solo botón: si el evento sigue en borrador, primero lo publica y luego envía.
  const publicarPrimero = d.evento.estado === "borrador";
  // Sin plazo o con el plazo vencido no se publica: primero «Cambiar plazo» (A1 y C1).
  const motivoPublicar = publicarPrimero ? bloqueoPublicar(d, ctx.hoy) : null;
  const abrirPlazo = useContext(AbrirPlazo);
  // Cerrado a ofertas (también el abierto con plazo vencido) ya no invita (A2).
  const recibeOfertas = d.evento.estado === "abierto" || (publicarPrimero && !motivoPublicar);
  const yaNoInvita = d.evento.estado !== "abierto" && d.evento.estado !== "borrador";
  const ENVIAR = (
    <>
      {porEnviar.length > 0 && ctx.rol === "admin" && recibeOfertas && (
        <Confirmar
          etiqueta={publicarPrimero ? `Publicar e invitar a ${plural(porEnviar.length, "carrier")}` : `Enviar ${plural(porEnviar.length, "invitación", "invitaciones")}`}
          icono={publicarPrimero ? <I.Megafono size={15} /> : <I.Enviar size={15} />}
          advertencia={
            <>
              {publicarPrimero ? `Primero abre el evento a ofertas hasta el ${fecha(d.evento.plazo)}; luego se envían` : "Se envían"} {plural(porEnviar.length, "invitación", "invitaciones")} por {nombreProveedorCorreoRfx} desde sales@heymarksman.com, exactamente con el texto de «Ver textos»
              {tandas > 1 ? `, en ${tandas} tandas de hasta ${TAMANO_TANDA} con un minuto entre tandas` : ""}. Si {nombreProveedorCorreoRfx} llega a su límite de envío, el envío se detiene y lo pendiente queda en cola, sin reintentos automáticos. {ADVERTENCIA_REAL(s, d)}
            </>
          }
          onConfirmar={() =>
            accion(
              async () => {
                if (publicarPrimero) await s.api.publicar(d.evento.id);
                let r: AvanceEnvio;
                try {
                  r = await s.api.enviarPorTandas(d.evento.id, porEnviar, { alAvanzar: setAvance });
                } catch (e) {
                  throw new Error(`${publicarPrimero ? "Evento publicado, pero no se pudo enviar: " : ""}${e instanceof Error ? e.message : String(e)}`);
                }
                setAvance(r);
                if (r.detenido) throw new Error(`${publicarPrimero ? "Evento publicado. " : ""}${r.enviados} de ${porEnviar.length} aceptadas por ${nombreProveedorCorreoRfx}. ${r.detenido}`);
                return r;
              },
              (r) => `${publicarPrimero ? "Evento publicado y " : ""}${plural(r.enviados, "invitación aceptada", "invitaciones aceptadas")} por ${nombreProveedorCorreoRfx}.`
            )
          }
        />
      )}
    </>
  );
  const accionOmitida = (o: (typeof omitidas)[number]) => (
    <>
      {!o.p.correo && ctx.rol !== "viewer" && <ContactosSugeridos vendorId={o.p.carrierId} />}
      {ctx.rol === "admin" && !bloqueoRevision(d, o.p) && (
        <Confirmar
          etiqueta="Revisado"
          clase="btn-chico"
          icono={<I.Check size={14} />}
          advertencia={<>Confirmas que revisaste el contacto de {o.p.carrier} ({o.p.correo}) y que puede recibir la invitación. Queda registrado en Rateware, igual que en Revisión de contactos. No envía nada. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.marcarRevisado(d.evento.id, o.p), `${o.p.carrier} marcado «Revisado».`)}
        />
      )}
      {ctx.rol === "admin" && !bloqueoReRevision(d, o.p) && (
        <Confirmar
          etiqueta="Volver a dar «Revisado»"
          clase="btn-chico"
          icono={<I.Check size={14} />}
          advertencia={<>La revisión de {o.p.carrier} se había revocado. Confirmas que volviste a revisar el contacto ({o.p.correo}) y que puede recibir la invitación. Queda registrado en Rateware. No envía nada. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.marcarRevisado(d.evento.id, o.p), `${o.p.carrier} marcado «Revisado» otra vez.`)}
        />
      )}
    </>
  );
  const TABLA = mostrarLista && (enviables.length > 0 || omitidas.length > 0) && (
    <TablaInvitaciones d={d} avisos={enviables} carrierDe={carrierDe} textos={verTextos} revisada={revisada} omitidas={omitidas} accionOmitida={accionOmitida} />
  );
  return (
    <div className="tarjeta">
      <h2>Invitación</h2>
      {publicarPrimero && ctx.rol === "admin" && motivoPublicar && (
        <div className="linea-accion">
          <span className="linea-icono"><I.Reloj size={16} /></span>
          <p>{motivoPublicar}</p>
          <button className="btn-secundario" onClick={abrirPlazo}><I.Reloj size={15} />{d.evento.plazo ? "Cambiar plazo" : "Poner plazo"}</button>
        </div>
      )}
      {publicarPrimero && ctx.rol === "admin" && !motivoPublicar && porEnviar.length === 0 && (
        <div className="linea-accion">
          <span className="linea-icono"><I.Candado size={16} /></span>
          {/* Restaurado con invitaciones enviadas: se publica de nuevo, no se vuelve a invitar (D3). */}
          <p>{enviadas.length ? "Restaurado a borrador: los carriers ya invitados no pueden ofertar hasta publicarlo de nuevo." : "En borrador: los carriers no pueden ofertar hasta publicarlo."}</p>
          <Confirmar
            etiqueta={enviadas.length ? "Publicar de nuevo" : "Publicar"}
            clase="btn-secundario"
            icono={<I.Megafono size={15} />}
            advertencia={<>Abre el evento a ofertas hasta el {fecha(d.evento.plazo)}. No envía nada{enviadas.length ? ": los ya invitados vuelven a poder ofertar con su liga" : ""}. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => accion(() => s.api.publicar(d.evento.id), "Evento publicado.")}
          />
        </div>
      )}
      {yaNoInvita && (enviables.length > 0 || sinBorrador.length > 0) && (
        <p className="fila-icono aviso-linea"><I.Candado size={16} /><span>El evento ya no recibe ofertas: no se preparan ni envían invitaciones.</span></p>
      )}
      {!d.revisiones && (
        <p className="estado estado-error">No se pudo consultar qué carriers están revisados. No se prepara ni envía ninguna invitación hasta poder consultarlo.</p>
      )}
      {omitidas.length > 0 && d.revisiones && (
        <p className="fila-icono aviso-linea">
          <I.Alerta size={16} />
          <span>
            <b>{resumenOmisiones(audiencia)}</b>{" "}
            {!listaSola && !verTextos && <button className="btn-texto" onClick={() => setVerLista(!verLista)}>{verLista ? "Ocultar" : "Ver y marcar «Revisado»"}</button>}
            {s.modo === "rateware" && <> · <Liga a={`/rfx/${d.evento.id}/review`}>Revisar contactos</Liga></>}

          </span>
        </p>
      )}
      {!invitaciones.length && !audiencia.aptas.length && !audiencia.omitidas.length && <p className="tenue">Todavía no hay carriers para invitar: elígelos en «¿Faltan carriers?».</p>}
      {sinBorrador.length > 0 && ctx.rol !== "viewer" && !bloqueoBorradoresInvitacion(d) && (
        <Confirmar
          etiqueta={`Preparar invitación para ${plural(new Set(sinBorrador.map((x) => x.carrierId)).size, "carrier revisado", "carriers revisados")}`}
          clase="btn-secundario"
          advertencia={<>Crea los borradores en la Cola de Rateware con la plantilla «RFx carrier invitation - Spanish», solo para: {[...new Set(sinBorrador.map((x) => x.carrier))].join(", ")}. No envía nada: el envío se aprueba aquí abajo. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() =>
            accion(
              () => s.api.prepararInvitaciones(d.evento.id, [...new Set(sinBorrador.map((x) => x.carrierId))], d.evento.folio),
              (r: any) => {
                const n = Number(r?.generated ?? r?.rows?.length ?? 0);
                const omitidos = Number(r?.skipped ?? r?.skipped_rows?.length ?? 0);
                if (!n) return `No se preparó ningún borrador${omitidos ? `: Rateware omitió ${omitidos}` : ""}. Revisa la Cola de Rateware.`;
                return `${plural(n, "borrador preparado", "borradores preparados")}${omitidos ? `; ${plural(omitidos, "omitido", "omitidos")} por Rateware` : ""}.`;
              }
            )
          }
        />
      )}
      {enviadas.length > 0 && (
        <p>
          {plural(enviadas.length, "invitación enviada", "invitaciones enviadas")}: {porEstado}.{" "}
          <button className="btn-texto" onClick={() => setVerEnviadas(!verEnviadas)}>{verEnviadas ? "Ocultar" : "Ver a quién"}</button>
        </p>
      )}
      {verEnviadas && <TablaInvitaciones d={d} avisos={enviadas} carrierDe={carrierDe} />}
      {enviables.length > 0 && (
        <div className="bloque-envio">
          <div className="fila">
            <p className="fila-icono"><I.Sobre size={16} /><span><b>{plural(enviables.length, "invitación por enviar", "invitaciones por enviar")}</b> <span className="tenue">· {nombreProveedorCorreoRfx} desde sales@heymarksman.com</span></span></p>
            <span className="acciones-linea">
              {!listaSola && !verTextos && <button className="btn-texto con-icono" onClick={() => setVerLista(!verLista)}><I.Lista size={15} />{verLista ? "Ocultar lista" : `Ver ${enviables.length === 1 ? "la invitación" : `las ${enviables.length}`}`}</button>}
              <button className="btn-texto con-icono" onClick={() => setVerTextos(!verTextos)}><I.Ojo size={15} />{verTextos ? "Ocultar textos" : enviables.length > 1 ? "Ver textos" : "Ver texto"}</button>
            </span>
          </div>
          {ENVIAR}
          {TABLA}
        </div>
      )}
      {enviables.length === 0 && ENVIAR}
      {enviables.length === 0 && TABLA}
      {detenidas.length > 0 && (
        <p className="tenue">{plural(detenidas.length, "borrador", "borradores")} no se envían porque su carrier no tiene «Revisado» vigente.</p>
      )}
      {avance && (
        <p className={avance.detenido ? "estado estado-error" : "tenue"}>
          {pluralize(`Tanda ${avance.hechas} de ${avance.tandas}: ${avance.enviados} aceptada(s) por ${nombreProveedorCorreoRfx}${avance.enCola ? `, ${avance.enCola} en cola` : ""}${avance.inciertos ? `, ${avance.inciertos} incierta(s)` : ""}.`)} {avance.detenido ?? ""}
        </p>
      )}
      {audiencia.aptas.length > 0 && ctx.rol === "admin" && (
        !otroCanal ? (
          <p className="pie-panel"><button className="btn-texto con-icono" onClick={() => setOtroCanal(true)}><I.Chat size={15} />¿Ya los invitaste por otro canal?</button></p>
        ) : (
        <div className="aviso-caja">
          <p>Márcalos como invitados (correo propio, WhatsApp, llamada) para capturar sus ofertas. Solo carriers revisados.</p>
          <Confirmar
            etiqueta={`Marcar ${plural(new Set(audiencia.aptas.map((x) => x.carrierId)).size, "carrier", "carriers")} como invitados sin enviar`}
            clase="btn-secundario"
            advertencia={<>Solo cambia el estado en Rateware: {[...new Set(audiencia.aptas.map((x) => x.carrier))].join(", ")}. Fr8Bid no envía nada. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => accion(() => s.api.marcarInvitadas(d.evento.id, audiencia.aptas.map((x) => x.id)), "Marcados como invitados.")}
          />
        </div>
        )
      )}
    </div>
  );
}


// Invitaciones como tabla compacta con buscador: en O-I son 42 carriers, y una
// lista de viñetas no se puede recorrer. El texto exacto se abre por fila.
type Omitida = ReturnType<typeof audienciaInvitacion>["omitidas"][number];
function TablaInvitaciones({ d, avisos, carrierDe, textos = false, revisada, omitidas = [], accionOmitida }: { d: Detalle; avisos: Aviso[]; carrierDe: (a: Aviso) => Participacion | undefined; textos?: boolean; revisada?: (a: Aviso) => boolean; omitidas?: Omitida[]; accionOmitida?: (o: Omitida) => ReactNode }) {
  const [busca, setBusca] = useState("");
  const [abierto, setAbierto] = useState<string | null>(null);
  const q = busca.trim().toLowerCase();
  const filas = avisos
    .map((a) => ({ a, p: carrierDe(a) }))
    .filter(({ a, p }) => !q || [p?.carrier, a.destinatario].some((x) => (x || "").toLowerCase().includes(q)))
    .sort((x, y) => (x.p?.carrier || "").localeCompare(y.p?.carrier || ""));
  // Los carriers que no se invitan van en la misma lista, con su motivo y su acción.
  const filasOmitidas = omitidas.filter((o) => !q || [o.p.carrier, o.p.correo].some((x) => (x || "").toLowerCase().includes(q)));
  const tono = (e: string) => (e === "aceptado" ? "ok" : e === "rebotado" || e === "fallido" ? "err" : e === "en_cola" || e === "incierto" || e === "por_verificar" ? "warn" : "");
  const estadoDe = (a: Aviso) => a.estado === "aceptado" && a.entregaConfirmada ? "entregada" : (a.estado === "por_verificar" ? "aprobación no verificada" : ESTADO_INVITACION[a.estado] ?? a.estado);
  // La columna de rutas solo dice algo cuando no todos cubren todas las rutas.
  const verRutas = d.rutas.length > 1 && avisos.some((a) => a.participaciones.length !== d.rutas.length);
  const columnas = verRutas ? 5 : 4;
  return (
    <div className="tabla-invitaciones">
      {avisos.length + omitidas.length > 6 && (
        <label className="buscador compacto">
          <I.Lupa size={14} />
          <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar carrier o correo…" aria-label="Buscar invitaciones" />
        </label>
      )}
      {q && <p className="tenue">{plural(filas.length + filasOmitidas.length, "coincidencia")} de {avisos.length + omitidas.length}.</p>}
      <div className="tabla-envoltura">
        <table className="tabla tabla-compacta">
          <thead>
            <tr>
              <th>Carrier</th>
              <th>Correo</th>
              {verRutas && <th>Rutas</th>}
              <th>Estado</th>
              <th aria-label="Texto" />
            </tr>
          </thead>
          <tbody>
            {filasOmitidas.map((o) => (
              <tr key={`om-${o.p.carrierId}`} className="detenida">
                <td><b>{o.p.carrier}</b></td>
                <td className="tenue">{o.p.correo || "sin correo en Rateware"}</td>
                {verRutas && <td />}
                <td><span className="pill warn">{o.motivo}</span></td>
                <td className="celda-accion">{accionOmitida?.(o)}</td>
              </tr>
            ))}
            {filas.map(({ a, p }) => {
              const omision = p && revisada && !revisada(a) ? MOTIVO_OMISION[estadoRevision(d, p.carrierId) as keyof typeof MOTIVO_OMISION] : null;
              const verTexto = textos || abierto === a.id;
              return (
                <Fragment key={a.id}>
                  <tr className={omision ? "detenida" : ""}>
                    <td><b>{p?.carrier ?? "—"}</b></td>
                    <td className="tenue">{a.destinatario}</td>
                    {verRutas && <td className="tenue">{a.participaciones.length} de {d.rutas.length}</td>}
                    <td>
                      <span className={`pill ${tono(a.estado)}`}>{estadoDe(a)}</span>
                      {a.estado === "en_cola" && <span className="tenue"> {a.motivo && /dailyLimit|daily_cap|quota/i.test(a.motivo) ? "límite de envío del proveedor" : a.motivo || "todavía no sale"}</span>}
                      {omision && <span className="pill warn">{omision}</span>}
                    </td>
                    <td className="celda-accion">
                      {!textos && <button className="btn-icono" aria-expanded={verTexto} aria-label={verTexto ? "Ocultar texto" : "Ver texto"} title={verTexto ? "Ocultar texto" : "Ver texto"} onClick={() => setAbierto(verTexto ? null : a.id)}><I.Ojo size={16} /></button>}
                    </td>
                  </tr>
                  {verTexto && (
                    <tr className="fila-texto">
                      <td colSpan={columnas}>
                        <p><b>{a.asunto}</b></p>
                        <p className="texto-aviso">{a.cuerpo}</p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// «Carrier fit» de Rateware: solo lectura. Se consulta a pedido porque
// Rateware tarda unos segundos en juntar la evidencia.
// Suma un carrier sugerido a todas las rutas del evento (preseleccionado). No
// invita ni envía: después se marca «Revisado» y se prepara su invitación.
function SumarAlEvento({ d, ctx, accion, vendorId, nombre }: { d: Detalle; ctx: Contexto; accion: Props["accion"]; vendorId: string; nombre: string }) {
  const s = useSesion();
  if (ctx.rol === "viewer" || !["borrador", "abierto"].includes(d.evento.estado)) return null;
  return (
    <Confirmar
      etiqueta="Sumar al evento"
      clase="btn-texto"
      advertencia={<>Agrega a {nombre} como preseleccionado en {plural(d.rutas.length, "ruta")}. No lo invita ni le envía nada: después lo marcas «Revisado» y preparas su invitación. {ADVERTENCIA_REAL(s, d)}</>}
      onConfirmar={() => accion(() => s.api.sumarAlEvento(d, vendorId), `${nombre} sumado al evento. Márcalo «Revisado» en Invitación para invitarlo.`)}
    />
  );
}

// Carrier fit y Historial del segmento en una sola tarjeta: dos botones, y
// cada uno consulta a Rateware al abrirlo (un clic en vez de dos).
function MasCarriers(p: Props) {
  const s = useSesion();
  const [abierto, setAbierto] = useState<"fit" | "historial" | null>(null);
  // Sumar una lista completa vive en Carrier fit; se llega desde aquí, con el evento ya elegido.
  const desdeLista = s.modo === "rateware" && p.ctx.rol !== "viewer" && ["borrador", "abierto"].includes(p.d.evento.estado);
  return (
    <div className="tarjeta">
      <div className="fila">
        <h2 className="fila-icono"><I.Usuarios size={17} />¿Faltan carriers?</h2>
        <div className="fila-botones sin-margen">
          <button className={`btn-chico ${abierto === "fit" ? "activo" : ""}`} aria-pressed={abierto === "fit"} onClick={() => setAbierto(abierto === "fit" ? null : "fit")}><I.Mira size={15} />Carrier fit</button>
          <button className={`btn-chico ${abierto === "historial" ? "activo" : ""}`} aria-pressed={abierto === "historial"} onClick={() => setAbierto(abierto === "historial" ? null : "historial")}><I.Grafica size={15} />Historial del segmento</button>
          {desdeLista && <Liga a={`/carrier-fit?event=${p.d.evento.id}`} className="btn-chico"><I.Lista size={15} />Desde una lista</Liga>}
        </div>
      </div>
      {!abierto && <p className="tenue ayuda">Sugeridos por cotizaciones y ofertas anteriores, o por tarifas aprobadas del mismo segmento.{desdeLista ? " También puedes sumar una lista de carriers completa." : ""}</p>}
      {abierto === "fit" && <PanelCarrierFit {...p} incrustado />}
      {abierto === "historial" && <PanelHistorialSegmento {...p} incrustado />}
    </div>
  );
}

function PanelCarrierFit({ d, ctx, accion, incrustado }: Props & { incrustado?: boolean }) {
  const s = useSesion();
  type Estado = { tipo: "cargando" } | { tipo: "ok"; datos: CarrierFit } | { tipo: "error"; mensaje: string };
  const [fit, setFit] = useState<Estado | null>(null);
  const consultar = () => {
    setFit({ tipo: "cargando" });
    s.api.carrierFit(d).then(
      (datos) => setFit({ tipo: "ok", datos }),
      (e) => setFit({ tipo: "error", mensaje: e instanceof Error ? e.message : "Error desconocido" })
    );
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (incrustado) consultar(); }, []);
  return (
    <div className={incrustado ? "incrustado" : "tarjeta"}>
      {!incrustado && <h2>Carriers sugeridos</h2>}
      <p className="tenue ayuda">
        Carriers con cotizaciones u ofertas anteriores en estas rutas («Carrier fit» de Rateware).
      </p>
      {!fit || fit.tipo === "error" ? (
        <>
          {fit?.tipo === "error" && <p className="error-texto">No se pudo consultar el Carrier fit: {fit.mensaje}</p>}
          <button className="btn-secundario" onClick={consultar}>
            {fit ? "Reintentar" : "Consultar Carrier fit"}
          </button>
        </>
      ) : fit.tipo === "cargando" ? (
        <p className="tenue">Consultando a Rateware…</p>
      ) : (
        <>
          {fit.datos.avisos.length > 0 && <p className="alerta">{fit.datos.avisos.join(" ")}</p>}
          {!fit.datos.sugerencias.length ? (
            <p className="tenue">Rateware no tiene carriers con historial para estas rutas.</p>
          ) : (
            <div className="tabla-envoltura">
              <table className="tabla">
                <thead>
                  <tr><th>Carrier</th><th>Fit</th><th>Por qué</th><th>Le falta</th><th>En este evento</th></tr>
                </thead>
                <tbody>
                  {fit.datos.sugerencias.map((x) => (
                    <tr key={x.vendorId}>
                      <td>
                        <b>{x.nombre}</b>
                        {x.cotizaciones > 0 && <div className="tenue">{plural(x.cotizaciones, "cotización ligada", "cotizaciones ligadas")}</div>}
                      </td>
                      <td className="mono">{x.puntaje}</td>
                      <td>{x.porque || "—"}</td>
                      <td>{x.huecos.length ? x.huecos.join("; ") : "—"}</td>
                      <td>
                        {x.yaEnEvento ? <span className="pill ok-pill">Ya invitado</span> : x.revisado ? <span className="pill">Revisado, sin invitar</span> : <span className="pill">No está</span>}
                        {!x.yaEnEvento && !enEvento(d, x.vendorId) && <SumarAlEvento d={d} ctx={ctx} accion={accion} vendorId={x.vendorId} nombre={x.nombre} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button className="btn-texto" onClick={consultar}>Volver a consultar</button>
        </>
      )}
    </div>
  );
}

// All contact recovery opens the same company queue in this Mesa.
function ContactosSugeridos({ vendorId }: { vendorId: string }) {
  const abrir = useContext(FocoContactos);
  return <button className="btn-texto" onClick={() => abrir(vendorId)}>Resolver contacto aquí</button>;
}

// Historial del segmento: evidencia de tarifa, sin reemplazar la revisión.
const enEvento = (d: Detalle, vendorId: string) => d.rutas.some((r) => r.participaciones.some((p) => p.carrierId === vendorId));

function PanelHistorialSegmento({ d, ctx, accion, incrustado }: Props & { incrustado?: boolean }) {
  const s = useSesion();
  type Estado = { tipo: "cargando" } | { tipo: "ok"; datos: HistorialSegmento[] } | { tipo: "error"; mensaje: string };
  const [h, setH] = useState<Estado | null>(null);
  const consultar = () => {
    setH({ tipo: "cargando" });
    s.api.historialSegmento(d).then(
      (datos) => setH({ tipo: "ok", datos }),
      (e) => setH({ tipo: "error", mensaje: e instanceof Error ? e.message : "Error desconocido" })
    );
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (incrustado) consultar(); }, []);
  return (
    <div className={incrustado ? "incrustado" : "tarjeta"}>
      {!incrustado && <h2>Historial del segmento</h2>}
      <p className="tenue ayuda">
        Carriers con tarifas aprobadas de la misma caja, puerta a puerta y con cruce. Es solo tarifa: confirma equipo y contacto antes de invitarlo.
      </p>
      {!h || h.tipo === "error" ? (
        <>
          {h?.tipo === "error" && <p className="error-texto">No se pudo consultar el historial: {h.mensaje}</p>}
          <button className="btn-secundario" onClick={consultar}>
            {h ? "Reintentar" : "Consultar historial del segmento"}
          </button>
        </>
      ) : h.tipo === "cargando" ? (
        <p className="tenue">Consultando a Rateware…</p>
      ) : (
        <>
          {!h.datos.length && <p className="tenue">Ninguna ruta de este evento es D2D crossborder con una caja conocida.</p>}
          {h.datos.map((g) => (
            <div key={`${g.segmento.familia}|${g.segmento.operacion}`}>
              <h3>
                {NOMBRE_FAMILIA[g.segmento.familia]} · {g.segmento.operacion} · {g.rutas.length === 1 ? "ruta" : "rutas"} {g.rutas.join(", ")}
              </h3>
              {g.truncado && <p className="alerta">Se leyeron las primeras {g.filasLeidas} tarifas; puede haber más.</p>}
              {!g.sugerencias.length ? (
                <p className="tenue">Rateware no tiene tarifas de este segmento.</p>
              ) : (
                <div className="tabla-envoltura">
                  <table className="tabla">
                    <thead>
                      <tr><th>Carrier</th><th>Tarifas</th><th>Mismo origen / destino (estado)</th><th>Rutas</th><th>Última</th><th>En este evento</th></tr>
                    </thead>
                    <tbody>
                      {g.sugerencias.map((x) => (
                        <tr key={x.clave}>
                          <td>
                            <b>{x.nombre}</b>
                            {x.inactivo && <div className="tenue">Inactivo en Rateware</div>}
                            {!x.vendorId && <div className="tenue">Sin carrier ligado en Rateware</div>}
                            {x.nota && <div className="alerta">Jose: {x.nota.texto}</div>}
                          </td>
                          <td className="mono">{x.tarifas}</td>
                          <td className="mono">{x.mismoOrigen} / {x.mismoDestino}</td>
                          <td>{x.ejemplos.join("; ")}</td>
                          <td className="mono">{x.ultima || "—"}</td>
                          <td>
                            {x.yaEnEvento ? <span className="pill ok-pill">Ya invitado</span> : x.revisado ? <span className="pill">Revisado, sin invitar</span> : <span className="pill">No está</span>}
                            {!x.yaEnEvento && x.vendorId && !x.inactivo && !enEvento(d, x.vendorId) && <SumarAlEvento d={d} ctx={ctx} accion={accion} vendorId={x.vendorId} nombre={x.nombre} />}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {g.descartados.length > 0 && (
                <details>
                  <summary className="tenue">{plural(g.descartados.length, "carrier", "carriers")} con tarifas de este segmento que Jose descartó</summary>
                  <ul>
                    {g.descartados.map((x) => (
                      <li key={x.clave}>
                        <b>{x.nombre}</b> ({plural(x.tarifas, "tarifa")}): {x.nota?.texto}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
          <button className="btn-texto" onClick={consultar}>Volver a consultar</button>
        </>
      )}
    </div>
  );
}

// Seguimiento por carrier y recordatorio. El recordatorio se abre como
// borrador en Gmail: Fr8Bid no lo envía, lo envía el Administrador.
const MAX_SEGUIMIENTO_ABIERTO = 12;

function PanelSeguimiento({ d, ctx, accion }: { d: Detalle; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const [abierto, setAbierto] = useState<string | null>(null);
  const [revisados, setRevisados] = useState<Map<string, Telefono>>(new Map());
  const [revision, setRevision] = useState<{ tipo: "cargando" } | { tipo: "hecho"; texto: string } | { tipo: "error"; texto: string } | null>(null);
  const [verTabla, setVerTabla] = useState(false);
  const filas = seguimiento(d, ctx.hoy);
  if (!filas.length) return null;
  // Si nadie está pendiente, la tabla por carrier no pide nada: se abre a pedido.
  const hayPendientes = filas.some((x) => esperaRespuesta(x.estado) || x.estado === "rebote");
  // Con muchos invitados, la tabla por carrier se abre a pedido: los conteos bastan.
  const muchos = filas.length > MAX_SEGUIMIENTO_ABIERTO;
  const tablaAbierta = verTabla || (hayPendientes && !muchos);
  const candidatos = new Set(candidatosRecordatorio(d, ctx.hoy).map((x) => x.carrierId));
  const conteo = (e: EstadoSeguimiento) => filas.filter((x) => x.estado === e).length;
  const orden: EstadoSeguimiento[] = ["sin_abrir", "abrio_correo", "abrio", "rebote", "respondio", "declino", "oferto"];
  const sinAbrirMedidos = filas.filter((x) => x.estado === "sin_abrir" && x.correoMedido).length;
  const ordenadas = [...filas].sort((a, b) => orden.indexOf(a.estado) - orden.indexOf(b.estado) || (b.diasSinRespuesta ?? 0) - (a.diasSinRespuesta ?? 0));
  const ahora = new Date();
  const flacas = rutasSinProfundidad(d);
  const siguiente = new Map(filas.map((x) => [x.carrierId, siguienteIntento(d, x, ahora)]));
  // La columna solo aparece si algún carrier tiene un intento por delante.
  const conSiguiente = [...siguiente.values()].some(Boolean);
  const tocan = [...siguiente.values()].filter((x) => x?.vencido);
  const porPreparar = intentosPorPreparar(d, ahora, ctx.hoy);
  const muestra = porPreparar[0];
  const whatsapp = intentosWhatsapp(d, ahora, ctx.hoy, revisados);
  const whatsappDe = new Map(whatsapp.map((w) => [w.s.carrierId, w]));
  const sinNumero = whatsapp.filter((w) => !w.liga);
  const dudosos = whatsapp.filter((w) => w.telefono.certeza === "dudoso" && w.s.whatsapp && !w.s.whatsappNoContactar);
  const revisarDudosos = () => {
    setRevision({ tipo: "cargando" });
    s.api.revisarTelefonos(dudosos.map((w) => ({ id: w.s.carrierId, valor: String(w.s.whatsapp), carrier: w.s.carrier, dominio: null }))).then(
      (r) => {
        setRevisados(new Map([...revisados, ...r.telefonos]));
        const siguen = [...r.telefonos.values()].filter((t) => t.certeza === "dudoso").length;
        const texto =
          r.ia === "no_configurada"
            ? "La IA todavía no está configurada (falta ANTHROPIC_API_KEY en Vercel): estos números siguen por confirmar."
            : r.ia === "fallo"
              ? "La IA no respondió: estos números siguen por confirmar."
              : `La IA revisó ${plural(r.revisadosPorIa, "número")}${siguen ? `; ${siguen} ${siguen === 1 ? "sigue" : "siguen"} por confirmar` : ""}.`;
        setRevision({ tipo: "hecho", texto });
      },
      (e) => setRevision({ tipo: "error", texto: e instanceof Error ? e.message : "Error desconocido" })
    );
  };
  return (
    <div className="tarjeta">
      <div className="fila">
        <h2 className="fila-icono"><I.Usuarios size={17} />Seguimiento <span className="tenue">· {plural(filas.length, "invitado")}{eventoSinAvisos(d.evento) ? " · sin recordatorios (PRIMA)" : ""}</span></h2>
        {(!hayPendientes || muchos) && (
          <button className="btn-texto con-icono" onClick={() => setVerTabla(!verTabla)}><I.Lista size={15} />{verTabla ? "Ocultar detalle" : muchos ? `Ver los ${filas.length}` : "Ver por carrier"}</button>
        )}
      </div>
      <ul className="conteos">
        {conteo("oferto") > 0 && <li className="ok"><I.Check size={14} />{conteo("oferto")} ofertaron</li>}
        {conteo("abrio") > 0 && <li className="warn"><I.Ojo size={14} />{conteo("abrio")} abrieron sin ofertar</li>}
        {conteo("abrio_correo") > 0 && <li className="warn"><I.Sobre size={14} />{conteo("abrio_correo")} abrieron el correo, no la liga</li>}
        {sinAbrirMedidos > 0 && <li className="warn"><I.Reloj size={14} />{sinAbrirMedidos} no abrieron el correo</li>}
        {conteo("sin_abrir") - sinAbrirMedidos > 0 && <li className="warn"><I.Reloj size={14} />{conteo("sin_abrir") - sinAbrirMedidos} sin abrir la liga</li>}
        {conteo("respondio") > 0 && <li><I.Chat size={14} />{conteo("respondio")} respondieron sin tarifa</li>}
        {conteo("declino") > 0 && <li><I.Salir size={14} />{conteo("declino")} declinaron</li>}
        {conteo("rebote") > 0 && <li className="err"><I.Alerta size={14} />{conteo("rebote")} rebotaron</li>}
      </ul>
      {d.respuestas === null && d.leyendoGmail && (
        <p className="tenue fila-icono" role="status"><I.Reloj size={14} />Revisando en Gmail quién ya contestó; estos números pueden cambiar en un momento.</p>
      )}
      {d.respuestas === null && !d.leyendoGmail && (
        <p className="aviso-caja">
          {d.gmailOcupado
            ? "Gmail pidió una pausa por tantas consultas seguidas: las respuestas de los carriers no se cuentan arriba y Fr8Bid no prepara intentos. Recarga en un minuto."
            : "No se pudo revisar quién ya contestó por correo o en el chat del Bid Room. Mientras no se pueda, Fr8Bid no prepara intentos ni recordatorios."}
        </p>
      )}
      {flacas.length > 0 && (
        <div className="aviso-caja">
          <p>
            <b>Falta profundidad:</b> {flacas.map((x) => `ruta ${x.ruta.numero} con ${plural(x.ofertas, "oferta")}`).join(", ")} de {PROFUNDIDAD_MINIMA} mínimas.
            Cadencia: 2º intento a las 8 h del envío, 3º 12 h después del 2º y luego WhatsApp. Quien respondió sin tarifa recibe un recordatorio 48 h y 24 h antes del cierre.
          </p>
          {tocan.length > 0 && (
            <p>
              <span className="pill alerta">Ya toca</span> {[...new Set(tocan.map((x) => (x!.antesDelCierre ? `recordatorio ${x!.antesDelCierre} h antes del cierre` : `${x!.intento}º intento por ${x!.canal === "whatsapp" ? "WhatsApp" : "correo"}`)))].join(", ")} a {plural(tocan.length, "carrier")}.
              {tocan.some((x) => x!.canal === "correo") ? "Fr8Bid no envía solo: el correo se prepara y se aprueba aquí abajo." : "Fr8Bid no envía solo."}
            </p>
          )}
          {whatsapp.length > 0 && ctx.rol !== "viewer" && (
            <>
              <p>
                <b>WhatsApp:</b> {whatsapp.length - sinNumero.length} con número
                {sinNumero.length > 0 && <>; sin liga: {sinNumero.map((w) => `${w.s.carrier} (${w.motivo})`).join(", ")}</>}.
                Usa «WhatsApp» en cada renglón: abre el chat con este texto y lo envías tú desde tu teléfono. Si contesta, márcalo con «Ya respondió».
              </p>
              {dudosos.length > 0 && (
                <p>
                  <span className="pill alerta">Por confirmar</span> {plural(dudosos.length, "número", "números")} con lada que existe en México y en EE. UU. o con formato raro:{" "}
                  {dudosos.map((w) => `${w.s.carrier} (${w.telefono.motivo})`).join(", ")}.{" "}
                  {revision?.tipo === "cargando" ? (
                    <span className="tenue">Revisando con IA…</span>
                  ) : (
                    <button className="btn-texto" onClick={revisarDudosos}>Revisar con IA</button>
                  )}
                </p>
              )}
              {revision && revision.tipo !== "cargando" && <p className={revision.tipo === "error" ? "error-texto" : "tenue"}>{revision.texto}</p>}
              <p className="texto-aviso">{whatsapp[0].texto}</p>
            </>
          )}
          {muestra && ctx.rol !== "viewer" && (
            <>
              <p className="tenue ayuda">
                Texto del {muestra.paso.antesDelCierre ? `recordatorio ${muestra.paso.antesDelCierre} h antes del cierre` : `${muestra.paso.intento}º intento`}, del bid completo. Rateware lo pone dentro de su plantilla con todas las rutas y el botón a la liga privada. Va en el hilo solo si el carrier ya
                escribió; si no, sale como correo nuevo con asunto «Seguimiento {d.evento.folio} · {d.evento.nombre} · {d.rutas.length} rutas»:
              </p>
              <p className="texto-aviso">{textoIntento(d, muestra.paso)}</p>
              <Confirmar
                etiqueta={`Preparar ${plural(porPreparar.length, "intento", "intentos")}`}
                clase="btn-secundario"
                advertencia={`Rateware deja ${plural(porPreparar.length, "borrador", "borradores")} en la Cola, uno por carrier sin oferta. No se envía nada: el envío lo apruebas aquí mismo.`}
                onConfirmar={() =>
                  accion(async () => {
                    let listos = 0;
                    for (const x of porPreparar) {
                      await s.api.prepararIntento(d.evento.id, x.participacion.id, textoIntento(d, x.paso), claveIntento(d.evento.id, x.participacion.id, x.paso.intento, x.paso.antesDelCierre));
                      listos++;
                    }
                    return listos;
                  }, (n) => `${plural(n, "intento listo", "intentos listos")}. Revísalos y apruébalos abajo.`)
                }
              />
            </>
          )}
        </div>
      )}
      <IntentosPorEnviar d={d} ctx={ctx} accion={accion} />
      {tablaAbierta && (
      <div className="tabla-envoltura">
      <table className="tabla tabla-tarjetas">
        <thead>
          <tr><th>Carrier</th><th>Estado</th><th>Rutas</th><th>Actividad</th>{conSiguiente && <th>Siguiente intento</th>}<th></th></tr>
        </thead>
        <tbody>
          {ordenadas.map((x) => {
            const r = candidatos.has(x.carrierId) ? recordatorio(d, x) : null;
            return (
              <Fragment key={x.carrierId}>
                <tr>
                  <td><b>{x.carrier}</b></td>
                  <td data-etiqueta="Estado">
                    <span className={`pill ${TONO_SEGUIMIENTO[x.estado]}`}>
                      {etiquetaSeguimiento(x)}
                    </span>
                    {x.diasSinRespuesta ? <span className="tenue"> {plural(x.diasSinRespuesta, "día")}</span> : null}
                  </td>
                  <td data-etiqueta="Rutas">{x.estado === "oferto" && x.ofertadas < x.rutas ? `${x.ofertadas} de ${x.rutas}` : x.rutas}</td>
                  <td data-etiqueta="Actividad" className="tenue sin-salto">
                    <span title="Invitado"><I.Enviar size={13} /> {dia(x.invitadaEn)}</span>
                    {x.correoAbiertoEn && <span title="Abrió el correo (Gmail)"> · <I.Sobre size={13} /> {dia(x.correoAbiertoEn)}</span>}
                    {x.vistaEn && <span title="Abrió la liga"> · <I.Ojo size={13} /> {dia(x.vistaEn)}</span>}
                  </td>
                  {conSiguiente && <td data-etiqueta="Siguiente intento">
                    {(() => {
                      const sig = siguiente.get(x.carrierId);
                      if (!sig) return "—";
                      return <>{sig.antesDelCierre ? `recordatorio ${sig.antesDelCierre} h antes del cierre` : `${sig.intento}º por ${sig.canal === "whatsapp" ? "WhatsApp" : "correo"}`} · {sig.enCola ? "borrador por aprobar" : sig.vencido ? <span className="pill alerta">ya toca</span> : fecha(sig.tocaEn)}</>;
                    })()}
                  </td>}
                  <td className="acciones-chicas">
                    {whatsappDe.get(x.carrierId)?.liga && ctx.rol !== "viewer" && (
                      <a className="btn-chico" href={whatsappDe.get(x.carrierId)!.liga!} target="_blank" rel="noreferrer" title={`+${whatsappDe.get(x.carrierId)!.numero} · ${whatsappDe.get(x.carrierId)!.telefono.motivo}`}>
                        <I.Chat size={14} />WhatsApp{whatsappDe.get(x.carrierId)!.telefono.certeza === "dudoso" ? " (por confirmar)" : ""}
                      </a>
                    )}
                    {(x.estado === "rebote" || (whatsappDe.has(x.carrierId) && !whatsappDe.get(x.carrierId)!.liga)) && ctx.rol !== "viewer" && (
                      <button className="btn-chico" onClick={() => setAbierto(abierto === `c:${x.carrierId}` ? null : `c:${x.carrierId}`)}>
                        <I.Usuarios size={14} />{abierto === `c:${x.carrierId}` ? "Ocultar" : "Otros contactos"}
                      </button>
                    )}
                    {r && ctx.rol !== "viewer" && (
                      <button className="btn-chico" onClick={() => setAbierto(abierto === x.carrierId ? null : x.carrierId)}>
                        <I.Sobre size={14} />{abierto === x.carrierId ? "Ocultar" : "Recordatorio"}
                      </button>
                    )}
                    {!bloqueoRespondio(d, x) && ctx.rol !== "viewer" && (
                      <button className="btn-chico" onClick={() => setAbierto(abierto === `r:${x.carrierId}` ? null : `r:${x.carrierId}`)}>
                        <I.Check size={14} />{abierto === `r:${x.carrierId}` ? "Ocultar" : "Ya respondió"}
                      </button>
                    )}
                  </td>
                </tr>
                {abierto === `c:${x.carrierId}` && (
                  <tr>
                    <td colSpan={conSiguiente ? 6 : 5}>
                      <ContactosSugeridos vendorId={x.carrierId} />
                    </td>
                  </tr>
                )}
                {abierto === `r:${x.carrierId}` && (
                  <tr>
                    <td colSpan={conSiguiente ? 6 : 5}>
                      <YaRespondio d={d} s={x} accion={accion} />
                    </td>
                  </tr>
                )}
                {r && abierto === x.carrierId && (
                  <tr>
                    <td colSpan={conSiguiente ? 6 : 5}>
                      <div className="aviso-caja">
                        <p className="tenue">Para: {r.para} · Gmail</p>
                        <p><b>{r.asunto}</b></p>
                        <p className="texto-aviso">{r.cuerpo}</p>
                        <p className="tenue ayuda">Fr8Bid no envía este recordatorio. «Abrir en Gmail» crea el borrador en tu cuenta; revísalo y envíalo tú si estás de acuerdo.</p>
                        <a className="btn-secundario" href={r.gmail} target="_blank" rel="noreferrer">Abrir en Gmail</a>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      </div>
      )}
    </div>
  );
}

// Intentos preparados (borradores de Rateware) que se aprueban aquí con su
// versión exacta, en tandas: sin pasar por la Cola ni por sus window.confirm.
// Solo a carriers con «Revisado» vigente (el servidor lo vuelve a comprobar).
function IntentosPorEnviar({ d, ctx, accion }: { d: Detalle; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const [avance, setAvance] = useState<AvanceEnvio | null>(null);
  const [verTextos, setVerTextos] = useState(false);
  const todas = d.rutas.flatMap((r) => r.participaciones);
  const carrierDe = (a: Aviso) => todas.find((x) => x.id === a.participacionId);
  const intentos = d.avisos.filter((a) => a.intento && avisoEnviable(a));
  if (!intentos.length && !avance) return null;
  const revisado = (a: Aviso) => {
    const p = carrierDe(a);
    return Boolean(p && estadoRevision(d, p.carrierId) === "revisado");
  };
  // Si el carrier ya ofertó o declinó, el borrador ya no se manda. Quien respondió
  // sin tarifa solo dentro de la ventana de su recordatorio antes del cierre.
  const ahora = new Date();
  // Mientras no se sepa quién ya respondió (Gmail aún leyendo o falló) no se envía nada:
  // un carrier que ya contestó aparecería como pendiente.
  const sinRespuestas = d.respuestas === null;
  const vigentes = carriersPorEscribir(d, ctx.hoy, ahora);
  const sigue = (a: Aviso) => vigentes.has(carrierDe(a)?.carrierId ?? "");
  const porEnviar = intentos.filter((a) => revisado(a) && sigue(a));
  const detenidos = intentos.filter((a) => !porEnviar.includes(a));
  const tandas = planearTandas(porEnviar).length;
  return (
    <div className="aviso-caja">
      <p>
        <b>{plural(intentos.length, "intento preparado", "intentos preparados")}</b> sin enviar
        {sinRespuestas ? <> · {d.leyendoGmail ? "Revisando en Gmail quién ya respondió; se podrán enviar en un momento" : "No se pudo saber quién ya respondió; no se envían por ahora"}</> : detenidos.length > 0 && <> · {detenidos.length} no se envían (el carrier ya ofertó, declinó, respondió sin tarifa fuera de la ventana antes del cierre o no tiene «Revisado» vigente)</>}.
      </p>
      <button className="btn-texto" onClick={() => setVerTextos(!verTextos)}>{verTextos ? "Ocultar textos" : "Ver los textos exactos"}</button>
      {verTextos &&
        intentos.map((a) => (
          <div key={a.id} className="aviso-caja">
            <div className="fila">
              <b>{carrierDe(a)?.carrier ?? a.destinatario}</b>
              <span className="pill">{a.enHilo ? "en el hilo del carrier" : "correo nuevo"}</span>
              {!porEnviar.includes(a) && <span className="pill">no se envía</span>}
            </div>
            <p className="tenue">Para: {a.destinatario} · {nombreProveedorCorreoRfx} · versión {fecha(a.version)}</p>
            <p><b>{a.asunto}</b></p>
            <p className="texto-aviso">{a.cuerpo}</p>
          </div>
        ))}
      {avance && (
        <p className={avance.detenido ? "estado estado-error" : "tenue"}>
          {pluralize(`Tanda ${avance.hechas} de ${avance.tandas}: ${avance.enviados} aceptado(s) por ${nombreProveedorCorreoRfx}${avance.enCola ? `, ${avance.enCola} en cola` : ""}${avance.inciertos ? `, ${avance.inciertos} incierto(s)` : ""}.`)} {avance.detenido ?? ""}
        </p>
      )}
      {porEnviar.length > 0 && ctx.rol === "admin" && (
        <Confirmar
          etiqueta={`Aprobar y enviar ${plural(porEnviar.length, "intento", "intentos")}`}
          advertencia={
            <>
              Se envían por {nombreProveedorCorreoRfx} desde sales@heymarksman.com, exactamente la versión que Rateware tiene ahora (ábrelos con «Ver los textos exactos»)
              {tandas > 1 ? `, en ${tandas} tandas de hasta ${TAMANO_TANDA} con un minuto entre tandas` : ""}. Si alguien edita uno en la Cola antes, Rateware lo rechaza. Si {nombreProveedorCorreoRfx}
              llega a su límite de envío, se detiene y lo pendiente queda en cola, sin reintentos automáticos. {ADVERTENCIA_REAL(s, d)}
            </>
          }
          onConfirmar={() =>
            accion(
              async () => {
                const r = await s.api.enviarPorTandas(d.evento.id, porEnviar, { alAvanzar: setAvance });
                setAvance(r);
                if (r.detenido) throw new Error(`${r.enviados} de ${porEnviar.length} aceptados por ${nombreProveedorCorreoRfx}. ${r.detenido}`);
                return r;
              },
              (r) => `${plural(r.enviados, "intento aceptado", "intentos aceptados")} por ${nombreProveedorCorreoRfx}.`
            )
          }
        />
      )}
    </div>
  );
}

// El carrier contestó por correo o WhatsApp sin ofertar en la liga (preguntó o
// rechazó): se marca en Rateware y sale de los intentos. Si mandó tarifa, va por
// «Capturar oferta recibida por otro canal».
function YaRespondio({ d, s: x, accion }: { d: Detalle; s: ReturnType<typeof seguimiento>[number]; accion: Props["accion"] }) {
  const s = useSesion();
  const [canal, setCanal] = useState<"email" | "whatsapp" | "phone">("email");
  const [rechazo, setRechazo] = useState(false);
  const [nota, setNota] = useState("");
  // Solo rutas por marcar según lo guardado (invitada o vista, sin oferta); un correo detectado no las excluye.
  const ids = marcablesRespondio(x.pendientes).map((f) => f.participacion.id);
  return (
    <div className="aviso-caja">
      <div className="rejilla">
        <label className="campo"><span>Canal</span>
          <select value={canal} onChange={(e) => setCanal(e.target.value as typeof canal)}>
            <option value="email">Correo</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="phone">Teléfono</option>
          </select>
        </label>
        <label className="campo"><span>Qué dijo</span>
          <input value={nota} maxLength={300} placeholder="p. ej. sin unidades directas a OK" onChange={(e) => setNota(e.target.value)} />
        </label>
        <label className="campo"><span><input type="checkbox" checked={rechazo} onChange={(e) => setRechazo(e.target.checked)} /> Rechazó</span></label>
      </div>
      <Confirmar
        etiqueta={rechazo ? "Marcar que rechazó" : "Marcar que respondió"}
        clase="btn-secundario"
        advertencia={`${x.carrier} queda como ${rechazo ? "«declinó»" : "«respondió»"} en Rateware en ${plural(ids.length, "ruta")} y ya no recibe intentos. No se envía nada.`}
        deshabilitado={!ids.length}
        onConfirmar={() =>
          accion(async () => {
            for (const id of ids) await s.api.marcarRespondio({ eventId: d.evento.id, participacionId: id, rechazo, canal, nota });
            return ids.length;
          }, () => `${x.carrier} ya no recibe intentos.`)
        }
      />
    </div>
  );
}

// Captura del equipo: la oferta llegó por otro canal. Cada captura es una
// versión nueva; las anteriores no se tocan.
// El porcentaje de un modelo, como lo llama cada uno.
const ETIQUETA_PCT = (modelo: string) => (modelo === "sell_share" ? "Share del carrier (%)" : modelo === "brokerage" ? "Markup (%)" : "Margen Marksman (%)");

// Porcentaje escrito a mano: vacío = sin indicar (null); fuera de 0–100 = "mal".
function leerPct(texto: string): number | null | "mal" {
  const t = texto.trim().replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : "mal";
}

function CapturaEquipo({ d, ruta, accion }: { d: Detalle; ruta: Ruta; accion: Props["accion"] }) {
  const s = useSesion();
  const candidatas = candidatasCaptura(d, ruta);
  const vacio = { id: "", tarifa: "", moneda: "", vigencia: "", capacidad: "", transito: "", canal: "email" as const, notas: "", modelo: "" as const, pct: "" };
  const [f, setF] = useState<{ id: string; tarifa: string; moneda: string; vigencia: string; capacidad: string; transito: string; canal: "email" | "phone" | "whatsapp" | "other"; notas: string; modelo: ModeloComercial | ""; pct: string }>(vacio);
  // Solo los modelos que acepta el evento; con uno solo no hay nada que elegir.
  const modelos: readonly ModeloComercial[] = d.modelosAceptados ?? MODELOS;
  const modelo: ModeloComercial | "" = modelos.length === 1 ? modelos[0] : f.modelo;
  const pct = leerPct(f.pct);
  const [abierto, setAbierto] = useState(false);
  if (s.rol === "viewer" || !candidatas.length) return null;
  if (!abierto) return <button className="btn-texto con-icono" onClick={() => setAbierto(true)}><I.Mas size={14} />Capturar oferta recibida por otro canal</button>;
  const tarifa = (leerMonto(f.tarifa) ?? NaN);
  const num = (x: string) => (x.trim() === "" ? null : Number(x));
  const otraMoneda = monedaDistinta(f.tarifa, f.moneda);
  const valido = f.id && f.moneda && tarifa > 0 && !otraMoneda && [f.capacidad, f.transito].every((x) => x.trim() === "" || Number.isFinite(Number(x))) && pct !== "mal";
  const elegida = candidatas.find((x) => x.id === f.id);
  // El modelo propio de la oferta que ese carrier ya tiene; el que solo viene del evento no cuenta.
  const vigente = elegida ? versionVigente(elegida) : null;
  const propio = vigente && !vigente.modeloDelEvento ? vigente.modeloComercial : null;
  // El modelo viaja solo si el equipo lo indicó (o escribió su porcentaje), o si el
  // evento acepta uno solo y la oferta tenía otro: se guarda el que aquí se muestra.
  const { modelo: conModelo, reemplaza } = modeloDeCaptura(d.modelosAceptados, f.modelo, pct !== null, propio);
  return (
    <div className="aviso-caja">
      <h3>Captura del equipo</h3>
      <div className="rejilla">
        <label className="campo"><span>Carrier</span>
          <select value={f.id} onChange={(e) => setF({ ...f, id: e.target.value, moneda: "" })}>
            <option value="">Elige…</option>
            {candidatas.map((x) => <option key={x.id} value={x.id}>{x.carrier}</option>)}
          </select>
        </label>
        <label className="campo"><span>Tarifa all-in</span><input inputMode="decimal" value={f.tarifa} onChange={(e) => setF({ ...f, tarifa: e.target.value })} /></label>
        <label className="campo"><span>Moneda</span><select value={f.moneda} onChange={(e) => setF({ ...f, moneda: e.target.value })}><option value="">Elige…</option><option>USD</option><option>MXN</option></select></label>
        {otraMoneda && <p className="error" role="alert">{otraMoneda}</p>}
        <label className="campo"><span>Vigente hasta</span><input type="date" value={f.vigencia} onChange={(e) => setF({ ...f, vigencia: e.target.value })} /></label>
        <label className="campo"><span>Capacidad semanal</span><input inputMode="numeric" value={f.capacidad} onChange={(e) => setF({ ...f, capacidad: e.target.value })} /></label>
        <label className="campo"><span>Tránsito (días)</span><input inputMode="numeric" value={f.transito} onChange={(e) => setF({ ...f, transito: e.target.value })} /></label>
        <label className="campo"><span>Llegó por</span>
          <select value={f.canal} onChange={(e) => setF({ ...f, canal: e.target.value as typeof f.canal })}>
            <option value="email">Correo</option><option value="phone">Teléfono</option><option value="whatsapp">WhatsApp</option><option value="other">Otro</option>
          </select>
        </label>
        <label className="campo"><span>Modelo comercial</span>
          <select value={modelo} disabled={modelos.length === 1} onChange={(e) => setF({ ...f, modelo: e.target.value as ModeloComercial | "", pct: "" })}>
            {modelos.length > 1 && <option value="">Sin indicar</option>}
            {modelos.map((m) => <option key={m} value={m}>{nombreModelo(m)}</option>)}
          </select>
        </label>
        {modelo && <label className="campo"><span>{ETIQUETA_PCT(modelo)}</span><input inputMode="decimal" placeholder="opcional" value={f.pct} onChange={(e) => setF({ ...f, pct: e.target.value })} /></label>}
      </div>
      {pct === "mal" && <p className="error">El porcentaje va de 0 a 100.</p>}
      {modelos.length > 1 && !modelo && <p className="tenue ayuda">Sin indicar: la oferta conserva su modelo o queda «sin elegir» hasta que el equipo lo defina.</p>}
      {reemplaza && <p className="tenue" role="note">La oferta de {elegida?.carrier} tenía «{nombreModelo(reemplaza)}», que el evento ya no acepta: esta versión queda con «{nombreModelo(conModelo)}».</p>}
      <label className="campo"><span>Nota</span><input value={f.notas} onChange={(e) => setF({ ...f, notas: e.target.value })} /></label>
      <div className="fila-botones">
        <Confirmar
          etiqueta="Guardar como nueva versión"
          deshabilitado={!valido}
          advertencia={<>{elegida?.carrier}: {dinero(tarifa, f.moneda)}{f.vigencia ? `, vigente hasta ${fecha(f.vigencia)}` : ", sin vigencia"}{conModelo ? `, ${nombreModelo(conModelo)}${typeof pct === "number" ? ` ${pct} %` : ""}` : ""}. Queda como una versión más; las anteriores no cambian. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={async () => {
            await accion(
              () =>
                s.api.capturarOferta({
                  eventId: d.evento.id,
                  participacionId: f.id,
                  tarifa,
                  moneda: f.moneda,
                  vigencia: f.vigencia || null,
                  capacidadSemanal: num(f.capacidad),
                  diasTransito: num(f.transito),
                  canal: f.canal,
                  notas: f.notas,
                  modelo: conModelo,
                  pct: typeof pct === "number" ? pct : null
                }),
              "Oferta capturada."
            );
            setF(vacio);
            setAbierto(false);
          }}
        />
        <button className="btn-texto" onClick={() => setAbierto(false)}>Cancelar</button>
      </div>
    </div>
  );
}

function PanelComparar({ d, ctx, accion }: Props) {
  // Borrador que se abrió desde la bandeja de Respuestas (?respuesta=…). Se quita de la dirección
  // una vez atendido para que recargar la página no lo vuelva a abrir.
  const s = useSesion();
  // Con una sola ruta cerrada y sin primario, la mejor oferta llega ya elegida:
  // el formulario de adjudicar aparece sin buscarlo (se puede elegir otra).
  const [elegido, setElegido] = useState<string | null>(() => {
    const r = d.rutas.length === 1 ? d.rutas[0] : null;
    if (!r || d.evento.estado !== "cerrado" || ctx.rol !== "admin" || primario(r)) return null;
    // Con ofertas en otra moneda no se preselecciona ninguna: no se comparan
    // importes de monedas distintas.
    const libres = conOferta(r).filter((x) => !x.rol);
    if (!r.moneda || libres.some((x) => versionVigente(x)!.moneda !== r.moneda)) return null;
    const mejor = [...libres].sort((a, b) => versionVigente(a)!.tarifaAllIn - versionVigente(b)!.tarifaAllIn)[0];
    return mejor?.id ?? null;
  });
  const [historial, setHistorial] = useState<string | null>(null);
  const [preguntaA, setPreguntaA] = useState<string | null>(null);
  const hayOfertas = d.rutas.some((r) => conOferta(r).length > 0);
  const abierto = d.evento.estado === "abierto";
  const pendientes = seguimiento(d, ctx.hoy).filter((x) => esperaRespuesta(x.estado)).length;
  const fuera = new Set(fueraDeAceptados(d).map((x) => x.p.id));
  // Varias rutas: una a la vez (rediseño 25-nov), empezando por la primera sin
  // decidir que tenga ofertas. «Ver todas» regresa a la lista completa.
  const varias = d.rutas.length > 1;
  // Cerrado con dos o más rutas que se pueden adjudicar de un jalón: abre en el
  // resumen, donde está el lote (menos clics). Si no, en la primera por decidir.
  const [vista, setVista] = useState<string>(() => vistaInicialOfertas(d, ctx));
  // Al cambiar el estado en esta misma página (cerrar a ofertas, reabrir) se vuelve
  // a elegir la vista: recién cerrado con lote abre el resumen. Lo elegido después se respeta.
  const estadoVisto = useRef(d.evento.estado);
  useEffect(() => {
    if (estadoVisto.current === d.evento.estado) return;
    estadoVisto.current = d.evento.estado;
    setVista(vistaInicialOfertas(d, ctx));
  }, [d.evento.estado]);
  const rutaVista = varias ? d.rutas.find((r) => r.id === vista) : undefined;
  const verRuta = (numero: number) => {
    const r = d.rutas.find((x) => x.numero === numero);
    if (!r) return;
    setVista(r.id);
    requestAnimationFrame(() => document.getElementById(`ruta-${numero}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };

  return (
    <>
      {abierto && ctx.rol === "admin" && hayOfertas && (
        <div className="tarjeta accion-principal linea-cierre">
          <p className="fila-icono">
            <I.Candado size={16} />
            {pendientes
              ? d.respuestas === null && d.leyendoGmail
                ? "Revisando en Gmail quién ya contestó antes de contar a los que faltan. Puedes esperar o cerrar ya para adjudicar."
                : `${plural(pendientes, "carrier")} sin ofertar todavía. Puedes esperar o cerrar ya para adjudicar.`
              : "Ya respondieron todos los invitados. Cierra a ofertas para adjudicar."}
          </p>
          <Confirmar
            etiqueta="Cerrar a ofertas"
            icono={<I.Candado size={15} />}
            clase={pendientes ? "btn-secundario" : "btn-primario"}
            advertencia={<>La liga de cada carrier dejará de aceptar ofertas en todas las rutas. Así el importe que adjudiques no cambia sin otra decisión. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => accion(() => s.api.cerrarAOfertas(d.evento.id), "Evento cerrado a ofertas.")}
          />
        </div>
      )}
      {/* La selección y el motivo del lote empiezan de cero cada vez que el evento cambia de estado (reabrir y volver a cerrar). */}
      {varias && <SelectorRutas d={d} vista={rutaVista?.id ?? null} onVista={(id) => setVista(id)} />}
      {/* Con varias rutas, el resumen (Excel, lote y avisos) es su propia pantalla; sigue montado para no perder el lote. */}
      <div hidden={!!rutaVista} className="resumen-evento">
        {hayOfertas && <ResumenOfertas key={`${d.evento.id}:${d.evento.estado}`} d={d} ctx={ctx} accion={accion} onVerRuta={verRuta} />}
        {d.evento.estado === "cerrado" && ctx.rol === "admin" && <CerrarSinAdjudicar d={d} accion={accion} />}
      </div>
      {/* Las demás rutas siguen montadas y solo se ocultan: lo que escribiste (motivo, pregunta) no se pierde al cambiar de ruta. */}
      {d.rutas.map((ruta) => {
        const filas = ofertasOrdenadas(ruta);
        const laMejor = masBajaComparable(ruta);
        // Una oferta rechazada deja de tener versión: ya no se puede elegir.
        const sel = activas(ruta).find((x) => x.id === elegido && x.versiones.length > 0) ?? null;
        const prim = primario(ruta);
        const respaldos = respaldosActivos(ruta);
        // Sin primario se elige primario; con primario y antes de entregar, respaldo.
        const puedeElegir = d.evento.estado === "cerrado" && ctx.rol === "admin" && !(prim && prim.entregadaEn);
        const totalRubros = new Set(ruta.participaciones.flatMap((x) => Object.keys(x.rubros))).size;
        // Columnas que ninguna oferta llenó (las capturadas por correo) no se muestran.
        const conCapacidad = filas.some((x) => versionVigente(x)!.capacidadSemanal !== null);
        const conTransito = filas.some((x) => versionVigente(x)!.transitoDias !== null);
        const declinaron = ruta.participaciones.filter((p) => p.estado === "declino").map((p) => p.carrier);
        const monedaUnica = monedaComun(filas.map((x) => versionVigente(x)!.moneda));
        const sinOfertasPorDecidir = d.evento.estado === "cerrado" && filas.length === 0 && !rutaDecidida(ruta);
        const tabla = (
          <div className="tarjeta ruta-vista" id={`ruta-${ruta.numero}`} hidden={varias && rutaVista?.id !== ruta.id}>
            <div className="fila">
              <div>
                {varias && <p className="ceja-ruta">Ruta {ruta.numero} de {d.rutas.length}</p>}
                <h2>{puedeElegir && !prim && filas.length > 0 ? `¿Quién se lleva ${ruta.origen} → ${ruta.destino}?` : varias ? `${ruta.origen} → ${ruta.destino}` : `Ruta ${ruta.numero}`}</h2>
              </div>
              <span className="tenue">Objetivo {dinero(ruta.objetivo, ruta.moneda)}</span>
            </div>
            {filas.length > 0 && (
              <div className="tabla-envoltura">
                <table className="tabla tabla-tarjetas">
                  <thead>
                    <tr>
                      {puedeElegir && <th aria-label="Elegir"></th>}
                      <th>Carrier</th>
                      {/* P5 (4-dic): si todas las ofertas vienen en la misma moneda, se dice una vez aquí. */}
                      <th>All-in{monedaUnica ? ` (${monedaUnica})` : ""}</th>
                      <th>Venta al shipper{monedaUnica ? ` (${monedaUnica})` : ""}</th>
                      {conCapacidad && <th>Cap./sem</th>}
                      {conTransito && <th>Tránsito</th>}
                      <th>Vigencia</th>
                      <th>{ruta.condiciones.length ? "Condiciones" : "Términos"}</th>
                      <th aria-label="Preguntar" />
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((p) => (
                      <FilaOferta
                        key={p.id}
                        p={p}
                        ruta={ruta}
                        mejor={p.id === laMejor?.id}
                        totalRubros={totalRubros}
                        conCapacidad={conCapacidad}
                        conTransito={conTransito}
                        elegido={elegido === p.id}
                        columnaElegir={puedeElegir}
                        elegible={puedeElegir && !p.rol}
                        onElegir={() => setElegido(p.id)}
                        onHistorial={() => setHistorial(historial === p.id ? null : p.id)}
                        onPreguntar={ctx.rol !== "viewer" && p.correo && d.evento.estado !== "adjudicado" ? () => setPreguntaA(preguntaA === p.id ? null : p.id) : undefined}
                        preguntando={preguntaA === p.id}
                        modeloFuera={fuera.has(p.id)}
                        monedaUnica={monedaUnica}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!filas.length && <p className="tenue">Aún no llegan ofertas en esta ruta.</p>}
            {!abierto && !prim && !sel && filas.length > 0 && (
              <p className={puedeElegir ? "tenue ayuda" : "tenue"}>{puedeElegir ? "Elige la oferta a adjudicar como primario: sus candados y el motivo aparecen abajo." : ctx.rol !== "admin" && d.rutas.length === 1 ? "Solo el Administrador adjudica." : ""}</p>
            )}
            {declinaron.length > 0 && <p className="tenue">Declinaron o se rechazó su oferta: {declinaron.join(", ")}.</p>}
            <MatrizCondiciones ruta={ruta} carriers={filas} />
            {historial && ruta.participaciones.some((x) => x.id === historial) && <Historial p={ruta.participaciones.find((x) => x.id === historial)!} d={d} ctx={ctx} accion={accion} />}
            {preguntaA && ruta.participaciones.some((x) => x.id === preguntaA) && (
              <PreguntaCarrier d={d} ruta={ruta} p={ruta.participaciones.find((x) => x.id === preguntaA)!} onCerrar={() => setPreguntaA(null)} />
            )}
            {/* Lo que se decide va al pie de la misma tarjeta, pegado a la tabla. */}
            {!abierto && (prim || sel) && (
              <div className="pie-adjudicar">
                {prim ? (
                  <>
                    <PrimarioActual d={d} ruta={ruta} p={prim} ctx={ctx} accion={accion} />
                    {respaldos.map((r) => (
                      <Respaldo key={r.id} d={d} ruta={ruta} p={r} ctx={ctx} accion={accion} />
                    ))}
                    {puedeElegir && [prim, ...respaldos].filter((p) => !p.entregadaEn).map((p) => (
                      <details key={`revalidar-${p.id}-${p.actualizadaEn}`}>
                        <summary>Revalidar la oferta de {p.carrier} como {p.rol}</summary>
                        <FormAdjudicar d={d} ruta={ruta} sel={p} rol={p.rol!} ctx={ctx} accion={accion} />
                      </details>
                    ))}
                    {sel && !sel.rol ? (
                      <FormAdjudicar key={sel.id} d={d} ruta={ruta} sel={sel} rol="respaldo" ctx={ctx} accion={accion} />
                    ) : (
                      puedeElegir && <p className="tenue ayuda">Opcional: elige otra oferta para adjudicarla como respaldo.</p>
                    )}
                  </>
                ) : (
                  sel && <FormAdjudicar key={sel.id} d={d} ruta={ruta} sel={sel} rol="primario" ctx={ctx} accion={accion} />
                )}
              </div>
            )}
            {/* Ruta cerrada sin ofertas: declararla desierta ES la decisión, no se pliega (4-dic). */}
            {sinOfertasPorDecidir && ctx.rol === "admin" && <RutaDesierta d={d} ruta={ruta} accion={accion} />}
            <details className="mas-ruta">
              <summary>Más opciones de esta ruta</summary>
              {ctx.rol === "admin" && d.evento.estado === "cerrado" && !sinOfertasPorDecidir && <RutaDesierta d={d} ruta={ruta} accion={accion} />}
              {!prim && <CapturaEquipo d={d} ruta={ruta} accion={accion} />}
              <LigasSimuladas d={d} ruta={ruta} />
            </details>
          </div>
        );
        return <Fragment key={ruta.id}>{tabla}</Fragment>;
      })}
      {rutaVista && <PasarDeRuta d={d} actual={rutaVista} onIr={(id) => { setVista(id); requestAnimationFrame(() => document.getElementById("selector-rutas")?.scrollIntoView({ block: "start", behavior: "smooth" })); }} />}
    </>
  );
}

// Chips de las rutas con su avance: ✓ decidida, sin ofertas en gris, la elegida en negro.
function SelectorRutas({ d, vista, onVista }: { d: Detalle; vista: string | null; onVista: (id: string) => void }) {
  const decidir = ["cerrado", "adjudicado"].includes(d.evento.estado);
  const hechas = d.rutas.filter((r) => (decidir ? rutaDecidida(r) : conOferta(r).length > 0)).length;
  const total = d.rutas.length;
  return (
    <nav className="tarjeta selector-rutas" id="selector-rutas" aria-label="Rutas del evento">
      <div className="fila">
        <b>{hechas} de {plural(total, "ruta")} {decidir ? (total === 1 ? "decidida" : "decididas") : "con ofertas"}</b>
        <span className="avance-rutas" aria-hidden><i style={{ width: `${Math.round((hechas / total) * 100)}%` }} /></span>
        <button type="button" className="btn-texto" onClick={() => onVista(vista ? "todas" : (d.rutas.find((r) => !rutaDecidida(r)) ?? d.rutas[0]).id)}>
          {vista ? "Resumen y Excel" : "Ir ruta por ruta"}
        </button>
      </div>
      {(
        <div className="chips-rutas">
          {d.rutas.map((r) => {
            const lista = rutaDecidida(r);
            const sinOfertas = conOferta(r).length === 0;
            const estado = lista ? "decidida" : sinOfertas ? "sin ofertas" : "pendiente";
            return (
              <button
                key={r.id}
                type="button"
                className={`chip-ruta ${lista ? "lista" : sinOfertas ? "vacia" : ""}`}
                aria-pressed={r.id === vista}
                aria-label={`Ruta ${r.numero}, ${r.origen} → ${r.destino}, ${estado}`}
                title={`${r.origen} → ${r.destino} · ${estado}`}
                onClick={() => onVista(r.id)}
              >
                {lista && <I.Check size={13} />}{r.numero}
              </button>
            );
          })}
        </div>
      )}
    </nav>
  );
}

// Al pie de la ruta: la anterior y la siguiente; con esta ya decidida, la siguiente pendiente va primero.
function PasarDeRuta({ d, actual, onIr }: { d: Detalle; actual: Ruta; onIr: (id: string) => void }) {
  const i = d.rutas.findIndex((r) => r.id === actual.id);
  const antes = d.rutas[i - 1];
  const despues = d.rutas[i + 1];
  const orden = [...d.rutas.slice(i + 1), ...d.rutas.slice(0, i)];
  const pendiente = ["cerrado", "adjudicado"].includes(d.evento.estado) && rutaDecidida(actual) ? orden.find((r) => !rutaDecidida(r)) : undefined;
  return (
    <div className="pasar-ruta">
      {antes ? (
        <button type="button" className="btn-secundario" onClick={() => onIr(antes.id)}>← Ruta {antes.numero}</button>
      ) : <span />}
      {pendiente ? (
        <button type="button" className="btn-primario" onClick={() => onIr(pendiente.id)}>Siguiente pendiente: ruta {pendiente.numero} →</button>
      ) : despues ? (
        <button type="button" className="btn-secundario" onClick={() => onIr(despues.id)}>Ruta {despues.numero} →</button>
      ) : <span />}
    </div>
  );
}

// «Carrier A (rutas 1–3), Carrier B (ruta 2)».
function porCarrier(ofertas: OfertaSinModelo[]): string {
  const rutas = new Map<string, { carrier: string; numeros: number[] }>();
  for (const { ruta, p } of ofertas) {
    const x = rutas.get(p.carrierId) ?? { carrier: p.carrier, numeros: [] };
    x.numeros.push(ruta.numero);
    rutas.set(p.carrierId, x);
  }
  return [...rutas.values()].map((x) => `${x.carrier} (${x.numeros.length === 1 ? "ruta" : "rutas"} ${rangoRutas(x.numeros)})`).join(", ");
}

// Arriba de las rutas: una fila por ruta (salta a su tarjeta), el Excel del
// evento completo y lo que hay que ver antes de adjudicar, una sola vez. Con el
// evento cerrado, la misma tabla propone la mejor oferta de cada ruta y se
// adjudica en lote con un solo motivo (recorrido 26-nov: antes eran dos tablas).
function ResumenOfertas({ d, ctx, accion, onVerRuta }: { d: Detalle; ctx: Contexto; accion: Props["accion"]; onVerRuta: (numero: number) => void }) {
  const s = useSesion();
  const adjudicacion = useAdjudicacion();
  const m = useMotivo();
  const [fueraDelLote, setFueraDelLote] = useState<Set<string>>(new Set());
  const filas = resumenPorRuta(d, ctx.hoy);
  const propuesta = d.evento.estado === "cerrado" && ctx.rol === "admin" ? propuestaPrimarios(d, ctx) : [];
  const enLote = propuesta.length >= 2 && propuesta.some((x) => x.p);
  const propuestaDe = new Map(propuesta.map((x) => [x.ruta.id, x]));
  const lote = enLote ? propuesta.filter((x) => x.p && !fueraDelLote.has(x.ruta.id)) : [];
  const faltaVersion = lote.some((x) => !x.p?.actualizadaEn);
  const alternar = (id: string) => setFueraDelLote((f) => {
    const n = new Set(f);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const mixtos = modelosMixtos(d);
  const sinElegir = sinModelo(d);
  const fuera = fueraDeAceptados(d);
  // Mismo criterio que el lote (propuestaPrimarios): con ofertas en otra
  // moneda la ruta va a mano por eso, no por la vigencia.
  const sinVigencia = filas.filter((x) => x.masBaja?.sinVigencia && !x.primario && !x.otraMoneda);
  const conOtraMoneda = filas.filter((x) => x.otraMoneda > 0 && !x.primario);
  const vencidas = filas.filter((x) => x.masBaja?.vencida && !x.primario);
  const porArriba = filas.filter((x) => x.porArriba);
  const varias = d.rutas.length > 1;
  // P5 (4-dic): una sola moneda en todas las rutas se dice una vez, en el encabezado.
  const monedaResumen = monedaComun(filas.filter((x) => x.masBaja).map((x) => x.masBaja!.moneda));
  return (
    <div className="tarjeta">
      <div className="fila">
        <h2>{varias ? `Ofertas por ruta · ${plural(filas.filter((x) => x.ofertas).length, "ruta")} con ofertas de ${d.rutas.length}` : "Ofertas"}</h2>
        <p className="descargas fila-botones sin-margen">
          <span className="tenue">Excel:</span>
          <button className="btn-chico" onClick={() => descargarComparativo(d, false)}><I.Carpeta size={14} />Interno</button>
          <button className="btn-chico" onClick={() => descargarComparativo(d, true)} title="Sin nombres de carrier, modelo comercial ni porcentajes"><I.Carpeta size={14} />Para el shipper (anónimo)</button>
        </p>
      </div>
      {varias && (
        <div className="tabla-envoltura">
          <table className="tabla tabla-tarjetas">
            <thead>
              <tr>{enLote && <th aria-label="Incluir"></th>}<th>Ruta</th><th>Ofertas</th><th>Más baja{monedaResumen ? ` (${monedaResumen})` : ""}</th><th>Contra objetivo</th><th>{enLote ? "Se adjudica a" : "Primario"}</th></tr>
            </thead>
            <tbody>
              {filas.map((x) => {
                const prop = propuestaDe.get(x.ruta.id);
                const enMoneda = (n: number, m: string | null | undefined) => sinMoneda(dineroOferta(n, m), monedaResumen);
                return (
                <tr key={x.ruta.id}>
                  {enLote && <td>{prop?.p && <input type="checkbox" aria-label={`Incluir la ruta ${x.ruta.numero}`} checked={!fueraDelLote.has(x.ruta.id)} onChange={() => alternar(x.ruta.id)} />}</td>}
                  <td data-etiqueta="Ruta"><a href={`#ruta-${x.ruta.numero}`} onClick={(e) => { e.preventDefault(); onVerRuta(x.ruta.numero); }}>{x.ruta.numero} · {x.ruta.origen} → {x.ruta.destino}</a></td>
                  <td data-etiqueta="Ofertas">{x.ofertas || <span className="tenue">0</span>}{x.otraMoneda > 0 && <span className="tenue" title="La moneda de la oferta es distinta a la de la ruta o falta declararla"> · {x.otraMoneda} sin comparar</span>}</td>
                  <td data-etiqueta={monedaResumen ? `Más baja (${monedaResumen})` : "Más baja"}>
                    {x.masBaja ? <><b>{x.masBaja.p.carrier}</b> · <span className="mono">{enMoneda(x.masBaja.allIn, x.masBaja.moneda)}</span>{monedaResumen && <span className="solo-lector"> {monedaResumen}</span>}{x.masBaja.sinVigencia && <span className="alerta"> · sin vigencia</span>}{x.masBaja.vencida && <span className="alerta"> · vencida</span>}</> : "—"}
                  </td>
                  <td data-etiqueta="Contra objetivo" className={x.porArriba ? "alerta" : ""}>
                    {x.contraObjetivo === null ? "—" : `${x.porArriba ? "+" : x.contraObjetivo < 0 ? "−" : "±"}${Math.abs(x.contraObjetivo)} %`}
                  </td>
                  <td data-etiqueta={enLote ? "Se adjudica a" : "Primario"}>
                    {x.primario
                      ? <>{x.primario} <span className="tenue">· ya adjudicada</span></>
                      : !enLote
                        ? <span className="tenue">—</span>
                        : prop?.p
                        ? (fueraDelLote.has(x.ruta.id) ? <span className="tenue">La decides en su ruta</span> : <><b>{prop.p.carrier}</b>{prop.p.id === x.masBaja?.p.id ? <span className="tenue"> · la más baja</span> : (() => { const v = versionVigente(prop.p); return v ? <> · <span className="mono">{dineroOferta(v.tarifaAllIn, v.moneda)}</span></> : null; })()}</>)
                        : prop
                          ? <span className="tenue">En su ruta: {prop.motivo}</span>
                          : <span className="tenue">—</span>}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(sinElegir.length > 0 || fuera.length > 0 || mixtos.length > 0 || sinVigencia.length > 0 || vencidas.length > 0 || conOtraMoneda.length > 0 || porArriba.length > 0) && (
        <div className="aviso-caja">
          {sinElegir.length > 0 && (
            <p>
              <b>{plural(sinElegir.length, "oferta")} sin modelo comercial</b>: {porCarrier(sinElegir)}. El carrier no eligió y el evento acepta {textoModelosAceptados(d.modelosAceptados)}. Define el modelo en el historial de cada oferta antes de adjudicar; mientras tanto no tiene tarifa de venta.
            </p>
          )}
          {fuera.length > 0 && (
            <p>
              {plural(fuera.length, "oferta tiene", "ofertas tienen")} un modelo que el evento ya no acepta: {porCarrier(fuera)}. Se conserva su modelo; cámbialo en su historial si corresponde.
            </p>
          )}
          {mixtos.map((m) => (
            <p key={m.carrier}>
              <b>{m.carrier}</b> cotizó con modelos distintos: {m.modelos.map((x) => `${x.modelo} en ${x.rutas.length === 1 ? "la ruta" : "las rutas"} ${rangoRutas(x.rutas)}`).join(" y ")}. El precio de venta al shipper cambia según la ruta; confirma el modelo antes de adjudicar.
            </p>
          ))}
          {sinVigencia.length > 0 && (
            <p>
              La más baja no trae vigencia en {sinVigencia.length === 1 ? "la ruta" : "las rutas"} {rangoRutas(sinVigencia.map((x) => x.ruta.numero))}: {sinVigencia.length === 1 ? "queda" : "quedan"} fuera de la adjudicación en lote y se adjudica{sinVigencia.length === 1 ? "" : "n"} a mano, confirmando la vigencia.
            </p>
          )}
          {vencidas.length > 0 && (
            <p>
              La más baja ya venció en {vencidas.length === 1 ? "la ruta" : "las rutas"} {rangoRutas(vencidas.map((x) => x.ruta.numero))}: no se puede adjudicar; pide al carrier que renueve la vigencia o elige otra oferta.
            </p>
          )}
          {conOtraMoneda.length > 0 && (
            <p>
              {conOtraMoneda.length === 1 ? "La ruta" : "Las rutas"} {rangoRutas(conOtraMoneda.map((x) => x.ruta.numero))} {conOtraMoneda.length === 1 ? "tiene" : "tienen"} importes con moneda distinta o sin declarar y se adjudica{conOtraMoneda.length === 1 ? "" : "n"} a mano.
            </p>
          )}
          {porArriba.length > 0 && (
            <p>
              {porArriba.length === filas.filter((x) => x.ofertas).length ? "Todas las rutas con ofertas están" : `${plural(porArriba.length, "ruta")} ${porArriba.length === 1 ? "está" : "están"}`} por arriba del objetivo.
            </p>
          )}
        </div>
      )}
      {enLote && (
        <div className="pie-adjudicar">
          <p className="tenue ayuda">Se propone la más barata de cada ruta que pasa todos sus candados. Desmarca las que quieras decidir en su ruta.</p>
          <Motivo opciones={MOTIVOS_LOTE} m={m} etiqueta="Motivo para todas" placeholder="Ej.: mejor all-in de cada ruta con candados en orden" />
          {faltaVersion && <p className="error">Falta la versión de una oferta seleccionada. Recarga el evento antes de confirmar.</p>}
          <Confirmar
            etiqueta={`Adjudicar ${plural(lote.length, "ruta")} como primario`}
            deshabilitado={!lote.length || !m.motivo || faltaVersion || adjudicacion.pendiente}
            porQueNo={!lote.length ? "Marca al menos una ruta." : !m.motivo ? "Elige un motivo (un clic basta) para continuar." : null}
            firma={JSON.stringify([m.motivo, lote.map((x) => [x.ruta.id, x.p!.id, versionVigente(x.p!)?.huella ?? null, x.p!.actualizadaEn])])}
            advertencia={<>Se adjudican {lote.map((x) => { const v = versionVigente(x.p!)!; return `ruta ${x.ruta.numero} a ${x.p!.carrier} por ${dineroOferta(v.tarifaAllIn, v.moneda)} (versión ${v.numero})`; }).join(", ")}. No se envía nada al carrier; el aviso se desbloquea con el recibo de Rateware. {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() =>
              accion(async () => {
                let hechas = 0;
                for (const x of lote) {
                  const v = versionVigente(x.p!)!;
                  try {
                    await adjudicacion.enviar({
                      eventId: d.evento.id,
                      participacionId: x.p!.id,
                      rol: "primario",
                      motivo: m.motivo,
                      operationId: operacionAdjudicacion(d.evento.id, x.p!.id, "primario", v.huella, x.p!.actualizadaEn!, m.motivo),
                      versionVista: x.p!.actualizadaEn!,
                      confirmaSinVigencia: false
                    });
                  } catch (e) {
                    throw new Error(`${hechas} de ${lote.length} rutas adjudicadas. Se detuvo en la ruta ${x.ruta.numero}: ${e instanceof Error ? e.message : String(e)}`);
                  }
                  hechas += 1;
                }
                return hechas;
              }, (n) => `${plural(n, "ruta adjudicada", "rutas adjudicadas")} como primario.`)
            }
          />
        </div>
      )}
      {varias && ctx.rol !== "admin" && d.evento.estado === "cerrado" && <p className="tenue">Solo el Administrador adjudica.</p>}
    </div>
  );
}

// «Cost plus · 3 %»; sin porcentaje del carrier no se dice «sin indicar» y el del evento se dice en palabras.
function modeloEnFila(v: OfertaVersion): string {
  const valor = porcentajeModelo(v).valor;
  return [nombreModelo(v.modeloComercial), valor !== null ? `${valor} %` : null, v.modeloDelEvento ? "el que pide el evento" : null].filter(Boolean).join(" · ");
}

function ResumenCondiciones({ ruta, p }: { ruta: Ruta; p: Participacion }) {
  const r = revisarCondiciones(ruta, p);
  if (r.bloquean.length) {
    // «No cumple» solo si el carrier dijo que no en la revisión vigente; sin respuesta o con una revisión anterior, falta confirmar.
    const rechaza = ruta.condiciones.filter((c) => c.obligatoria && p.condiciones[c.clave]?.estado === "no_puedo" && (p.condiciones[c.clave]?.revision ?? -1) >= c.revision).length;
    const faltan = r.bloquean.length - rechaza;
    return <span className="error-texto" title={r.bloquean.join(", ")}>{[rechaza ? `No cumple ${rechaza}` : null, faltan ? `Falta confirmar ${faltan}` : null].filter(Boolean).join(" · ")}</span>;
  }
  return <span title={r.marcadas.join(", ")}>Cumple {r.cumplidas} de {r.total}{r.marcadas.length ? ` · ${r.marcadas.length} con nota` : ""}</span>;
}

// Motivos de un clic: un chip basta; el detalle es opcional.
const MOTIVOS_PRIMARIO = ["Mejor all-in con candados en orden", "Mejor capacidad semanal", "Mejor tránsito", "Desempeño previo con Marksman"];
const MOTIVOS_RESPALDO = ["Siguiente mejor all-in, como respaldo", "Capacidad adicional para la ruta"];
const MOTIVOS_LOTE = ["Mejor all-in de cada ruta con candados en orden"];
// Un chip ya es el motivo; el texto libre se abre con «Agregar detalle» y se
// suma al chip (o vale solo, si no se eligió ninguno).
function useMotivo() {
  const [chip, setChip] = useState("");
  const [detalle, setDetalle] = useState("");
  const [conDetalle, setConDetalle] = useState(false);
  const motivo = [chip, detalle.trim()].filter(Boolean).join(" · ");
  return { chip, setChip, detalle, setDetalle, conDetalle, setConDetalle, motivo };
}

function Motivo({ opciones, m, etiqueta = "Motivo", placeholder }: { opciones: string[]; m: ReturnType<typeof useMotivo>; etiqueta?: string; placeholder?: string }) {
  return (
    <div className="campo">
      <span>{etiqueta}</span>
      <span className="fila-botones sin-margen motivos">
        {opciones.map((o) => (
          <button key={o} type="button" className={`btn-chico ${m.chip === o ? "activo" : ""}`} aria-pressed={m.chip === o} onClick={() => m.setChip(m.chip === o ? "" : o)}>
            {o}
          </button>
        ))}
        {!m.conDetalle && <button type="button" className="btn-texto" onClick={() => m.setConDetalle(true)}>Agregar detalle</button>}
      </span>
      {m.conDetalle && <textarea value={m.detalle} onChange={(e) => m.setDetalle(e.target.value)} rows={2} autoFocus placeholder={placeholder} aria-label="Detalle del motivo" />}
    </div>
  );
}

function FilaOferta({ p, ruta, mejor = false, totalRubros, conCapacidad = true, conTransito = true, elegido, columnaElegir, elegible, onElegir, onHistorial, onPreguntar, preguntando = false, modeloFuera = false, monedaUnica = null }: { p: Participacion; ruta: Ruta; mejor?: boolean; totalRubros: number; conCapacidad?: boolean; conTransito?: boolean; elegido: boolean; columnaElegir: boolean; elegible: boolean; onElegir: () => void; onHistorial: () => void; onPreguntar?: () => void; preguntando?: boolean; modeloFuera?: boolean; monedaUnica?: string | null }) {
  const v = versionVigente(p)!;
  const rubros = Object.values(p.rubros);
  const negativa = rubros.includes("no_puedo");
  const deAcuerdo = rubros.filter((x) => x === "de_acuerdo").length;
  const anterior = p.versiones.find((x) => x.numero === v.numero - 1);
  const venta = tarifaVenta(v);
  // Contra el objetivo de la ruta: lo que orienta de un vistazo.
  // Solo en la moneda de la ruta; el signo y el color salen del importe sin redondear.
  const contraObjetivo = ruta.objetivo && ruta.moneda && v.moneda === ruta.moneda ? Math.round(((v.tarifaAllIn - ruta.objetivo) / ruta.objetivo) * 100) : null;
  // «Mejor» en verde solo si está en el objetivo; por arriba es solo la más baja.
  const enObjetivo = dentroDeObjetivo(v.tarifaAllIn, ruta.objetivo, v.moneda, ruta.moneda);
  return (
    <tr className={`${elegido ? "elegida" : ""} ${mejor && enObjetivo ? "mejor" : ""}`} onClick={elegible ? onElegir : undefined} style={elegible ? { cursor: "pointer" } : undefined}>
      {columnaElegir && <td>{elegible && <input type="radio" name={`oferta-${ruta.id}`} aria-label={`Elegir ${p.carrier}`} checked={elegido} onChange={onElegir} />}</td>}
      <td>
        <b>{p.carrier}</b>
        {mejor && (enObjetivo
          ? <span className="pill ok-pill con-icono"><I.Check size={12} />mejor</span>
          : <span className="pill warn" title="Es la más baja, pero está por arriba del objetivo de la ruta">más baja</span>)}
        {p.rol && <span className="pill ok-pill">{p.rol}</span>}
        <div className="acciones-fila">
          <button className="btn-texto" onClick={(e) => { e.stopPropagation(); onHistorial(); }} title={`Versión ${v.numero} de la oferta`}>
            {anterior ? `Versión ${v.numero} · antes ${dineroOferta(anterior.tarifaAllIn, anterior.moneda)}` : `Versión ${v.numero} · historial`}
          </button>
        </div>
      </td>
      <td data-etiqueta={monedaUnica ? `All-in (${monedaUnica})` : "All-in"}>
        <span className="cifra">{sinMoneda(dineroOferta(v.tarifaAllIn, v.moneda), monedaUnica)}</span>{monedaUnica && <span className="solo-lector"> {monedaUnica}</span>}
        {contraObjetivo !== null && <span className={`delta ${enObjetivo ? "bajo" : "sobre"}`} title="Contra el objetivo de la ruta">{!enObjetivo ? "+" : contraObjetivo < 0 ? "−" : "±"}{Math.abs(contraObjetivo)} %</span>}
        {v.modeloComercial
          ? <div className="tenue" title={describirModelo(v)}>{modeloEnFila(v)}{modeloFuera && <span className="alerta" title="El evento ya no acepta este modelo comercial"> · el evento ya no lo acepta</span>}</div>
          : <div><button className="pill warn" title="El carrier no eligió modelo comercial: defínelo en el historial de la oferta" onClick={(e) => { e.stopPropagation(); onHistorial(); }}>Falta el modelo</button></div>}
      </td>
      <td data-etiqueta={monedaUnica ? `Venta (${monedaUnica})` : "Venta"}>
        {venta
          ? <><span className="cifra">{sinMoneda(dinero(venta.venta, v.moneda), monedaUnica)}</span>{monedaUnica && <span className="solo-lector"> {monedaUnica}</span>}{venta.porDefecto && <div className="tenue">{venta.pct} % estándar</div>}</>
          : <span className="tenue" title="Sin modelo comercial no hay tarifa de venta: defínelo antes de adjudicar">Por definir</span>}
      </td>
      {/* P4 (4-dic): en el teléfono, lo vacío no ocupa un renglón de la tarjeta. */}
      {conCapacidad && <td data-etiqueta="Cap./sem" className={v.capacidadSemanal === null ? "vacia" : undefined}>{v.capacidadSemanal ?? "—"}</td>}
      {conTransito && <td data-etiqueta="Tránsito" className={v.transitoDias === null ? "vacia" : undefined}>{v.transitoDias !== null ? `${v.transitoDias} d` : "—"}</td>}
      <td data-etiqueta="Vigencia">{v.vigenteHasta ? fecha(v.vigenteHasta) : <span className="alerta">Sin vigencia</span>}</td>
      <td data-etiqueta={ruta.condiciones.length ? "Condiciones" : "Términos"} className={!ruta.condiciones.length && !negativa && !totalRubros ? "vacia" : undefined}>{ruta.condiciones.length ? <ResumenCondiciones ruta={ruta} p={p} /> : negativa ? <span className="error-texto">Rechaza alguno</span> : totalRubros ? `Acepta ${deAcuerdo} de ${totalRubros}` : "—"}</td>
      <td className="celda-accion">
        {onPreguntar && (
          <button className="btn-icono" aria-expanded={preguntando} aria-label={`Preguntar a ${p.carrier}`} title={`Preguntar a ${p.carrier}`} onClick={(e) => { e.stopPropagation(); onPreguntar(); }}><I.Chat size={16} /></button>
        )}
      </td>
    </tr>
  );
}

function descargarComparativo(d: Detalle, anonimo: boolean) {
  const datos = crearXlsx([hojaComparativo(d, anonimo)]);
  const url = URL.createObjectURL(new Blob([datos], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreArchivo(d, anonimo);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// La pregunta se abre como borrador en Gmail, en el hilo de la invitación.
function PreguntaCarrier({ d, ruta, p, onCerrar }: { d: Detalle; ruta: Ruta; p: Participacion; onCerrar: () => void }) {
  const [texto, setTexto] = useState("");
  const r = preguntaAlCarrier(d, ruta, p, texto);
  return (
    <div className="aviso-caja">
      <h3>Preguntar a {p.carrier}</h3>
      <label className="campo">
        <span>Pregunta</span>
        <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={3} placeholder="Por ejemplo: ¿el all-in incluye el cruce?" />
      </label>
      {texto.trim() && (
        <>
          <p className="tenue">Para: {r.para} · {r.asunto}</p>
          <p className="texto-aviso">{r.cuerpo}</p>
        </>
      )}
      <p className="tenue ayuda">Fr8Bid no envía la pregunta: «Abrir en Gmail» crea el borrador en tu cuenta y tú decides si lo envías.</p>
      <div className="fila-botones">
        {texto.trim() ? (
          <a className="btn-secundario" href={r.gmail} target="_blank" rel="noreferrer">Abrir en Gmail</a>
        ) : (
          <button className="btn-secundario" disabled>Abrir en Gmail</button>
        )}
        <button className="btn-texto" onClick={onCerrar}>Cancelar</button>
      </div>
    </div>
  );
}

// Rechazar una oferta (antes solo en la pantalla heredada «Detalle completo», ya retirada): Rateware la quita y
// deja al carrier como «declinó». El motivo se queda con el equipo; el carrier
// no lo ve. Una oferta adjudicada no se rechaza: primero se quita la decisión.
const MOTIVOS_DESIERTA = ["Ofertas por arriba del objetivo", "Sin ofertas suficientes", "El shipper canceló la ruta"];

// «Cerrar sin adjudicar»: declara desiertas todas las rutas que faltan por
// decidir. El evento se cierra después, al entregar a Rateware (sin tarifas).
function CerrarSinAdjudicar({ d, accion }: { d: Detalle; accion: Props["accion"] }) {
  const s = useSesion();
  const m = useMotivo();
  const [abierta, setAbierta] = useState(false);
  const bloqueo = bloqueoCerrarSinAdjudicar(d);
  const rutas = rutasSinDecidir(d);
  if (bloqueo === "Todas las rutas ya están decididas.") return null;
  // Sin ofertas, el Administrador ya tiene «Archivar» arriba: no se repite aquí.
  if (bloqueo === SIN_OFERTAS && s.rol === "admin") return null;
  return (
    <div className="tarjeta">
      <div className="fila">
        <h2>Cerrar sin adjudicar</h2>
        {!bloqueo && <button className="btn-texto" onClick={() => setAbierta(!abierta)}>{abierta ? "Ocultar" : `Declarar desiertas ${plural(rutas.length, "ruta")}`}</button>}
      </div>
      {bloqueo ? (
        <p className="tenue">{bloqueo}</p>
      ) : (
        abierta && (
          <>
            <p className="tenue">Se declaran desiertas las rutas sin primario ni respaldo: {rangoRutas(rutas.map((r) => r.numero))}. Después, «Entrega a Rateware» cierra el evento sin tarifas para esas rutas.</p>
            <Motivo opciones={MOTIVOS_DESIERTA} m={m} etiqueta="Motivo (solo lo ve el equipo)" />
            <Confirmar
              etiqueta={`Declarar desiertas ${plural(rutas.length, "ruta")}`}
              clase="btn-secundario"
              deshabilitado={!m.motivo}
              porQueNo={!m.motivo ? "Elige un motivo (un clic basta) para continuar." : null}
              advertencia={<>Nadie gana {rutas.length === 1 ? "esa ruta" : "esas rutas"}. No se avisa a ningún carrier: los avisos se generan después, en su paso. Se puede reabrir una ruta mientras no entregues a Rateware. Motivo: «{m.motivo}». {ADVERTENCIA_REAL(s, d)}</>}
              onConfirmar={() => accion(() => s.api.declararDesiertas(d.evento.id, rutas.map((r) => r.id), m.motivo), `${plural(rutas.length, "ruta desierta", "rutas desiertas")}. Sigue en «Entrega a Rateware» para cerrar el evento.`)}
            />
          </>
        )
      )}
    </div>
  );
}

// Una ruta: declararla desierta (sin primario ni respaldo) o reabrirla.
function RutaDesierta({ d, ruta, accion }: { d: Detalle; ruta: Ruta; accion: Props["accion"] }) {
  const s = useSesion();
  const m = useMotivo();
  const [abierta, setAbierta] = useState(false);
  if (ruta.desiertaMotivo) {
    if (bloqueoReabrirRuta(d, ruta)) return null;
    return (
      <div className="aviso-caja">
        <p>Ruta desierta · {ruta.desiertaMotivo}</p>
        <Confirmar
          etiqueta="Reabrir ruta"
          clase="btn-secundario"
          advertencia={<>La ruta {ruta.numero} vuelve a quedar por decidir y se puede adjudicar. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.reabrirRuta(d.evento.id, ruta.id), `Ruta ${ruta.numero} reabierta.`)}
        />
      </div>
    );
  }
  if (bloqueoDesierta(d, ruta)) return null;
  return (
    <div>
      <button className="btn-texto" onClick={() => setAbierta(!abierta)}>{abierta ? "Ocultar" : "Declarar desierta"}</button>
      {abierta && (
        <div className="aviso-caja">
          <Motivo opciones={MOTIVOS_DESIERTA} m={m} etiqueta="Motivo (solo lo ve el equipo)" />
          <Confirmar
            etiqueta="Declarar desierta"
            clase="btn-secundario"
            deshabilitado={!m.motivo}
            porQueNo={!m.motivo ? "Elige un motivo (un clic basta) para continuar." : null}
            advertencia={<>Nadie gana la ruta {ruta.numero}. No se avisa a ningún carrier. Se puede reabrir mientras no entregues a Rateware. Motivo: «{m.motivo}». {ADVERTENCIA_REAL(s, d)}</>}
            onConfirmar={() => accion(() => s.api.declararDesiertas(d.evento.id, [ruta.id], m.motivo), `Ruta ${ruta.numero} desierta.`)}
          />
        </div>
      )}
    </div>
  );
}

const MOTIVOS_RECHAZO = ["Tarifa fuera de mercado", "No cumple condiciones", "Oferta duplicada o por error"];

function RechazarOferta({ p, d, accion }: { p: Participacion; d: Detalle; accion: Props["accion"] }) {
  const s = useSesion();
  const m = useMotivo();
  return (
    <div className="aviso-caja">
      <Motivo opciones={MOTIVOS_RECHAZO} m={m} etiqueta="Rechazar esta oferta · motivo (solo lo ve el equipo)" />
      <Confirmar
        etiqueta="Rechazar oferta"
        clase="btn-secundario"
        deshabilitado={!m.motivo}
        porQueNo={!m.motivo ? "Elige un motivo (un clic basta) para continuar." : null}
        advertencia={<>Rateware quita la oferta de {p.carrier} en esta ruta y lo deja como «declinó». No se avisa al carrier y no se puede deshacer desde aquí. Motivo: «{m.motivo}». {ADVERTENCIA_REAL(s, d)}</>}
        onConfirmar={() => accion(() => s.api.rechazarOferta(d.evento.id, p.id, m.motivo, p.actualizadaEn), `Oferta de ${p.carrier} rechazada.`)}
      />
    </div>
  );
}

function Historial({ p, d, ctx, accion }: { p: Participacion; d: Detalle; ctx: Contexto; accion: Props["accion"] }) {
  const rechazable = ctx.rol === "admin" && !p.rol && p.versiones.length > 0 && ["abierto", "cerrado"].includes(d.evento.estado);
  const definible = puedeDefinirModelo(d, p, ctx);
  return (
    <div className="historial">
      <h3>Historial de la oferta · {p.carrier}</h3>
      <ol>
        {p.versiones.map((v) => {
          const anterior = p.versiones.find((x) => x.numero === v.numero - 1);
          const cambios = anterior ? cambiosComerciales(anterior, v) : [];
          return (
            <li key={v.numero}>
              v{v.numero} · {dineroOferta(v.tarifaAllIn, v.moneda)} · {describirModelo(v)} · {v.fuente === "portal_carrier" ? "portal del carrier" : "captura del equipo"} · {fecha(v.creadaEn)}
              {v.esFinal && " · oferta final"}
              {v.nota && <> · nota: «{v.nota}»</>} <span className="mono tenue">#{v.huella.slice(0, 8)}</span>
              {cambios.length > 0 && <div className="tenue">Cambió: {cambios.join("; ")}</div>}
            </li>
          );
        })}
      </ol>
      {p.versiones.length === 1 && <p className="nota">Con Rateware real solo llega la versión vigente: Rateware no expone el historial por acción (contrato C2 pendiente).</p>}
      {definible && <DefinirModelo key={`${p.id}-${p.actualizadaEn}`} d={d} p={p} accion={accion} />}
      {rechazable && <RechazarOferta p={p} d={d} accion={accion} />}
    </div>
  );
}

// El equipo define o corrige el modelo de una oferta sin adjudicar, mientras el
// evento sigue abierto o cerrado a ofertas (después ya no cambia).
const puedeDefinirModelo = (d: Detalle, p: Participacion, ctx: Contexto) =>
  ctx.rol !== "viewer" && !p.rol && p.versiones.length > 0 && ["abierto", "cerrado"].includes(d.evento.estado);

// Solo cambian el modelo y su porcentaje: la tarifa, la vigencia y lo que envió
// el carrier quedan igual. Rateware escribe solo si la oferta sigue siendo la que
// se muestra aquí (rateware #229).
function DefinirModelo({ d, p, accion }: { d: Detalle; p: Participacion; accion: Props["accion"] }) {
  const s = useSesion();
  const v = versionVigente(p)!;
  const opciones: readonly ModeloComercial[] = d.modelosAceptados ?? MODELOS;
  // El modelo guardado en la oferta; el que solo viene del evento no cuenta como propio.
  const propio = v.modeloDelEvento ? null : v.modeloComercial;
  const enLista = (m: unknown): m is ModeloComercial => opciones.includes(m as ModeloComercial);
  const [abierto, setAbierto] = useState(!v.modeloComercial);
  const [modelo, setModelo] = useState<ModeloComercial | "">(enLista(v.modeloComercial) ? v.modeloComercial : opciones.length === 1 ? opciones[0] : "");
  const inicial = porcentajeModelo(v).valor;
  const [texto, setTexto] = useState(inicial === null ? "" : String(inicial));
  if (!abierto) return <p><button className="btn-chico" onClick={() => setAbierto(true)}>{propio ? "Cambiar modelo comercial" : "Definir modelo comercial"}</button></p>;
  const pct = leerPct(texto);
  const sinCambios = modelo === propio && pct === inicial;
  const venta = modelo && pct !== "mal" ? tarifaVenta({ modeloComercial: modelo, tarifaAllIn: v.tarifaAllIn, margenPct: modelo === "sell_share" ? null : pct, carrierSharePct: modelo === "sell_share" ? pct : null }) : null;
  return (
    <div className="aviso-caja" role="group" aria-label={`Modelo comercial de la oferta de ${p.carrier}`}>
      <h3>{propio ? "Cambiar" : "Definir"} modelo comercial</h3>
      <div className="rejilla">
        <label className="campo"><span>Modelo comercial</span>
          <select value={modelo} onChange={(e) => { setModelo(e.target.value as ModeloComercial | ""); setTexto(""); }}>
            {opciones.length > 1 && <option value="">Elige…</option>}
            {opciones.map((m) => <option key={m} value={m}>{nombreModelo(m)}</option>)}
          </select>
        </label>
        {modelo && <label className="campo"><span>{ETIQUETA_PCT(modelo)}</span><input inputMode="decimal" placeholder="opcional" value={texto} onChange={(e) => setTexto(e.target.value)} /></label>}
      </div>
      {pct === "mal" && <p className="error">El porcentaje va de 0 a 100.</p>}
      {venta && <p className="tenue">Venta al shipper: {dinero(venta.venta, v.moneda)}{venta.porDefecto ? ` (con el ${venta.pct} % por defecto)` : ""}. El all-in de {dineroOferta(v.tarifaAllIn, v.moneda)} no cambia.</p>}
      {!p.actualizadaEn && <p className="error">No se pudo leer la versión de esta oferta: vuelve a cargar el evento.</p>}
      <div className="fila-botones">
        <Confirmar
          etiqueta={sinCambios ? "Sin cambios" : "Guardar modelo"}
          deshabilitado={!modelo || pct === "mal" || sinCambios || !p.actualizadaEn}
          advertencia={<>{p.carrier}: {nombreModelo(modelo)}{typeof pct === "number" ? ` · ${pct} %` : " · porcentaje por defecto"}. Solo cambian el modelo y su porcentaje; la tarifa, la vigencia y lo que envió el carrier quedan igual. Si el carrier cambió su oferta mientras tanto, no se escribe nada. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() =>
            accion(
              () => s.api.definirModelo({ eventId: d.evento.id, participacionId: p.id, modelo: modelo as ModeloComercial, pct: typeof pct === "number" ? pct : null, version: p.actualizadaEn! }),
              `Modelo comercial de ${p.carrier}: ${nombreModelo(modelo)}.`
            )
          }
        />
        {Boolean(v.modeloComercial) && <button className="btn-texto" onClick={() => setAbierto(false)}>Cancelar</button>}
      </div>
    </div>
  );
}

function FormAdjudicar({ d, ruta, sel, rol, ctx, accion }: { d: Detalle; ruta: Ruta; sel: Participacion; rol: "primario" | "respaldo"; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const adjudicacion = useAdjudicacion();
  const m = useMotivo();
  const motivo = m.motivo;
  const [confirmaVigencia, setConfirmaVigencia] = useState(false);
  const candados = candadosAdjudicacion(d, ruta, sel, ctx, rol);
  const v = versionVigente(sel);
  const revalidar = sel.rol === rol;
  return (
    <div className={rol === "respaldo" ? "aviso-caja" : ""}>
      <h3>{revalidar ? "Revalidar" : "Adjudicar"} {rol}</h3>
      <p>
        <b>{sel.carrier}</b> · {dineroOferta(v?.tarifaAllIn, v?.moneda)} all-in · v{v?.numero}
      </p>
      {v && <p className="tenue ayuda">{describirModelo(v)}. Se adjudica el all-in; el porcentaje no lo modifica.</p>}
      {v && !v.modeloComercial && puedeDefinirModelo(d, sel, ctx) && <DefinirModelo key={`${sel.id}-${sel.actualizadaEn}`} d={d} p={sel} accion={accion} />}
      {rol === "respaldo" && <p className="tenue">El respaldo cubre la ruta si el primario no tiene capacidad. Se entrega a Rateware junto con el primario.</p>}
      <Candados lista={candados} />
      {candados.some((c) => c.confirmable) && (
        <label className="check">
          <input type="checkbox" checked={confirmaVigencia} onChange={(e) => setConfirmaVigencia(e.target.checked)} />
          Confirmo adjudicar una oferta sin vigencia declarada (D4)
        </label>
      )}
      <Motivo opciones={rol === "primario" ? MOTIVOS_PRIMARIO : MOTIVOS_RESPALDO} m={m} />
      {!sel.actualizadaEn && <p className="error">Falta la versión de esta oferta. Recarga el evento antes de confirmar.</p>}
      <Confirmar
        etiqueta={`${revalidar ? "Revalidar" : "Adjudicar"} como ${rol}`}
        deshabilitado={!v || !sel.actualizadaEn || !puedeAdjudicar(candados, confirmaVigencia) || !motivo || adjudicacion.pendiente}
        porQueNo={
          !v || !sel.actualizadaEn ? "Recarga el evento: falta la versión de esta oferta."
          : !puedeAdjudicar(candados, confirmaVigencia) ? (candados.some((c) => c.confirmable && !c.ok) && candados.every((c) => c.ok || c.confirmable) ? "Marca la confirmación de arriba para adjudicar sin vigencia declarada." : "Hay un candado sin cumplir arriba.")
          : !motivo ? "Elige un motivo (un clic basta) para continuar."
          : null
        }
        firma={JSON.stringify([d.evento.id, sel.id, rol, sel.actualizadaEn, v?.huella, motivo, confirmaVigencia])}
        advertencia={<>{revalidar ? "Se revalida" : "Se adjudica"} la oferta v{v?.numero} de {sel.carrier} por {dineroOferta(v?.tarifaAllIn, v?.moneda)} como {rol}. El aviso al carrier se desbloquea cuando Rateware entregue el recibo. {ADVERTENCIA_REAL(s, d)}</>}
        onConfirmar={() =>
          accion(
            () =>
              adjudicacion.enviar({
                eventId: d.evento.id,
                participacionId: sel.id,
                rol,
                motivo,
                operationId: operacionAdjudicacion(d.evento.id, sel.id, rol, v!.huella, sel.actualizadaEn!, motivo, confirmaVigencia),
                versionVista: sel.actualizadaEn!,
                confirmaSinVigencia: confirmaVigencia
              }),
            `${sel.carrier}: ${rol} ${revalidar ? "revalidado" : "adjudicado"}.`
          )
        }
      />
    </div>
  );
}

// El importe para la tabla de entrega. Si la versión adjudicada no se puede
// identificar (Rateware real con evidencia de operación), se dice que es la
// oferta vigente, no la adjudicada: Rateware la comprueba al entregar.
function montoAdjudicado(p: Participacion): string {
  // Mismo criterio que resumenAdjudicacion: con evidencia de operación manda la vigente.
  const adjudicada = p.operacionEvidencia ? undefined : p.versiones.find((x) => x.numero === p.adjudicada?.numero);
  if (adjudicada) return `v${adjudicada.numero} · ${dineroOferta(adjudicada.tarifaAllIn, adjudicada.moneda)}`;
  const vigente = p.operacionEvidencia ? versionVigente(p) : undefined;
  return vigente ? `vigente ${dineroOferta(vigente.tarifaAllIn, vigente.moneda)}` : "versión por revisar";
}

function resumenAdjudicacion(p: Participacion): string {
  if (p.operacionEvidencia) {
    const v = versionVigente(p);
    if (v) return `Oferta vigente ${dineroOferta(v.tarifaAllIn, v.moneda)}. Rateware comprueba la versión adjudicada al entregar.`;
  }
  const v = p.versiones.find((x) => x.numero === p.adjudicada?.numero);
  return v ? `v${v.numero} · ${dineroOferta(v.tarifaAllIn, v.moneda)}` : "Versión adjudicada por revisar";
}

function AnularAdjudicacion({ d, p, accion }: { d: Detalle; p: Participacion; accion: Props["accion"] }) {
  const s = useSesion();
  if (!p.actualizadaEn) return <p className="error">Recarga el evento para comprobar la adjudicación antes de anularla.</p>;
  const primario = p.rol === "primario";
  return <Confirmar
    etiqueta={primario ? "Anular adjudicación" : "Anular respaldo"}
    clase="btn-texto"
    firma={JSON.stringify([d.evento.id, p.id, p.rol, p.actualizadaEn, p.operacionEvidencia ?? null])}
    advertencia={<>Se anula el {p.rol} de {p.carrier}. {resumenAdjudicacion(p).replace(/\.$/, "")}. Solo antes de entregar. {ADVERTENCIA_REAL(s, d)}</>}
    onConfirmar={() => accion(() => s.api.quitarAdjudicacion(p.id, d.evento.id, p), primario ? "Adjudicación anulada." : "Respaldo anulado.")}
  />;
}

function Respaldo({ d, ruta, p, ctx, accion }: { d: Detalle; ruta: Ruta; p: Participacion; ctx: Contexto; accion: Props["accion"] }) {
  return (
    <div className="aviso-caja">
      <h3>Respaldo de la ruta {ruta.numero}</h3>
      <p>
        <b>{p.carrier}</b> · {resumenAdjudicacion(p)}
      </p>
      <p className="tenue">Motivo: {p.motivo}</p>
      {!p.entregadaEn && ctx.rol === "admin" && (
        <AnularAdjudicacion d={d} p={p} accion={accion} />
      )}
    </div>
  );
}

function PrimarioActual({ d, ruta, p, ctx, accion }: { d: Detalle; ruta: Ruta; p: Participacion; ctx: Contexto; accion: Props["accion"] }) {
  const reciente = p.operacionEvidencia ? null : versionMasReciente(p);
  return (
    <>
      <h3>Primario de la ruta {ruta.numero}</h3>
      <p>
        <b>{p.carrier}</b> · {resumenAdjudicacion(p)}
      </p>
      <p className="tenue">Motivo: {p.motivo} · {p.adjudicada?.por} · {fecha(p.adjudicada?.en)}</p>
      {bloqueoVersionEntrega(p) === "sin_version" && <div className="estado estado-error" role="alert">Revisa la adjudicación y las fechas de sus ofertas. No se puede identificar la versión adjudicada con certeza.</div>}
      {reciente && (
        <div className="estado estado-viejo">
          Hay una versión más reciente (v{reciente.numero}, {dineroOferta(reciente.tarifaAllIn, reciente.moneda)}). Revisa la oferta vigente y revalídala para conservar a este primario.
        </div>
      )}
      {!p.entregadaEn && ctx.rol === "admin" && respaldosActivos(ruta).length > 0 && (
        <p className="tenue">Para anular el primario, anula primero su respaldo.</p>
      )}
      {!p.entregadaEn && ctx.rol === "admin" && !respaldosActivos(ruta).length && (
        <AnularAdjudicacion d={d} p={p} accion={accion} />
      )}
    </>
  );
}

function PanelEntrega({ d, ctx, accion, entrega, setEntrega, recibo, setRecibo }: Props) {
  const s = useSesion();
  const r = recorrido(d, ctx);
  const decidido = r.pasos[7].estado === "hecho";
  const prims = d.rutas.map(primario).filter(Boolean) as Participacion[];
  // Un respaldo abierto y sin adjudicar se perdería al entregar: se dice antes.
  const [respaldoAbierto, setRespaldoAbierto] = useState<string | null>(null);
  const respaldoPendiente = respaldoAbierto ? d.rutas.flatMap((x) => x.participaciones).find((x) => x.id === respaldoAbierto && !x.rol) : undefined;
  const confirmar = (op: string) =>
    accion(async () => {
      setEntrega({ estado: "enviada", operationId: op, error: null });
      const res = await s.api.confirmarEntrega(d.evento.id, op);
      setEntrega(res.entrega);
      if (res.recibo) setRecibo(res.recibo);
      if (res.entrega.estado !== "confirmada") throw new Error(res.entrega.error || "La entrega no se confirmó.");
    }, "Recibo de Rateware confirmado.");

  const [verTraza, setVerTraza] = useState(false);
  const adjudicadas = d.rutas.flatMap(activas).filter((p) => p.rol);
  const bloqueos = adjudicadas.map(bloqueoVersionEntrega);
  const faltaMoneda = bloqueos.includes("sin_moneda");
  // R3 · D2: el respaldo es opcional pero irrepetible; entregar sin elegirlo se dice antes, no después.
  const rutasSinRespaldo = d.rutas.filter((x) => respaldosDisponibles(x)).length;
  const bloqueoVersion = bloqueos.some(Boolean);
  const candadosEntrega = [
    { regla: "I4", ok: decidido, texto: decidido ? "Todas las rutas decididas" : "Faltan rutas por decidir" },
    { regla: "I2", ok: !bloqueoVersion, texto: faltaMoneda ? "Confirma la moneda de la oferta y revalida la adjudicación antes de entregar" : bloqueoVersion ? "Revisa la versión adjudicada antes de entregar" : "Rateware verifica la versión adjudicada al entregar" },
    { regla: "I5", ok: entrega.estado !== "incierta", texto: entrega.estado === "incierta" ? "Incierta: concilia con la misma operación" : "Sin entregas inciertas" },
    { regla: "rol", ok: ctx.rol === "admin", texto: ctx.rol === "admin" ? "Tu rol: Administrador" : "Solo el Administrador entrega" }
  ];
  return (
    <>
      <div className="tarjeta">
        <div className="fila">
          {/* Un paso, una pantalla (4-dic): el título es la decisión. */}
          <h2>{r.entregaConfirmada ? "Entregado a Rateware" : decidido && ctx.rol === "admin" ? `¿Entregas ${d.rutas.length === 1 ? "la ruta" : `las ${d.rutas.length} rutas`} a Rateware?` : "Entrega a Rateware"}</h2>
          <span className="pill">{r.entregaConfirmada ? "confirmada" : ESTADO_ENTREGA[entrega.estado]}</span>
        </div>
        <div className="tabla-envoltura">
          <table className="tabla tabla-tarjetas tabla-entrega">
            <thead><tr><th>Ruta</th><th>Primario</th><th>Respaldo</th></tr></thead>
            <tbody>
              {d.rutas.map((ruta) => {
                const p = primario(ruta);
                const resp = respaldosActivos(ruta);
                return (
                  <tr key={ruta.id}>
                    <td data-etiqueta="Ruta">{ruta.numero} · {ruta.origen} → {ruta.destino}</td>
                    <td data-etiqueta="Primario">{p ? <><b>{p.carrier}</b> <span className="mono">{montoAdjudicado(p)}</span></> : <span className="tenue">{ruta.desiertaMotivo ? "desierta" : "sin primario"}</span>}</td>
                    <td data-etiqueta="Respaldo">{resp.length ? resp.map((x) => <span key={x.id}>{x.carrier} <span className="mono tenue">{montoAdjudicado(x)}</span></span>) : <span className="tenue">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {d.rutas.flatMap((ruta) => [primario(ruta), ...respaldosActivos(ruta)]).some((p) => p?.operacionEvidencia) && <p className="tenue ayuda">«Vigente» es la oferta actual del carrier; Rateware comprueba la versión adjudicada al entregar.</p>}
        {(entrega.operationId || recibo) && (
          <p className="tenue">
            Operación <span className="mono">{(recibo?.operationId ?? entrega.operationId)?.slice(0, 8)}…</span> · la misma en cada reintento
          </p>
        )}
        {recibo && (
          <p>
            Recibo {fecha(recibo.momento)} · {plural(recibo.insertados, "tarifa insertada", "tarifas insertadas")} · {recibo.enRevision} en Revisión
            {recibo.conservadosAprobados > 0 && <> · {plural(recibo.conservadosAprobados, "conservada como aprobada", "conservadas como aprobadas")}</>}
          </p>
        )}
        {r.entregaConfirmada && <TresPasos aviso={r.pasos.find((x) => x.clave === "aviso")?.estado === "hecho"} />}
        {r.entregaConfirmada && !recibo && <p>Rateware ya tiene esta entrega (evento entregado y primarios con cierre registrado).</p>}
        {r.entregaConfirmada && <p className="nota">La tarifa queda en Revisión de Rateware. Fr8Bid no la aprueba (I6).</p>}
        {entrega.error && entrega.estado !== "confirmada" && <div className="estado estado-error">{entrega.error}</div>}

        {!r.entregaConfirmada && decidido && ctx.rol === "admin" && (entrega.estado === "sin_preparar" || entrega.estado === "rechazada") && (
          <OfrecerRespaldo d={d} ctx={ctx} accion={accion} abierta={respaldoAbierto} setAbierta={setRespaldoAbierto} plegado />
        )}
        {!r.entregaConfirmada && <Candados lista={candadosEntrega} />}
        {!r.entregaConfirmada && decidido && ctx.rol === "admin" && (
          <div className="fila-botones">
            {entrega.estado === "sin_preparar" || entrega.estado === "rechazada" ? (
              <Confirmar
                etiqueta="Entregar a Rateware"
                deshabilitado={faltaMoneda}
                advertencia={
                  <>
                    {respaldoPendiente && <b>Abriste el respaldo de {respaldoPendiente.carrier} y no lo adjudicaste: si entregas ahora, va sin ese respaldo y ya no se puede agregar. </b>}
                    {!respaldoPendiente && rutasSinRespaldo > 0 && <b>{plural(rutasSinRespaldo, "ruta")} {rutasSinRespaldo === 1 ? "podría llevar" : "podrían llevar"} respaldo y va sin él: después de entregar ya no se puede agregar. </b>}
                    Rateware guarda {plural(prims.length, "tarifa")} en Tarifas (Por revisar) y devuelve el recibo. {ADVERTENCIA_REAL(s, d)}
                  </>
                }
                onConfirmar={() => {
                  // Comprobación local (versión adjudicada = vigente) y, si pasa, la entrega.
                  const preparada = s.api.prepararEntrega(d);
                  setEntrega(preparada);
                  if (preparada.estado === "preparada") return confirmar(preparada.operationId!);
                }}
              />
            ) : entrega.estado === "incierta" ? (
              <Confirmar etiqueta="Reintentar con la misma operación" advertencia={<>Mismo operation_id: si Rateware ya la guardó, devuelve el recibo original. {ADVERTENCIA_REAL(s, d)}</>} onConfirmar={() => confirmar(entrega.operationId!)} />
            ) : entrega.estado === "preparada" ? (
              <Confirmar etiqueta="Confirmar entrega a Rateware" advertencia={ADVERTENCIA_REAL(s, d)} onConfirmar={() => confirmar(entrega.operationId!)} />
            ) : null}
          </div>
        )}
        {!decidido && <p className="tenue">Primero adjudica todas las rutas.</p>}
        {!r.entregaConfirmada && decidido && <p className="nota">Nunca hay reintento automático.</p>}
        {/* Loads y la trazabilidad se pliegan aquí: Fr8Bid no consulta a Loads, lo infiere del recibo. */}
        {r.entregaConfirmada && (
          <div className="pie-entrega">
            <p className="fila-icono">
              <I.Check size={16} className="ok-icono" />
              <span>
                <b>Visible en Loads</b> <span className="tenue">· inferido del recibo; Fr8Bid no consulta a Loads</span>{" "}
                <button className="btn-texto" onClick={() => setVerTraza(!verTraza)}>{verTraza ? "Ocultar trazabilidad" : "Ver trazabilidad"}</button>
              </span>
            </p>
            {verTraza && (
              <>
                {prims.map((p) => {
                  const proy = proyeccionLoads(d, p.id);
                  return proy ? (
                    <details key={p.id}>
                      <summary className="tenue">Datos que Loads puede mostrar de {p.carrier}</summary>
                      <pre className="mono codigo">{JSON.stringify(proy, null, 2)}</pre>
                    </details>
                  ) : null;
                })}
                <Cadena d={d} recibo={recibo} entrega={entrega} incrustada />
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

// Antes de entregar, el administrador puede elegir el respaldo de cada ruta.
function OfrecerRespaldo({ d, ctx, accion, abierta, setAbierta, plegado = false }: { d: Detalle; ctx: Contexto; accion: Props["accion"]; abierta: string | null; setAbierta: (id: string | null) => void; plegado?: boolean }) {
  if (d.evento.estado !== "cerrado") return null;
  const candidatas = d.rutas.flatMap((ruta) => {
    const respaldos = respaldosDisponibles(ruta);
    return respaldos ? [{ ruta, ...respaldos }] : [];
  });
  if (!candidatas.length) return null;
  const Caja = plegado ? "details" : "div";
  return (
    <Caja className="aviso-caja respaldo-opcional" {...(plegado && abierta ? { open: true } : {})}>
      {plegado
        ? <summary><b>Agregar respaldo (opcional)</b> <span className="tenue">· después de entregar ya no se puede</span></summary>
        : <p><b>¿Adjudicar respaldo?</b> Es opcional, pero después de entregar ya no se puede agregar. Si no lo quieres, entrega sin respaldo.</p>}
      {candidatas.map(({ ruta, opciones, sugerida }) => {
        const elegida = opciones.find((p) => p.id === abierta);
        return (
          <div key={ruta.id}>
            <label className="campo">
              <span>Respaldo de la ruta {ruta.numero}</span>
              <select value={elegida?.id ?? ""} onChange={(e) => setAbierta(e.target.value || null)}>
                <option value="">Elige un carrier…</option>
                {opciones.map((p) => {
                  const v = versionVigente(p)!;
                  return <option key={p.id} value={p.id}>{p.carrier} · {dineroOferta(v.tarifaAllIn, v.moneda)}{p === sugerida ? " (menor tarifa disponible)" : ""}</option>;
                })}
              </select>
            </label>
            {elegida && <FormAdjudicar key={elegida.id} d={d} ruta={ruta} sel={elegida} rol="respaldo" ctx={ctx} accion={accion} />}
          </div>
        );
      })}
    </Caja>
  );
}

function PanelAviso({ d, ctx, accion }: Props) {
  const s = useSesion();
  const r = recorrido(d, ctx);
  const prims = d.rutas.map(primario).filter(Boolean) as Participacion[];
  const faltan = prims.filter((p) => !avisoDe(d, p.id, "adjudicacion"));
  // Todas las rutas desiertas: no hay ganador, pero quienes ofertaron reciben su aviso de no adjudicación.
  const preparar = faltan.length > 0 || (prims.length === 0 && !d.avisos.some((a) => a.tipo === "adjudicacion"));
  const principales = [...new Map(prims.map((p) => {
    const a = avisoDe(d, p.id, "adjudicacion");
    return [a?.id ?? p.id, { p, a }] as const;
  })).values()].filter((x) => x.a);
  const idsPrincipales = new Set(principales.map(({ a }) => a!.id));
  const otros = d.avisos.filter((a) => a.tipo === "adjudicacion" && a.resultado !== "adjudicado" && !idsPrincipales.has(a.id));
  // Con el botón general, el de cada aviso solo sale si lo abres a propósito o tiene algo pendiente.
  const general = ctx.rol === "admin" && avisosListos(d, ctx).length >= 2;
  return (
    <div className="tarjeta">
      {/* Un paso, una pantalla (4-dic): el título dice qué decides aquí. */}
      <h2 className="fila-icono"><I.Megafono size={17} />{r.entregaConfirmada && ctx.rol === "admin" && preparar ? "¿Preparas los avisos a los carriers?" : r.entregaConfirmada && general ? "¿Envías los avisos?" : "Aviso de adjudicación"}</h2>
      {!r.entregaConfirmada && <p className="tenue fila-icono"><I.Candado size={15} />Primero entrega a Rateware: el carrier no se entera de algo que Rateware no tiene.</p>}
      {r.entregaConfirmada && preparar && ctx.rol === "admin" && (
        <Confirmar
          etiqueta="Preparar los avisos"
          icono={<I.Sobre size={15} />}
          clase="btn-primario"
          advertencia={<>Rateware prepara un borrador por carrier que participó (adjudicado o no). No envía nada. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.generarAvisosAdjudicacion(d.evento.id), "Avisos preparados. Revisa cada texto y apruébalo aquí.")}
        />
      )}
      <AprobarTodos d={d} ctx={ctx} accion={accion} />
      {d.avisos.some((a) => a.tipo === "adjudicacion") && (
        <p className="nota">Rateware prepara cada texto; revísalo aquí antes de aprobarlo. Salen por {nombreProveedorCorreoRfx} desde sales@heymarksman.com.</p>
      )}
      {principales.map(({ p, a }) => {
        return a ? <TarjetaAviso key={a.id} d={d} a={a} titulo={p.carrier} tipo="adjudicado" abierto general={general} ctx={ctx} accion={accion} /> : null;
      })}
      {otros.length > 0 && (
        <>
          {otros.map((a) => (
            <TarjetaAviso
              key={a.id}
              d={d}
              a={a}
              titulo={d.rutas.flatMap((r) => r.participaciones).find((x) => x.id === a.participacionId)?.carrier ?? a.destinatario}
              tipo={a.resultado === "respaldo" ? "respaldo" : "no adjudicado"}
              general={general}
              ctx={ctx}
              accion={accion}
            />
          ))}
        </>
      )}
    </div>
  );
}

// Todos los avisos listos (adjudicado, respaldo y no adjudicados) con una sola
// confirmación, en tandas y con la versión exacta de cada uno. Los que tienen un
// candado pendiente se quedan para aprobarse uno por uno.
const avisosListos = (d: Detalle, ctx: Contexto) =>
  d.avisos.filter((a) => a.tipo === "adjudicacion" && avisoEnviable(a) && candadosAviso(d, a, ctx).every((c) => c.ok));

function AprobarTodos({ d, ctx, accion }: { d: Detalle; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const [avance, setAvance] = useState<AvanceEnvio | null>(null);
  if (ctx.rol !== "admin") return null;
  const listos = avisosListos(d, ctx);
  if (listos.length < 2) return null;
  const tandas = planearTandas(listos).length;
  return (
    <div className="bloque-envio">
      <p className="fila-icono"><I.Sobre size={16} /><span><b>{plural(listos.length, "aviso listo", "avisos listos")}</b> <span className="tenue">· revisa los textos abajo antes de aprobar</span></span></p>
      {avance && (
        <p className={avance.detenido ? "estado estado-error" : "tenue"}>
          {pluralize(`Tanda ${avance.hechas} de ${avance.tandas}: ${avance.enviados} aceptado(s) por ${nombreProveedorCorreoRfx}${avance.enCola ? `, ${avance.enCola} en cola` : ""}.`)} {avance.detenido ?? ""}
        </p>
      )}
      <Confirmar
        etiqueta={`Aprobar y enviar los ${listos.length} avisos`}
        icono={<I.Enviar size={15} />}
        advertencia={
          <>
            Se envían por {nombreProveedorCorreoRfx} exactamente los textos que ves abajo{tandas > 1 ? `, en ${tandas} tandas de hasta ${TAMANO_TANDA}` : ""}. Si alguien cambió uno en la Cola, Rateware lo rechaza y lo vuelves a revisar. {ADVERTENCIA_REAL(s, d)}
          </>
        }
        onConfirmar={() =>
          accion(
            async () => {
              const r = await s.api.enviarPorTandas(d.evento.id, listos, { alAvanzar: setAvance });
              setAvance(r);
              if (r.detenido) throw new Error(`${r.enviados} de ${listos.length} aceptados por ${nombreProveedorCorreoRfx}. ${r.detenido}`);
              return r;
            },
            (r) => `${plural(r.enviados, "aviso aceptado", "avisos aceptados")} por ${nombreProveedorCorreoRfx}.`
          )
        }
      />
    </div>
  );
}

// Un aviso con su texto exacto, candados y el botón de enviar esa versión.
// Un renglón por aviso: quién, qué resultado y en qué va. El texto exacto se
// abre con el ojo (el del adjudicado ya abierto) y se envía desde ahí.
function TarjetaAviso({ d, a, titulo, tipo, abierto = false, general = false, ctx, accion }: { d: Detalle; a: Aviso; titulo: string; tipo: "adjudicado" | "respaldo" | "no adjudicado"; abierto?: boolean; general?: boolean; ctx: Contexto; accion: Props["accion"] }) {
  const s = useSesion();
  const [ver, setVer] = useState(abierto);
  const [aProposito, setAProposito] = useState(false);
  const candados = candadosAviso(d, a, ctx);
  const enviable = ctx.rol === "admin" && avisoEnviable(a);
  const pendiente = !candados.every((c) => c.ok) || a.estado === "fallido" || a.estado === "en_cola";
  // Sin botón general, cada aviso trae el suyo; con él, solo si lo abriste tú o tiene algo pendiente.
  const conBoton = enviable && (!general ? ver || pendiente : aProposito || pendiente);
  const tono = a.estado === "aceptado" ? "ok" : a.estado === "rebotado" || a.estado === "fallido" ? "err" : a.estado === "en_cola" || a.estado === "por_verificar" ? "warn" : "";
  return (
    <div className={`renglon-aviso ${ver ? "abierto" : ""}`}>
      <div className="fila">
        <span className="fila-icono">
          {tipo === "adjudicado" ? <I.Check size={16} className="ok-icono" /> : tipo === "respaldo" ? <I.Reloj size={16} /> : <I.Salir size={16} />}
          <b>{titulo}</b>
          <span className={`pill ${tipo === "adjudicado" ? "ok" : ""}`}>{tipo}</span>
        </span>
        <span className="fila-botones sin-margen">
          <span className={`pill ${tono}`}>{a.estado === "por_verificar" ? "aprobación no verificada" : ESTADO_INVITACION[a.estado] ?? a.estado}</span>
          <button className="btn-icono" aria-expanded={ver} aria-label={ver ? "Ocultar texto" : "Ver texto"} title={ver ? "Ocultar texto" : "Ver texto"} onClick={() => { setVer(!ver); setAProposito(!ver); }}><I.Ojo size={16} /></button>
        </span>
      </div>
      {ver && (
        <div className="cuerpo-aviso">
          <p className="tenue">Para: {a.destinatario} · versión {fecha(a.version)}</p>
          <p><b>{a.asunto}</b></p>
          <p className="texto-aviso">{a.cuerpo}</p>
        </div>
      )}
      {a.entregaContradictoria && <p role="alert">Revisar entrega: el registro contiene tanto una confirmación de entrega como un fallo.</p>}
      {a.reciboProveedor && <p className="tenue">{a.entregaConfirmada ? "Entregado" : a.estado === "aceptado" ? "El proveedor aceptó el mensaje" : "Referencia del proveedor"} · {a.proveedorCorreo === "resend" ? "Resend" : "Gmail"} · id {a.reciboProveedor}</p>}
      {conBoton && <Candados lista={candados} />}
      {conBoton && (
        <Confirmar
          etiqueta="Aprobar este texto y enviar"
          clase="btn-secundario"
          icono={<I.Enviar size={15} />}
          deshabilitado={!candados.every((c) => c.ok)}
          advertencia={<>Se envía por {nombreProveedorCorreoRfx} a {a.destinatario} exactamente esta versión. Si alguien la cambia en la Cola antes, Rateware la rechaza y la vuelves a revisar. {ADVERTENCIA_REAL(s, d)}</>}
          onConfirmar={() => accion(() => s.api.enviarAvisos(d.evento.id, [a]), `Aviso aceptado por ${nombreProveedorCorreoRfx}.`)}
        />
      )}
    </div>
  );
}

// El momento de adjudicar (26-nov): tres pasos reales con su palomita y el
// sello del recibo, para que se vea que Rateware sí lo tiene.
function TresPasos({ aviso }: { aviso: boolean }) {
  const pasos = [
    { texto: "Adjudicación registrada", hecho: true },
    { texto: "Recibo de Rateware", hecho: true },
    { texto: aviso ? "Aviso al carrier" : "Aviso en borrador: sigue", hecho: aviso }
  ];
  return (
    <div className="tres-pasos">
      <ol>
        {pasos.map((x, i) => (
          <li key={x.texto} className={x.hecho ? "hecho" : "sigue"} style={{ animationDelay: `${i * 160}ms` }}>
            <span className="tres-pasos-marca" aria-hidden>{x.hecho ? <I.Check size={14} /> : i + 1}</span>
            {x.texto}
          </li>
        ))}
      </ol>
      <span className="sello-recibo" aria-label="Recibo de Rateware confirmado">RECIBO OK</span>
    </div>
  );
}

function Cadena({ d, recibo, entrega, incrustada = false }: { d: Detalle; recibo: Recibo | null; entrega: EntregaLocal; incrustada?: boolean }) {
  const prims = d.rutas.map(primario).filter(Boolean) as Participacion[];
  return (
    <div className={incrustada ? "cadena" : "tarjeta cadena"}>
      <h3>Trazabilidad</h3>
      {prims.map((p) => {
        const a = avisoDe(d, p.id, "adjudicacion");
        const v = p.versiones.find((x) => x.numero === p.adjudicada?.numero);
        return (
          <ol key={p.id}>
            <li>necesidad → evento {d.evento.folio} → ruta</li>
            <li>oferta v{v?.numero} {p.carrier} · {dineroOferta(v?.tarifaAllIn, v?.moneda)} · <span className="mono">#{v?.huella.slice(0, 8)}</span></li>
            <li>adjudicación · {p.motivo} · {p.adjudicada?.por}</li>
            <li>entrega · operación <span className="mono">{(recibo?.operationId ?? entrega.operationId ?? "").slice(0, 8) || "registrada en Rateware"}</span> · recibo {fecha(recibo?.momento ?? p.entregadaEn)}</li>
            <li>aviso · {a ? `${a.estado} · versión ${fecha(a.version)}` : "pendiente"}</li>
            <li>Loads · {p.entregadaEn ? "inferido del recibo (sin confirmación de Loads)" : "pendiente"}</li>
          </ol>
        );
      })}
    </div>
  );
}
