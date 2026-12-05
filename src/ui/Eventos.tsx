import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ResumenEvento } from "../dominio/tipos";
import { hoyMexico, urgenciaDePlazo } from "../dominio/recorrido";
import { aCarga, Desactualizado, EstadoVista, fecha, ir, Liga, plural, Prueba, type Carga } from "./comun";
import { botonFila, cuantasRutas, ESTADO_EVENTO, folioCorto, grupoDe, nombreEvento, porUrgenciaEn, quePasa, resumenRutas, shipperAparte, siguiente, type Grupo } from "./eventosVista";
import { ETAPAS, etapaDe } from "./navegacion";
import * as I from "./Iconos";
import { useSesion } from "./sesion";
import { useSearchParams } from "react-router-dom";

// Lectura del listado, compartida por el menú, Hoy y Eventos. Retira los datos
// antes de pintar otra fuente o cuenta y descarta respuestas viejas. Con
// activo=false no lee: la pantalla usa la lectura que el marco ya comparte.
export function useEventos(activo = true) {
  const { api, rol, listo: sesionLista, modo, correo, usuarioSimulado } = useSesion();
  const listo = sesionLista && activo;
  const [carga, setCarga] = useState<Carga<ResumenEvento[]>>({ tipo: "cargando" });
  const secuencia = useRef(0);
  const contexto = JSON.stringify([modo, rol, correo, usuarioSimulado]);
  const dueno = useRef<{ api: typeof api; contexto: string } | null>(null);
  // Retirar datos antes de pintar otra fuente/cuenta, aunque conserve el mismo cliente API.
  useLayoutEffect(() => {
    dueno.current = listo ? { api, contexto } : null;
    secuencia.current++;
    setCarga({ tipo: "cargando" });
    return () => { dueno.current = null; secuencia.current++; };
  }, [api, contexto, listo]);
  // silencio: relectura tras una acción del evento o al volver a la lista (A3).
  // Conserva lo que se ve mientras lee y, si falla, lo deja (el aviso de
  // «Última lectura» dice desde cuándo).
  const lectura = useCallback(async (silencio: boolean) => {
    if (!listo || dueno.current?.api !== api || dueno.current.contexto !== contexto) return;
    const n = ++secuencia.current;
    const vigente = () => secuencia.current === n && dueno.current?.api === api && dueno.current.contexto === contexto;
    if (!silencio) setCarga({ tipo: "cargando" });
    try {
      const datos = await api.eventos();
      if (vigente()) setCarga({ tipo: "ok", datos, leidoEn: Date.now() });
    } catch (e) {
      if (vigente()) setCarga((c) => (silencio && c.tipo === "ok" ? c : aCarga(e)));
    }
  }, [api, contexto, listo]);
  const leer = useCallback(() => lectura(false), [lectura]);
  const refrescar = useCallback(() => lectura(true), [lectura]);
  useEffect(() => {
    if (listo) void leer();
  }, [listo, leer]);

  return { carga, leer, refrescar };
}

// Al volver a Hoy o Eventos se relee sin «Cargando…»: otra persona, el chat o
// una pantalla de Bidware pudo cambiar algo (A3). Solo se salta si la lectura es
// de hace unos segundos (la que acaba de hacer una acción del evento).
export const RELEER_AL_VOLVER_MS = 3_000;
export function useReleerAlVolver({ carga, refrescar }: LecturaEventos) {
  const leidoEn = carga.tipo === "ok" ? carga.leidoEn : null;
  useEffect(() => {
    if (leidoEn !== null && Date.now() - leidoEn > RELEER_AL_VOLVER_MS) void refrescar();
    // Solo al llegar a la pantalla.
  }, []);
}

export type LecturaEventos = ReturnType<typeof useEventos>;
export const ContextoEventos = createContext<LecturaEventos | null>(null);

// La lectura del marco si existe (una sola llamada a Rateware por página); si
// no hay marco, como en las pruebas de navegador, la pantalla lee sola.
export function useEventosCompartidos(): LecturaEventos {
  const compartida = useContext(ContextoEventos);
  const propia = useEventos(!compartida);
  return compartida ?? propia;
}

const GRUPOS: readonly Grupo[] = ["te_toca", "carriers", "entregados", "borradores_viejos", "pruebas", "archivados", "todos"];

export function Eventos() {
  const { rol, modo } = useSesion();
  const lectura = useEventosCompartidos();
  const { carga, leer } = lectura;
  useReleerAlVolver(lectura);
  const eventos = carga.tipo === "ok" ? carga.datos : [];
  const esAdmin = rol === "admin";
  const hoy = hoyMexico();
  // Abre en «Te toca» cuando hay algo que decidir; si no, en los eventos
  // abiertos (esperando carriers), y solo sin ninguno en «Todos». Una liga con
  // ?grupo= (la nota de Hoy) abre ese grupo (B6).
  const [parametros] = useSearchParams();
  const pedido = parametros.get("grupo");
  const [elegida, setFiltro] = useState<Grupo | null>(GRUPOS.includes(pedido as Grupo) ? (pedido as Grupo) : null);
  useEffect(() => {
    if (GRUPOS.includes(pedido as Grupo)) setFiltro(pedido as Grupo);
  }, [pedido]);
  const [busca, setBusca] = useState("");
  const grupo = (e: ResumenEvento) => grupoDe(e, hoy, esAdmin);
  const cuenta = (g: Grupo) => eventos.filter((e) => grupo(e) === g).length;
  const teToca = cuenta("te_toca");
  const filtro: Grupo = elegida ?? (esAdmin && teToca > 0 ? "te_toca" : cuenta("carriers") > 0 ? "carriers" : "todos");
  const q = busca.trim().toLowerCase();
  // La búsqueda cubre todos los eventos, no solo la pestaña activa (B6).
  const visibles = eventos
    .filter((e) => q || filtro === "todos" || grupo(e) === filtro)
    .filter((e) => !q || [e.folio, e.nombre, e.shipper, ...e.rutas].some((x) => x.toLowerCase().includes(q)))
    .sort(q || filtro === "te_toca" || filtro === "todos" ? porUrgenciaEn(esAdmin ? hoy : undefined) : (a, b) => (a.plazo || "9999").localeCompare(b.plazo || "9999"));
  const todas: { g: Grupo; texto: string; n: number }[] = [
    ...(esAdmin ? [{ g: "te_toca" as Grupo, texto: "Te toca", n: teToca }] : []),
    { g: "carriers", texto: "Esperando carriers", n: cuenta("carriers") },
    { g: "entregados", texto: "Entregados", n: cuenta("entregados") },
    { g: "borradores_viejos", texto: "Borradores vencidos", n: cuenta("borradores_viejos") },
    { g: "pruebas", texto: "Pruebas", n: cuenta("pruebas") },
    { g: "archivados", texto: "Archivados", n: cuenta("archivados") },
    { g: "todos", texto: "Todos", n: eventos.length }
  ];
  const pestanas = todas.filter((p) => p.n > 0 || p.g === "todos" || p.g === filtro); // sin pestañas en cero
  const vacio: Record<Grupo, string> = {
    te_toca: "Nada te espera: ningún evento necesita una decisión tuya.",
    carriers: "Ningún evento está esperando ofertas.",
    entregados: "Aún no hay eventos entregados a Rateware.",
    borradores_viejos: "No hay borradores con el plazo vencido.",
    pruebas: "No hay eventos de prueba.",
    archivados: "No hay eventos archivados.",
    todos: "Aún no hay eventos en tu organización."
  };

  return (
    <section className="pagina">
      <header className="cabecera">
        <div>
          <h1>Eventos</h1>
        </div>
        {modo === "rateware" && rol !== "viewer" && (
          <Liga a="/rfx/new" className="btn-primario">
            <I.Mas size={15} /> Nuevo evento
          </Liga>
        )}
      </header>
      {carga.tipo === "ok" && (
        <div className="barra-filtros">
          <div className="contadores pestanas" role="tablist" aria-label="Filtrar eventos">
            {pestanas.map((p) => (
              <button key={p.g} role="tab" aria-selected={!q && filtro === p.g} className={`pestana ${!q && filtro === p.g ? "activa" : ""}`} onClick={() => { setFiltro(p.g); setBusca(""); }}>
                {p.texto}: <b>{p.n}</b>
              </button>
            ))}
          </div>
          <label className="buscador">
            <I.Lupa size={15} />
            <input type="search" placeholder="Buscar folio, shipper o ciudad…" value={busca} onChange={(e) => setBusca(e.target.value)} aria-label="Buscar eventos" />
          </label>
        </div>
      )}
      {carga.tipo === "ok" && <Desactualizado leidoEn={carga.leidoEn} actualizar={leer} />}
      <EstadoVista
        carga={carga}
        reintentar={leer}
        vacio={carga.tipo === "ok" && !eventos.length ? "Aún no hay eventos en tu organización." : undefined}
      />
      {carga.tipo === "ok" && eventos.length > 0 && !visibles.length && (
        <div className="estado vacio">
          {q ? `Nada coincide con «${busca.trim()}».` : vacio[filtro]}{" "}
          {q ? (
            <button className="btn-texto" onClick={() => setBusca("")}>Borrar búsqueda</button>
          ) : filtro !== "todos" ? (
            <button className="btn-texto" onClick={() => setFiltro("todos")}>Ver todos</button>
          ) : null}
        </div>
      )}
      {carga.tipo === "ok" && visibles.length > 0 && (
        <div className="tarjeta lista-eventos">
          {visibles.map((e) => {
            // La acción urgente es del Administrador; los demás ven la fila de siempre («cierra hoy» sí se dice).
            const hoyAccion = esAdmin ? hoy : undefined;
            const sig = siguiente(e, hoyAccion);
            const urgente = urgenciaDePlazo(e.estado, e.plazo, hoy);
            const tuyo = (sig.quien === "Administrador" || sig.quien === "Operador") && esAdmin;
            const etapa = etapaDe(e, hoy);
            const n = cuantasRutas(e);
            const rutas = resumenRutas(e.rutas);
            return (
              <div key={e.id} className="fila-evento fila-liga" onClick={(ev) => { if ((ev.target as HTMLElement).closest("a")) return; ir(`/eventos/${e.id}`); }}>
                <div className="fila-evento-principal">
                  <Liga a={`/eventos/${e.id}`}><b>{nombreEvento(e)}</b></Liga>
                  <div className="tenue">
                    {[shipperAparte(e), rutas || null].filter(Boolean).join(" · ")}
                    {e.prueba && <> <Prueba /></>}
                  </div>
                  <div className="folio mono" title={e.folio}>{[folioCorto(e.folio), n && !/\bruta/i.test(nombreEvento(e)) ? plural(n, "ruta") : null].filter(Boolean).join(" · ")}</div>
                </div>
                <div className="fila-evento-etapa">
                  {etapa ? (
                    <>
                      <span className="barra-etapas" role="img" aria-label={`Etapa ${etapa.n} de ${ETAPAS.length}: ${ETAPAS[etapa.n - 1]}`}>
                        {ETAPAS.map((x, i) => <i key={x} className={i + 1 < etapa.n ? "hecha" : i + 1 === etapa.n ? "actual" : ""} />)}
                      </span>
                      <span className="tenue">{etapa.n} de {ETAPAS.length} · {etapa.texto}</span>
                    </>
                  ) : (
                    <span className="pill">{ESTADO_EVENTO[e.estado].texto}</span>
                  )}
                </div>
                <div className={`fila-evento-pasa${urgente ? " urgente" : ""}`}>{quePasa(e, fecha, hoy)}</div>
                <div className="fila-evento-accion">
                  <Liga a={`/eventos/${e.id}`} className={tuyo ? "btn-primario" : "btn-secundario"}>{botonFila(e, hoyAccion)}</Liga>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
