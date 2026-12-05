// Matriz permanente de recorridos (revisión general 4-dic-2026, paquete R1).
// Recorre el ciclo de vida del evento en el Rateware simulado, con cada
// combinación de rutas × respuestas de los carriers × decisión × reloj (antes,
// el día y después del plazo) × rol, y archivar/restaurar en cada momento. En
// cada punto cruza lo que dice la página del evento, lo que dice la lista
// (Hoy/Eventos) y lo que el servidor deja hacer. Datos [Sintético].
import { describe, expect, it } from "vitest";
import { ErrorApi, MesaApi, transporteSimulado } from "../src/cliente/api";
import { operacionAdjudicacion } from "../src/dominio/operacion";
import {
  ACCION_ARCHIVADO,
  ACCION_CAMBIAR_PLAZO,
  ACCION_PONER_PLAZO,
  ACCION_PUBLICAR_DE_NUEVO,
  ACCION_SIN_OFERTAS,
  ACCION_HOY_SIN_OFERTAS,
  ACCION_TODOS_DECLINARON,
  candadosAdjudicacion,
  plazoParaPublicar,
  propuestaPrimarios,
  puedeAdjudicar,
  recorrido,
  versionVigente,
  type Contexto
} from "../src/dominio/recorrido";
import { bloqueoArchivar, bloqueoDesierta } from "../src/dominio/acciones-mesa";
import type { Detalle, EntregaLocal, Rol } from "../src/dominio/tipos";
import { ACCION_CIERRA_HOY, botonFila, grupoDe, quePasa, siguiente as siguienteFila } from "../src/ui/eventosVista";
import { crearSimulado } from "../src/simulado/semilla";
import type { RatewareSimulado } from "../src/simulado/rateware";

const diaSiguiente = (dia: string) => {
  const f = new Date(`${dia}T12:00:00Z`);
  f.setUTCDate(f.getUTCDate() + 1);
  return f.toISOString().slice(0, 10);
};
const SIN_ENTREGA: EntregaLocal = { estado: "sin_preparar", operationId: null, error: null };
const ANTES = "2026-12-01", PLAZO = "2026-12-10", DESPUES = "2026-12-11";
const ROLES: [string, Rol][] = [["admin", "admin"], ["operador", "operator"], ["consulta", "viewer"]];

type Respuesta = "todas" | "parcial" | "ninguna" | "declinan" | "mixta" | "una_ruta";
type Decision = "primario" | "primario_respaldo" | "una_desierta" | "todas_desiertas" | "a_medias";
type Revisados = "todos" | "algunos" | "ninguno";
interface Banderas { rutas: 1 | 2; carriers: 0 | 3; revisados: Revisados; respuesta: Respuesta; decision: Decision }
interface Estado { sim: RatewareSimulado; id: string; api: Record<string, MesaApi>; vend: Record<string, { id: string }>; lanes: any[] }

const PASOS = ["crear", "rutas", "carriers", "revisar", "publicar", "borradores", "invitar", "responder", "cerrar", "decidir", "entregar", "generar_avisos", "enviar_avisos", "archivar"] as const;
type NombrePaso = (typeof PASOS)[number];

const part = (d: Detalle) => d.rutas.flatMap((r) => r.participaciones);

async function adjudicarP(api: MesaApi, d: Detalle, pid: string, rol: "primario" | "respaldo") {
  const p = part(d).find((x) => x.id === pid)!;
  return api.adjudicar({ eventId: d.evento.id, participacionId: pid, versionVista: p.actualizadaEn!, rol, motivo: "[Sintético] mejor all-in", operationId: operacionAdjudicacion(d.evento.id, pid, rol, versionVigente(p)!.huella), confirmaSinVigencia: true });
}

const pasos: Record<NombrePaso, (s: Estado, b: Banderas) => Promise<void>> = {
  async crear(s) {
    const { row } = await s.api.operador.crearEvento({ name: "[Sintético] Evento de revisión", customer: "[Sintético] Shipper", due_date: PLAZO });
    s.id = row.id;
  },
  async rutas(s, b) {
    const filas = [{ origin_city: "Monterrey", destination_city: "Dallas", equipment: "Dry Van", target_rate: 1700, currency: "USD" }, { origin_city: "Saltillo", destination_city: "Laredo", equipment: "Dry Van", target_rate: 1100, currency: "USD" }].slice(0, b.rutas);
    s.lanes = (await s.api.operador.importarRutas(s.id, filas)).rows;
  },
  async carriers(s, b) {
    if (!b.carriers) throw new Error("FIN: sin carriers");
    for (const l of s.lanes) await s.api.operador.preseleccionar(l.id, [s.vend.A.id, s.vend.B.id, s.vend.C.id]);
  },
  async revisar(s, b) {
    const quienes = b.revisados === "todos" ? ["A", "B", "C"] : b.revisados === "algunos" ? ["A", "B"] : [];
    for (const k of quienes) s.sim.revisar(s.id, s.vend[k].id);
  },
  async publicar(s) { await s.api.operador.publicar(s.id); },
  async borradores(s, b) {
    const quienes = b.revisados === "todos" ? ["A", "B", "C"] : b.revisados === "algunos" ? ["A", "B"] : [];
    if (!quienes.length) throw new Error("FIN: nadie revisado");
    await s.api.operador.prepararInvitaciones(s.id, quienes.map((k) => s.vend[k].id));
  },
  async invitar(s) {
    const d = await s.api.admin.detalle(s.id);
    await s.api.admin.enviarAvisos(s.id, d.avisos.filter((a) => a.tipo === "invitacion" && a.estado !== "aceptado"));
  },
  async responder(s, b) {
    const d = await s.api.admin.detalle(s.id);
    const oferta = (pid: string, tarifa: number) => s.api.admin.enviarOferta(s.sim.tokenDe(pid), { bid_rate: tarifa, currency: "USD", bid_currency: "USD", commercial_model: "fee_plus", weekly_capacity: 3, transit_days: 2, valid_through: "2027-01-31" });
    for (const [i, r] of d.rutas.entries()) {
      const invitados = new Set(part(d).filter((p) => p.estado !== "preseleccionada").map((p) => p.carrierId));
      const de = (k: string) => r.participaciones.find((p) => p.carrierId === s.vend[k].id && invitados.has(p.carrierId));
      const [a, bb, c] = [de("A"), de("B"), de("C")];
      if (b.respuesta === "todas") { for (const [n, p] of [a, bb, c].entries()) if (p) await oferta(p.id, 1700 + n * 40); }
      if (b.respuesta === "parcial" && a) await oferta(a.id, 1700);
      if (b.respuesta === "una_ruta" && a && i === 0) await oferta(a.id, 1700);
      if (b.respuesta === "declinan") for (const p of [a, bb, c]) if (p) await s.api.admin.declinar(s.sim.tokenDe(p.id));
      if (b.respuesta === "mixta") { if (a) await oferta(a.id, 1700); if (bb) await s.api.admin.declinar(s.sim.tokenDe(bb.id)); }
    }
  },
  async cerrar(s) { await s.api.admin.cerrarAOfertas(s.id); },
  async decidir(s, b) {
    let d = await s.api.admin.detalle(s.id);
    const conOferta = (i: number) => d.rutas[i].participaciones.filter((p) => versionVigente(p)).sort((x, y) => versionVigente(x)!.tarifaAllIn! - versionVigente(y)!.tarifaAllIn!);
    for (const [i, r] of d.rutas.entries()) {
      const desierta = b.decision === "todas_desiertas" || (b.decision === "una_desierta" && i === d.rutas.length - 1 && d.rutas.length > 1);
      if (b.decision === "a_medias" && i > 0) continue;
      if (desierta) { await s.api.admin.declararDesiertas(s.id, [r.id], "[Sintético] sin cobertura"); continue; }
      const ps = conOferta(i);
      if (!ps.length) { await s.api.admin.declararDesiertas(s.id, [r.id], "[Sintético] sin ofertas en la ruta"); continue; }
      await adjudicarP(s.api.admin, d, ps[0].id, "primario");
      if (b.decision === "primario_respaldo" && ps[1]) { d = await s.api.admin.detalle(s.id); await adjudicarP(s.api.admin, d, ps[1].id, "respaldo"); }
      d = await s.api.admin.detalle(s.id);
    }
  },
  async entregar(s) {
    const d = await s.api.admin.detalle(s.id);
    const prep = s.api.admin.prepararEntrega(d);
    if (prep.estado !== "preparada") throw new Error(`FIN: entrega no preparada · ${prep.error}`);
    const r = await s.api.admin.confirmarEntrega(s.id, prep.operationId!);
    if (r.entrega.estado !== "confirmada") throw new Error(`FIN: entrega ${r.entrega.estado} · ${r.entrega.error}`);
  },
  async generar_avisos(s) { await s.api.admin.generarAvisosAdjudicacion(s.id); },
  async enviar_avisos(s) {
    const d = await s.api.admin.detalle(s.id);
    const av = d.avisos.filter((a) => a.tipo === "adjudicacion" && a.estado !== "aceptado");
    if (!av.length) throw new Error("FIN: sin avisos de adjudicación por enviar");
    await s.api.admin.enviarAvisos(s.id, av);
  },
  async archivar(s) { await s.api.admin.archivar(s.id); }
};

async function construir(b: Banderas, hasta: number, hoy = ANTES): Promise<{ s: Estado; fin: string | null; ultimo: number }> {
  const { sim, carriers } = crearSimulado();
  let t = Date.parse("2026-12-01T15:00:00.000Z");
  sim.ahora = () => new Date((t += 1000)).toISOString();
  sim.hoy = () => ANTES;
  const api: Record<string, MesaApi> = {};
  for (const [clave] of ROLES) api[clave] = new MesaApi(transporteSimulado(sim, () => clave), () => sim.hoy());
  const s: Estado = { sim, id: "", api, vend: carriers as any, lanes: [] };
  let fin: string | null = null, ultimo = -1;
  for (let i = 0; i <= hasta; i++) {
    try { await pasos[PASOS[i]](s, b); ultimo = i; }
    catch (e) { fin = `${PASOS[i]}: ${e instanceof ErrorApi ? `${e.status} ${e.code} ${e.message}` : (e as Error).message}`; break; }
  }
  sim.hoy = () => hoy;
  return { s, fin, ultimo };
}

// Lo que haría la persona al seguir el «siguiente paso» de la página, con su rol.
async function intentar(s: Estado, clave: string, rolClave: string, d: Detalle, r: ReturnType<typeof recorrido>, ctx: Contexto): Promise<string | null> {
  const api = s.api[rolClave];
  try {
    // Acciones que la página resuelve fuera del paso (R1): plazo, publicar de nuevo, archivar.
    if (r.siguiente.accion === ACCION_CAMBIAR_PLAZO || r.siguiente.accion === ACCION_PONER_PLAZO) {
      const actual = d.evento.plazo ? d.evento.plazo.slice(0, 10) : null;
      await api.cambiarPlazo(s.id, diaSiguiente(actual && actual > ctx.hoy ? actual : ctx.hoy), actual);
      return null;
    }
    if (r.siguiente.accion === ACCION_PUBLICAR_DE_NUEVO) { await api.publicar(s.id); return null; }
    if (r.siguiente.accion === ACCION_TODOS_DECLINARON) { await api.archivar(s.id); return null; }
    // Solo lectura: «Cierra hoy sin ofertas» abre Seguimiento y Respuestas por correo;
    // insistir manda correo y tiene sus propias pruebas. Cualquier otro paso sin caso falla.
    if (r.siguiente.accion === ACCION_HOY_SIN_OFERTAS) return null;
    switch (r.siguiente.clave) {
      case "evento": await api.importarRutas(s.id, [{ origin_city: "Monterrey", destination_city: "Dallas", equipment: "Dry Van" }]); return null;
      case "carriers": await api.preseleccionar(d.rutas[0].id, [s.vend.A.id]); return null;
      case "invitacion": {
        if (/^Revisar/.test(r.siguiente.accion) || /revisa los contactos/.test(r.siguiente.accion)) {
          const p = part(d).find((x) => x.estado === "preseleccionada")!;
          await api.marcarRevisado(s.id, { carrierId: p.carrierId, carrier: p.carrier, correo: p.correo ?? "prueba@example.test" });
          return null;
        }
        if (d.evento.estado === "borrador") await api.publicar(s.id);
        const rev = d.revisiones ? Object.keys(d.revisiones) : [];
        const ids = [...new Set(part(d).filter((p) => p.estado === "preseleccionada").map((p) => p.carrierId))].filter((id) => !d.revisiones || rev.includes(id));
        await api.prepararInvitaciones(s.id, ids);
        const d2 = await api.detalle(s.id);
        const av = d2.avisos.filter((a) => a.tipo === "invitacion" && a.estado !== "aceptado");
        if (!av.length) return "no quedó ningún borrador de invitación por enviar";
        await api.enviarAvisos(s.id, av);
        return null;
      }
      case "cierre": await api.cerrarAOfertas(s.id); return null;
      case "adjudicar": {
        if (r.siguiente.accion === ACCION_SIN_OFERTAS) { await api.archivar(s.id); return null; }
        const prop = propuestaPrimarios(d, ctx)[0];
        if (!prop) return "no hay ruta sin decidir que proponer";
        let p = prop.p;
        if (!p && prop.motivo === "sin ofertas") {
          const bl = bloqueoDesierta(d, prop.ruta);
          if (bl) return `ruta sin ofertas y no se puede declarar desierta: ${bl}`;
          await api.declararDesiertas(s.id, [prop.ruta.id], "[Sintético] sin candidato");
          return null;
        }
        if (!p) p = prop.ruta.participaciones.filter((x) => versionVigente(x) && !x.rol).sort((a, b) => versionVigente(a)!.tarifaAllIn - versionVigente(b)!.tarifaAllIn)[0];
        const cand = candadosAdjudicacion(d, prop.ruta, p, ctx, "primario");
        if (!puedeAdjudicar(cand, true)) return `candados cerrados: ${cand.filter((c) => !c.ok).map((c) => `${c.regla}: ${c.texto}`).join(" / ")}`;
        await adjudicarP(api, d, p.id, "primario");
        return null;
      }
      case "entrega": {
        const prep = api.prepararEntrega(d);
        if (prep.estado !== "preparada") return `entrega no se prepara: ${prep.error}`;
        const x = await api.confirmarEntrega(s.id, prep.operationId!);
        return x.entrega.estado === "confirmada" ? null : `entrega ${x.entrega.estado}: ${x.entrega.error}`;
      }
      case "aviso": {
        await api.generarAvisosAdjudicacion(s.id);
        const d2 = await api.detalle(s.id);
        const av = d2.avisos.filter((a) => a.tipo === "adjudicacion" && a.estado !== "aceptado");
        if (!av.length) return "no hay avisos de adjudicación por enviar";
        await api.enviarAvisos(s.id, av);
        return null;
      }
      default: return `PASO SIN EJERCICIO ${String(r.siguiente.clave)} (${r.siguiente.accion})`;
    }
  } catch (e) {
    return e instanceof ErrorApi ? `${e.status} ${e.code}: ${e.message}` : `EXCEPCIÓN ${(e as Error).message}`;
  }
}
// Dos textos de la misma acción que la lista y la página escriben distinto: la
// lista no sabe si ya hay rutas adjudicadas ni cuántas ofertas dicen «revisa N».
const equivalente = (accion: string) =>
  /^Cierra hoy: revisa \d+ ofertas?$/.test(accion) ? ACCION_CIERRA_HOY
  : ["Adjudicar", "Entregar a Rateware"].includes(accion) ? "Adjudicar y entregar"
  : accion;
const MALOS = /undefined|NaN|\bnull\b|Invalid Date|\[object|—\s*→\s*—/;
const fecha = (iso: string | null) => (iso ? iso.slice(0, 10) : "sin fecha");
const error = (e: unknown) => (e instanceof ErrorApi ? `${e.status} ${e.code} ${e.message}` : String((e as Error)?.stack ?? e).slice(0, 400));

type Fila = { donde: string; problemas: string[] };
// Las cinco etapas de la página del evento (src/ui/Mesa.tsx).
const ETAPA: Record<string, string> = { necesidad: "evento", evento: "evento", carriers: "carriers", invitacion: "carriers", ofertas: "ofertas", comparar: "ofertas", cierre: "ofertas", adjudicar: "ofertas", entrega: "entrega", loads: "entrega", aviso: "aviso" };

// Lo que la página dice y lo que pasa al seguirla, en un punto del recorrido.
async function revisarPunto(s: Estado, clave: string, rol: Rol, hoy: string, fresco: () => Promise<Estado>): Promise<string[]> {
  const problemas: string[] = [];
  const e = (await s.api[clave].eventos()).find((x) => x.id === s.id);
  const d = await s.api[clave].detalle(s.id);
  const ctx: Contexto = { rol, hoy, entrega: SIN_ENTREGA };
  const r = recorrido(d, ctx);
  const estado = d.evento.estado;
  const actuales = r.pasos.filter((p) => p.estado === "actual").map((p) => p.clave);
  // Varios pasos de la misma etapa pueden estar en curso (esperar, comparar y
  // cerrar); dos etapas a la vez no (A2: el riel marcaba dos).
  const etapas = [...new Set(actuales.map((c) => ETAPA[c]))];
  const textos = [r.siguiente.accion, r.siguiente.porque, ...r.pasos.map((p) => p.detalle), e && quePasa(e, fecha, hoy), e && botonFila(e, hoy)].filter(Boolean).join(" | ");
  if (MALOS.test(textos)) problemas.push(`texto roto: ${textos}`);
  if (etapas.length > 1) problemas.push(`dos etapas actuales: ${actuales.join(", ")}`);
  // A2: cerrado a ofertas ya no pide rutas, carriers ni invitaciones.
  if (["cerrado", "adjudicado", "archivado"].includes(estado) && r.actual && ["evento", "carriers", "invitacion"].includes(r.actual.clave))
    problemas.push(`${estado} con «${r.actual.clave}» como paso actual`);
  // A4: un evento abierto nunca dice «Recorrido completo».
  if (estado === "abierto" && !r.actual && !r.siguiente.urgente) problemas.push(`abierto sin paso actual: «${r.siguiente.accion}»`);
  // A4 y B6: archivado lo dice la página y la lista lo pone en «Archivados».
  if (estado === "archivado") {
    if (r.siguiente.accion !== ACCION_ARCHIVADO) problemas.push(`archivado dice «${r.siguiente.accion}»`);
    if (e && grupoDe(e, hoy, rol === "admin") !== "archivados") problemas.push(`archivado en el grupo ${grupoDe(e, hoy, rol === "admin")}`);
  }
  // A1 y C1: un borrador listo para publicar con el plazo vencido pide moverlo primero.
  if (estado === "borrador" && r.actual?.clave === "invitacion" && plazoParaPublicar(d.evento.plazo, hoy) && ![ACCION_CAMBIAR_PLAZO, ACCION_PONER_PLAZO].includes(r.siguiente.accion))
    problemas.push(`borrador con plazo ${d.evento.plazo} y hoy ${hoy} dice «${r.siguiente.accion}»`);
  // La lista y la página coinciden en «Archivar el evento» (A2, B4).
  if (e && r.siguiente.accion === ACCION_SIN_OFERTAS && siguienteFila(e, hoy).accion !== ACCION_SIN_OFERTAS)
    problemas.push(`la página dice «${ACCION_SIN_OFERTAS}» y la lista «${siguienteFila(e, hoy).accion}»`);
  // R2: la lista, con los campos nuevos del listado, dice lo mismo que la página.
  if (e && estado !== "archivado") {
    const l = siguienteFila(e, hoy);
    const pagina = equivalente(r.siguiente.accion);
    if (equivalente(l.accion) !== pagina || (l.quien === "—" ? "Nadie" : l.quien) !== r.siguiente.quien)
      problemas.push(`la página dice «${r.siguiente.accion}» (${r.siguiente.quien}) y la lista «${l.accion}» (${l.quien})`);
  }
  // Lo que la página ofrece como «te toca», el servidor lo acepta (estado propio por rol).
  if (r.siguiente.teToca) {
    const f = await fresco();
    const d2 = await f.api[clave].detalle(f.id);
    const motivo = await intentar(f, r.siguiente.clave ?? "", clave, d2, recorrido(d2, ctx), ctx);
    if (motivo) problemas.push(`«${r.siguiente.accion}» falla: ${motivo}`);
  }
  return problemas;
}

function combinaciones(): Banderas[] {
  const combos: Banderas[] = [];
  for (const rutas of [1, 2] as const)
    for (const respuesta of ["todas", "parcial", "ninguna", "declinan", "mixta", "una_ruta"] as Respuesta[])
      for (const decision of ["primario", "primario_respaldo", "una_desierta", "todas_desiertas", "a_medias"] as Decision[]) {
        if (rutas === 1 && (respuesta === "una_ruta" || decision === "una_desierta" || decision === "a_medias")) continue;
        combos.push({ rutas, carriers: 3, revisados: "todos", respuesta, decision });
      }
  combos.push({ rutas: 1, carriers: 0, revisados: "todos", respuesta: "todas", decision: "primario" });
  combos.push({ rutas: 2, carriers: 3, revisados: "algunos", respuesta: "todas", decision: "primario" });
  combos.push({ rutas: 2, carriers: 3, revisados: "ninguno", respuesta: "todas", decision: "primario" });
  return combos;
}

const informe = (filas: Fila[]) => filas.filter((f) => f.problemas.length).slice(0, 25).map((f) => `${f.donde}: ${f.problemas.join(" / ")}`);

describe("matriz de recorridos (R1, revisión general 4-dic)", () => {
  it("en cada combinación, la página no tiene callejones y lo que ofrece el servidor lo acepta", async () => {
    const filas: Fila[] = [];
    const vistos = new Set<string>();
    let puntos = 0;
    for (const b of combinaciones()) {
      for (let hasta = 0; hasta < PASOS.length; hasta++) {
        // Antes de «responder» no importan respuesta ni decisión: una vez por (rutas, carriers, revisados).
        const firma = hasta < 7 ? JSON.stringify([b.rutas, b.carriers, b.revisados, hasta]) : hasta < 9 ? JSON.stringify([b.rutas, b.carriers, b.revisados, b.respuesta, hasta]) : JSON.stringify([b, hasta]);
        if (vistos.has(firma)) continue;
        vistos.add(firma);
        const relojes = hasta < 8 ? [ANTES, PLAZO, DESPUES] : [ANTES];
        let corta = false;
        for (const hoy of relojes) {
          const base = await construir(b, hasta, hoy);
          if (base.ultimo < hasta) { corta = true; break; }
          for (const [clave, rol] of ROLES) {
            const donde = `${JSON.stringify(b)} · ${PASOS[hasta]} · ${hoy} · ${clave}`;
            puntos++;
            try {
              filas.push({ donde, problemas: await revisarPunto(base.s, clave, rol, hoy, async () => (await construir(b, hasta, hoy)).s) });
            } catch (e) {
              filas.push({ donde, problemas: [`excepción: ${error(e)}`] });
            }
          }
        }
        if (corta) break;
      }
    }
    expect(puntos).toBeGreaterThan(500);
    expect(informe(filas)).toEqual([]);
  }, 600_000);

  it("archivar y restaurar en cada momento: «Archivar» solo donde el servidor lo acepta (A5) y el restaurado pide publicar de nuevo (D3)", async () => {
    const filas: Fila[] = [];
    // Además de la base, cada decisión al llegar a «decidir» (rutas desiertas incluidas).
    const casos: [Banderas, number][] = [];
    const base: Banderas = { rutas: 2, carriers: 3, revisados: "todos", respuesta: "parcial", decision: "primario" };
    for (const hasta of [0, 1, 2, 4, 6, 7, 8, 9, 10]) casos.push([base, hasta]);
    for (const decision of ["primario_respaldo", "una_desierta", "todas_desiertas", "a_medias"] as Decision[])
      for (const respuesta of ["todas", "parcial", "una_ruta"] as Respuesta[]) casos.push([{ ...base, respuesta, decision }, 9]);
    for (const [b0, hasta] of casos) {
      for (const variante of ["archivado", "restaurado"] as const) {
        const { s } = await construir(b0, hasta, ANTES);
        const antes = await s.api.admin.detalle(s.id);
        const bloqueo = bloqueoArchivar(antes);
        let archivo: string | null = null;
        try { await s.api.admin.archivar(s.id); } catch (e) { archivo = error(e); }
        const donde = `${variante}@${PASOS[hasta]} ${b0.respuesta}/${b0.decision}`;
        if (bloqueo && !archivo) { filas.push({ donde, problemas: [`la página no ofrece archivar («${bloqueo}») y el servidor sí archivó`] }); continue; }
        if (!bloqueo && archivo) { filas.push({ donde, problemas: [`la página ofrece archivar y el servidor responde ${archivo}`] }); continue; }
        if (archivo) continue;
        if (variante === "restaurado") await s.api.admin.restaurar(s.id);
        for (const [clave, rol] of ROLES) {
          try {
            const problemas = await revisarPunto(s, clave, rol, ANTES, async () => {
              const f = (await construir(b0, hasta, ANTES)).s;
              await f.api.admin.archivar(f.id);
              if (variante === "restaurado") await f.api.admin.restaurar(f.id);
              return f;
            });
            const d = await s.api[clave].detalle(s.id);
            const r = recorrido(d, { rol, hoy: ANTES, entrega: SIN_ENTREGA });
            const invitadas = d.rutas.flatMap((x) => x.participaciones).filter((p) => p.estado !== "preseleccionada").length;
            // Con el plazo vigente; si ya pasó (cerrar lo mueve a ayer), primero «Cambiar el plazo» (A1).
            if (variante === "restaurado" && invitadas > 0 && r.actual?.clave === "invitacion" && !plazoParaPublicar(d.evento.plazo, ANTES) && r.siguiente.accion !== ACCION_PUBLICAR_DE_NUEVO)
              problemas.push(`restaurado con invitaciones dice «${r.siguiente.accion}»`);
            filas.push({ donde: `${donde} · ${clave}`, problemas });
          } catch (e) {
            filas.push({ donde: `${donde} · ${clave}`, problemas: [`excepción: ${error(e)}`] });
          }
        }
      }
    }
    expect(informe(filas)).toEqual([]);
  }, 600_000);
});
