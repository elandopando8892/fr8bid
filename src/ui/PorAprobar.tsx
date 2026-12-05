// Bandeja «Por aprobar» (P3 del rol de Procurement, 5-dic-2026): lo que un agente dejó
// preparado para el «sí» del propietario. «Revisar» vuelve a preparar la acción en tu sesión
// y muestra la vista previa de hoy; «Aprobar» la confirma y «Descartar» la cierra sin hacer nada.
// Si lo de hoy ya no es lo que vio el agente, la solicitud vence y el agente vuelve a pedirla.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ETIQUETA_ESTADO, type Solicitud } from "../dominio/aprobaciones";
import { ErrorApi } from "../cliente/api";
import { aCarga, Desactualizado, EstadoVista, fecha, Liga, plural, type Carga } from "./comun";
import { useSesion } from "./sesion";

type Lista = { solicitudes: Solicitud[]; hayMas: boolean };
type Revision =
  | { tipo: "revisando" }
  | { tipo: "vista"; vista: unknown; confirmacionId: string; vence: string | null }
  | { tipo: "aviso"; texto: string; vista?: unknown; mesa?: string | null }
  | { tipo: "aprobando" }
  | { tipo: "hecho"; texto: string; clase: string };

export function useSolicitudes(scope: "pending" | "decided", activo = true) {
  const { api, listo: sesionLista, modo, rol, correo, usuarioSimulado } = useSesion();
  const listo = sesionLista && activo;
  const [carga, setCarga] = useState<Carga<Lista>>({ tipo: "cargando" });
  const secuencia = useRef(0);
  const contexto = JSON.stringify([modo, rol, correo, usuarioSimulado, scope]);
  useLayoutEffect(() => {
    secuencia.current++;
    setCarga({ tipo: "cargando" });
  }, [api, contexto, listo]);
  const leer = useCallback(async () => {
    if (!listo) return;
    const lectura = ++secuencia.current;
    try {
      const datos = await api.solicitudes(scope);
      if (secuencia.current === lectura) setCarga({ tipo: "ok", datos, leidoEn: Date.now() });
    } catch (e) {
      if (secuencia.current === lectura) setCarga(aCarga(e));
    }
  }, [api, listo, scope]);
  useEffect(() => {
    if (listo) void leer();
  }, [listo, leer, contexto]);
  return { carga, leer };
}

const NOMBRES: Record<string, string> = {
  carriers: "Carriers", destinatarios: "Destinatarios", canal: "Canal", texto: "Texto", asunto: "Asunto", efecto: "Qué pasa al aprobar",
  evento: "Evento", plazo_actual: "Plazo actual", nueva_fecha: "Plazo nuevo", tarifa: "Tarifa", moneda: "Moneda", nota: "Nota"
};
const nombre = (k: string) => NOMBRES[k] ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Vista previa tal como la armó el servidor: cada herramienta trae sus campos, se muestran todos. */
export function VistaPrevia({ valor, nivel = 0 }: { valor: unknown; nivel?: number }): JSX.Element {
  if (valor === null || valor === undefined || valor === "") return <span className="tenue">—</span>;
  if (typeof valor === "boolean") return <>{valor ? "Sí" : "No"}</>;
  if (typeof valor === "number") return <>{valor.toLocaleString("es-MX")}</>;
  if (typeof valor === "string") return valor.length > 140 || valor.includes("\n") ? <pre className="vista-texto">{valor}</pre> : <>{valor}</>;
  if (Array.isArray(valor)) {
    if (!valor.length) return <span className="tenue">Ninguno</span>;
    return <ol className="vista-lista">{valor.map((x, i) => <li key={i}><VistaPrevia valor={x} nivel={nivel + 1} /></li>)}</ol>;
  }
  if (typeof valor === "object") {
    const pares = Object.entries(valor as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (nivel > 5) return <code>{JSON.stringify(valor)}</code>;
    return (
      <dl className="vista-campos">
        {pares.map(([k, v]) => (
          <div key={k}><dt>{nombre(k)}</dt><dd><VistaPrevia valor={v} nivel={nivel + 1} /></dd></div>
        ))}
      </dl>
    );
  }
  return <>{String(valor)}</>;
}

const RESULTADO: Record<string, { texto: string; clase: string }> = {
  approved: { texto: "Aprobada: Rateware confirmó el cambio.", clase: "estado estado-ok" },
  failed: { texto: "No se aplicó: Rateware la rechazó. Revisa el evento.", clase: "estado estado-error" },
  uncertain: { texto: "Sin confirmar: no se sabe si se aplicó. Revisa la página del evento antes de repetir nada.", clase: "estado estado-error" }
};

export interface Hecho { id: string; texto: string; clase: string; queHace: string; evento: string; eventoId: string }

function Tarjeta({ s, alCambiar, alTerminar }: { s: Solicitud; alCambiar: () => void; alTerminar: (h: Hecho) => void }) {
  const { api, rol } = useSesion();
  const [revision, setRevision] = useState<Revision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const puede = rol === "admin";
  const enCurso = revision?.tipo === "revisando" || revision?.tipo === "aprobando";
  const falla = (e: unknown) => {
    setRevision(null);
    setError(e instanceof ErrorApi ? e.message : "No se pudo completar. Vuelve a intentarlo.");
    if (e instanceof ErrorApi && (e.incierta || e.status === 409)) alCambiar();
  };

  const revisar = async () => {
    setError(null);
    setRevision({ tipo: "revisando" });
    try {
      const r = await api.pasoPorAprobar({ paso: "revisar", id: s.id });
      if (r.estado === "vista_previa") setRevision({ tipo: "vista", vista: r.vista_previa, confirmacionId: r.confirmacion_id, vence: r.vence_en ?? null });
      else if (r.estado === "cambio") { setRevision({ tipo: "aviso", texto: "Cambió desde que el agente la preparó. Venció: el agente debe volver a pedirla. Así se vería hoy:", vista: r.vista_previa }); alCambiar(); }
      else if (r.estado === "bloqueada") setRevision({ tipo: "aviso", texto: r.instruccion || "Hoy no se puede hacer. Descártala o revisa el evento.", vista: r.vista_previa, mesa: r.mesa_url });
      else setRevision({ tipo: "aviso", texto: r.instruccion || "No se puede aprobar desde aquí.", mesa: r.mesa_url });
    } catch (e) { falla(e); }
  };
  const aprobar = async (confirmacionId: string) => {
    setError(null);
    setRevision({ tipo: "aprobando" });
    try {
      const r = await api.pasoPorAprobar({ paso: "aprobar", id: s.id, version: s.version, confirmacion_id: confirmacionId });
      const fin = RESULTADO[r.estado] ?? RESULTADO.uncertain;
      const parcial = r.resultado?.estado === "parcial" ? " Se aplicó solo una parte: revisa en el evento qué salió y qué no." : "";
      const texto = `${fin.texto}${parcial}${r.aviso ? ` ${r.aviso}` : ""}`;
      setRevision({ tipo: "hecho", texto, clase: fin.clase });
      alTerminar({ id: s.id, texto, clase: fin.clase, queHace: s.queHace, evento: s.evento, eventoId: s.eventoId });
      alCambiar();
    } catch (e) { falla(e); }
  };
  const descartar = async () => {
    setError(null);
    setRevision({ tipo: "revisando" });
    try {
      await api.pasoPorAprobar({ paso: "descartar", id: s.id, version: s.version });
      setRevision({ tipo: "hecho", texto: "Descartada. No se hizo nada.", clase: "estado" });
      alTerminar({ id: s.id, texto: "Descartada. No se hizo nada.", clase: "estado", queHace: s.queHace, evento: s.evento, eventoId: s.eventoId });
      alCambiar();
    } catch (e) { falla(e); }
  };

  let panel: ReactNode = null;
  if (revision?.tipo === "revisando") panel = <div className="cargando" role="status"><span className="giro" aria-hidden /> Preparando en tu sesión…</div>;
  if (revision?.tipo === "aprobando") panel = <div className="cargando" role="status"><span className="giro" aria-hidden /> Aprobando…</div>;
  if (revision?.tipo === "hecho") panel = <div className={revision.clase} role="status">{revision.texto}</div>;
  if (revision?.tipo === "aviso")
    panel = (
      <div className="estado estado-permiso" role="alert">
        <p className="sin-margen">{revision.texto}</p>
        {revision.vista !== undefined && revision.vista !== null && <VistaPrevia valor={revision.vista} />}
        {revision.mesa && <Liga a={`/eventos/${s.eventoId}`}>Abrir el evento</Liga>}
      </div>
    );
  if (revision?.tipo === "vista")
    panel = (
      <div className="vista-previa">
        <p className="nota">Esto es lo que se hará hoy, preparado en tu sesión{revision.vence ? ` (vale hasta ${fecha(revision.vence)})` : ""}.</p>
        <VistaPrevia valor={revision.vista} />
        <div className="acciones">
          <button className="btn-primario" onClick={() => void aprobar(revision.confirmacionId)}>Aprobar</button>
          <button className="btn-texto" onClick={() => setRevision(null)}>Cancelar</button>
        </div>
      </div>
    );

  return (
    <div className="fila-evento solicitud">
      <div className="fila-evento-principal">
        <div><b>{s.queHace}</b> <span className="pill">{ETIQUETA_ESTADO[s.estado]}</span></div>
        <div className="tenue">
          <Liga a={`/eventos/${s.eventoId}`}>{s.evento}</Liga>
          {` · pidió ${s.pidio || "un agente"} · ${fecha(s.creada)}`}
          {s.estado === "pending" && ` · vence ${fecha(s.vence)}`}
        </div>
        {s.motivo && <p className="sin-margen">{s.motivo}</p>}
        {!s.huella && s.estado === "pending" && <p className="nota">El agente no pudo preparar la vista previa (es acción del Administrador): la verás al revisar.</p>}
        {s.estado !== "pending" && s.nota && <p className="nota">{s.nota}</p>}
        {error && <div className="estado estado-error" role="alert">{error}</div>}
        {panel}
      </div>
      {s.estado === "pending" && puede && revision?.tipo !== "vista" && revision?.tipo !== "hecho" && (
        <div className="fila-evento-accion">
          <button className="btn-texto" disabled={enCurso} onClick={() => void descartar()}>Descartar</button>
          <button className="btn-primario" disabled={enCurso} onClick={() => void revisar()}>Revisar</button>
        </div>
      )}
    </div>
  );
}

export function PorAprobar() {
  const { rol } = useSesion();
  const [verDecididas, setVerDecididas] = useState(false);
  const pendientes = useSolicitudes("pending");
  const decididas = useSolicitudes("decided", verDecididas);
  const datos = pendientes.carga.tipo === "ok" ? pendientes.carga.datos : null;
  const lista = datos?.solicitudes ?? [];
  const recargar = () => { void pendientes.leer(); if (verDecididas) void decididas.leer(); };
  // El resultado sobrevive a la recarga de la lista (la tarjeta desaparece al decidirse) hasta que Jose lo cierra.
  const [hechos, setHechos] = useState<Hecho[]>([]);
  const alTerminar = (h: Hecho) => setHechos((xs) => [h, ...xs.filter((x) => x.id !== h.id)]);

  return (
    <section className="pagina">
      <header className="cabecera">
        <div>
          <h1>Por aprobar</h1>
          <p className="tenue">
            {datos ? (lista.length ? `${plural(lista.length, "solicitud", "solicitudes")} de los agentes` : "Nada pendiente") : "Lo que los agentes dejaron listo para tu «sí»"}
          </p>
        </div>
      </header>
      {hechos.map((h) => (
        <div key={h.id} className={h.clase} role="status">
          <p className="sin-margen"><b>{h.queHace}</b> · <Liga a={`/eventos/${h.eventoId}`}>{h.evento}</Liga></p>
          <p className="sin-margen">{h.texto}</p>
          <button className="btn-texto" onClick={() => setHechos((xs) => xs.filter((x) => x.id !== h.id))}>Cerrar</button>
        </div>
      ))}
      {pendientes.carga.tipo === "ok" && <Desactualizado leidoEn={pendientes.carga.leidoEn} actualizar={pendientes.leer} />}
      <EstadoVista carga={pendientes.carga} reintentar={pendientes.leer} />
      {datos && !lista.length && (
        <div className="estado vacio">
          <p>No hay nada por aprobar. Cuando un agente prepare un intento, una captura o una tanda, aparecerá aquí y nada se hará sin tu «Aprobar».</p>
        </div>
      )}
      {lista.length > 0 && (
        <div className="tarjeta lista-eventos lista-solicitudes">
          {lista.map((s) => <Tarjeta key={s.id} s={s} alCambiar={recargar} alTerminar={alTerminar} />)}
        </div>
      )}
      {datos?.hayMas && <p className="nota">Hay más solicitudes de las que caben aquí. Atiende estas y la lista se completa sola.</p>}
      {rol !== "admin" && lista.length > 0 && <p className="nota">Solo el propietario aprueba o descarta.</p>}
      <p className="nota">
        Al revisar, la acción se vuelve a preparar en tu sesión: ves lo que pasaría hoy, no lo que vio el agente. Si ya no coincide, la solicitud vence.{" "}
        <button className="btn-texto" onClick={() => setVerDecididas((v) => !v)}>{verDecididas ? "Ocultar las ya decididas" : "Ver las ya decididas"}</button>
      </p>
      {verDecididas && (
        <>
          <EstadoVista carga={decididas.carga} reintentar={decididas.leer} />
          {decididas.carga.tipo === "ok" && (
            decididas.carga.datos.solicitudes.length
              ? <div className="tarjeta lista-eventos lista-solicitudes">{decididas.carga.datos.solicitudes.map((s) => <Tarjeta key={s.id} s={s} alCambiar={recargar} alTerminar={alTerminar} />)}</div>
              : <div className="estado">Todavía no hay solicitudes decididas.</div>
          )}
        </>
      )}
    </section>
  );
}
