import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ErrorApi, type DecisionAdjudicacion } from "../cliente/api";
import { UUID_RATEWARE } from "../dominio/operacion";
import { candadosAdjudicacion, puedeAdjudicar, type Contexto } from "../dominio/recorrido";
import type { Detalle } from "../dominio/tipos";
import { Confirmar } from "./comun";
import { useSesion } from "./sesion";

type Accion = (f: () => Promise<unknown>, mensaje: string) => Promise<void>;
const Adjudicacion = createContext<{
  pendiente: boolean;
  enviar: (decision: DecisionAdjudicacion) => Promise<void>;
} | null>(null);

export const useAdjudicacion = () => useContext(Adjudicacion)!;

function recuperar(clave: string, evento: string): DecisionAdjudicacion | null {
  try {
    const a = JSON.parse(sessionStorage.getItem(clave) || "null");
    if (a?.eventId === evento && typeof a.participacionId === "string" && a.participacionId &&
        (a.rol === "primario" || a.rol === "respaldo") && typeof a.motivo === "string" && a.motivo.trim() &&
        UUID_RATEWARE.test(a.operationId) && typeof a.confirmaSinVigencia === "boolean" &&
        typeof a.versionVista === "string" && Number.isFinite(Date.parse(a.versionVista))) return a;
  } catch { /* El guardado antes de escribir detecta si el navegador bloquea este almacenamiento. */ }
  return null;
}

/** Una operación por evento y pestaña. El lote guarda cada decisión antes de enviarla. */
export function AdjudicacionesEvento({ d, ctx, accion, actualizar, clave, children }: {
  d: Detalle; ctx: Contexto; accion: Accion; actualizar: () => Promise<boolean>; clave: string; children: ReactNode;
}) {
  const s = useSesion();
  const [pendiente, mostrar] = useState(() => recuperar(clave, d.evento.id));
  const [enviado, setEnviado] = useState(false);
  const [consulta, setConsulta] = useState<"inicial" | "consultando" | "ausente" | "confirmada" | "incierta" | "actualizando" | "desactualizada">("inicial");
  const [errorConsulta, setErrorConsulta] = useState("");
  const intento = useRef(pendiente);
  const activo = useRef(false);
  const enVuelo = useRef(false);
  useLayoutEffect(() => {
    activo.current = s.listo && s.rolLeido && s.rol === "admin";
    return () => { activo.current = false; };
  }, [s.listo, s.rolLeido, s.rol]);

  function terminar(a: DecisionAdjudicacion) {
    // Un resultado tardío de una pantalla anterior solo puede cerrar su propio intento.
    if (recuperar(clave, a.eventId)?.operationId === a.operationId) sessionStorage.removeItem(clave);
    if (intento.current?.operationId !== a.operationId) return;
    intento.current = null;
    if (activo.current) mostrar(null);
  }

  async function enviar(a: DecisionAdjudicacion, reintento = false) {
    if (!activo.current || a.eventId !== d.evento.id) throw new Error("Vuelve a abrir el evento con tu sesión de Administrador.");
    if (enVuelo.current || (intento.current && (!reintento || intento.current !== a)))
      throw new Error("Resuelve la adjudicación pendiente antes de confirmar otra.");
    try {
      sessionStorage.setItem(clave, JSON.stringify(a));
    } catch {
      throw new Error("Habilita el almacenamiento de esta pestaña para poder recuperar la adjudicación si se pierde la respuesta.");
    }
    intento.current = a;
    mostrar(a);
    setConsulta("inicial");
    enVuelo.current = true;
    setEnviado(true);
    try {
      await s.api.adjudicar(a);
      terminar(a);
    } catch (e) {
      if (!reintento && e instanceof ErrorApi && !e.incierta && e.status < 500) terminar(a);
      throw e;
    } finally {
      enVuelo.current = false;
      if (activo.current) setEnviado(false);
    }
  }

  async function consultar(a: DecisionAdjudicacion) {
    if (!activo.current || enVuelo.current || intento.current !== a) return;
    enVuelo.current = true;
    setConsulta("consultando");
    try {
      const existe = consulta === "desactualizada" || await s.api.consultarReciboAdjudicacion(a);
      if (!activo.current || intento.current !== a) return;
      if (!existe) {
        setConsulta("ausente");
        return;
      }
      setConsulta("actualizando");
      const actualizada = await actualizar();
      if (!activo.current || intento.current !== a) return;
      if (actualizada) terminar(a);
      setConsulta(actualizada ? "confirmada" : "desactualizada");
    } catch (e) {
      if (activo.current && intento.current === a) {
        setErrorConsulta(e instanceof ErrorApi && e.status === 409
          ? "El recibo no acredita el contenido exacto de este intento."
          : "No se pudo comprobar el recibo en Rateware. Puedes volver a consultarlo.");
        setConsulta("incierta");
      }
    } finally {
      enVuelo.current = false;
    }
  }

  const ruta = pendiente && d.rutas.find(r => r.participaciones.some(p => p.id === pendiente.participacionId));
  const p = ruta && ruta.participaciones.find(p => p.id === pendiente!.participacionId);
  const vigente = pendiente && p?.actualizadaEn === pendiente.versionVista;
  const puedeReintentar = pendiente && ruta && p && vigente &&
    puedeAdjudicar(candadosAdjudicacion(d, ruta, p, ctx, pendiente.rol), pendiente.confirmaSinVigencia);
  if (pendiente && (consulta === "actualizando" || consulta === "desactualizada")) {
    return <section className="aviso-caja" aria-label="Adjudicación pendiente de confirmar">
      <p role="status">Rateware confirmó el recibo. {consulta === "actualizando" ? "Actualizando el detalle del evento…" : "Falta actualizar el detalle del evento para continuar."}</p>
      {consulta === "desactualizada" && <button className="btn-secundario" onClick={() => consultar(pendiente)}>Actualizar el detalle del evento</button>}
    </section>;
  }
  return (
    <Adjudicacion.Provider value={{ pendiente: Boolean(pendiente), enviar }}>
      {consulta === "confirmada" && <p className="estado estado-ok" role="status">Rateware confirmó el recibo de la operación original.</p>}
      {pendiente && !enviado && s.listo && s.rolLeido && s.rol === "admin" && (
        <section className="aviso-caja" aria-label="Adjudicación pendiente de confirmar">
          <h3>Adjudicación pendiente de confirmar</h3>
          <p>{p?.carrier ?? "Participación"} · {pendiente.rol} · {pendiente.motivo}. Falta el recibo de esta operación.</p>
          <button className="btn-secundario" disabled={consulta === "consultando"} onClick={() => consultar(pendiente)}>
            {consulta === "consultando" ? "Consultando recibo…" : "Consultar recibo en Rateware"}
          </button>
          {consulta === "ausente" && <p role="status">Rateware aún no tiene un recibo para esta operación.</p>}
          {consulta === "incierta" && <p role="alert">{errorConsulta}</p>}
          {consulta === "ausente" && puedeReintentar && <Confirmar
            etiqueta="Reintentar la operación original"
            firma={pendiente.operationId}
            advertencia="Se enviarán la misma decisión y la versión que confirmaste. Si ya se guardó, Rateware devolverá su recibo."
            onConfirmar={() => accion(() => enviar(pendiente, true), "Rateware confirmó la operación original.")}
          />}
          {!puedeReintentar && <p>El estado de la oferta cambió. Revisa la participación antes de tomar otra decisión.</p>}
          <Confirmar etiqueta="Cerrar seguimiento del intento" clase="btn-texto" deshabilitado={consulta === "consultando"}
            advertencia="Se quitará el intento de esta pestaña. Revisa la adjudicación actual antes de confirmar otra decisión."
            onConfirmar={() => terminar(pendiente)} />
        </section>
      )}
      {children}
    </Adjudicacion.Provider>
  );
}
