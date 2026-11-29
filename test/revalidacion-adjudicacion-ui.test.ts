import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MesaApi } from "../src/cliente/api";
import { detalle } from "../src/cliente/mapear";
import { operacionAdjudicacion } from "../src/dominio/operacion";
import { versionVigente } from "../src/dominio/recorrido";
import { LECTURAS } from "../src/servidor/proxy";
import { Mesa } from "../src/ui/Mesa";

const sesion = vi.hoisted(() => ({
  api: null as MesaApi | null, modo: "simulado", rol: "admin", rolLeido: true, listo: true, identidad: "equipo-sintetico"
}));
vi.mock("../src/ui/sesion", () => ({ useSesion: () => sesion, NOMBRE_ROL: {}, USUARIOS_SIMULADOS: [] }));

const version = "2026-01-02T11:00:00.123456Z";
const respuestas: Record<string, unknown>[] = [];
const consultasRecibo: Record<string, unknown>[] = [];
let root: Root;
let elemento: HTMLElement;

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="app"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const datos = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => datos.set(k, v),
    removeItem: (k: string) => datos.delete(k)
  });
  elemento = document.getElementById("app")!;
  root = createRoot(elemento);
  respuestas.length = 0;
  consultasRecibo.length = 0;
  sesion.rol = "admin";
  sesion.identidad = "equipo-sintetico";
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

async function abrir(conRespaldo: boolean, { versionVista = version, enLote = false, decisionSinFecha, incierta = false, archivada, posterior, recibo = "ausente", tarifa = 1500, monedaAcreditada = "MXN" }: {
  versionVista?: string | null; enLote?: boolean; decisionSinFecha?: string; incierta?: boolean; archivada?: number; tarifa?: number; monedaAcreditada?: string | null;
  posterior?: "entregado" | "vencida" | "bloqueado"; recibo?: "presente" | "ausente" | "antiguo" | "incompleto" | "sinVersion" | "sinVigencia";
} = {}) {
  const roles = conRespaldo ? ["primary", "backup"] : ["primary"];
  const invitations = roles.map((rol, i) => ({
    id: "p" + i, vendor_id: "v" + i, vendors: { vendor_name: "Carrier " + i, status: posterior === "bloqueado" ? "blocked" : "active" },
    award_role: rol, award_reason: "Decisión anterior", awarded_at: "2026-01-02T10:00:00Z",
    updated_at: versionVista, responded_at: decisionSinFecha ? null : "2026-01-01T09:00:00Z", invitation_status: i === archivada ? "archived" : "quoted",
    award_evidence_operation_id: decisionSinFecha,
    bid_rate: tarifa + 100 * i, currency: "MXN", bid_currency: monedaAcreditada, commercial_model: "brokerage", valid_through: posterior === "vencida" ? "2025-01-01" : "2099-01-01",
    rateware_closeout_at: posterior === "entregado" ? "2026-01-03T12:00:00Z" : null
  }));
  const ruta = { id: "ruta", lane_number: 1, origin_city: "A", destination_city: "B", currency: "MXN", invitations };
  const rutas = enLote ? [1, 2].map(n => ({
    ...ruta, id: "ruta" + n, lane_number: n,
    invitations: [{ ...invitations[0], id: "p" + n, award_role: null, awarded_at: null, updated_at: `2026-01-0${n}T12:00:00Z` }]
  })) : [ruta];
  const d = detalle({
    event: { id: "evento", name: "Evento sintético", status: posterior === "entregado" ? "awarded" : "open", due_date: "2026-01-01" },
    lanes: rutas
  }, [], null, { hoy: "2026-01-05", revisiones: [], respuestas: [] });
  sesion.api = new MesaApi(async (servicio, body) => {
    if (!LECTURAS[servicio].has(String(body.action))) respuestas.push(body);
    if (body.action === "lookup_rfx_award_receipt") {
      consultasRecibo.push(body);
      if (recibo === "antiguo") return { status: 400, body: { error: "Unknown action" }, headers: {} };
      if (recibo === "ausente") return { status: 200, body: { found: false }, headers: {} };
      if (recibo === "sinVersion" || recibo === "sinVigencia") {
        const parcial = { ...body };
        delete parcial[recibo === "sinVersion" ? "expected_updated_at" : "confirma_sin_vigencia"];
        return { status: 200, body: { ...parcial, found: true }, headers: {} };
      }
      return { status: 200, body: recibo === "presente" ? { ...body, found: true } : {}, headers: {} };
    }
    if (body.action === "award_rfx_lane_vendor") {
      if (incierta) return { status: 504, body: { error: "Sin respuesta", incierta: true }, headers: {} };
      return { status: 200, body: { operation_id: body.operation_id, award_role: body.award_role, row: { id: body.rfx_lane_vendor_id } }, headers: {} };
    }
    return { status: 200, body: {}, headers: {} };
  });
  vi.spyOn(sesion.api, "detalle").mockResolvedValue(d);
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(Mesa, { id: "evento" }))));
  const ofertas = [...elemento.querySelectorAll("nav button")].find(x => x.textContent?.includes("Ofertas y adjudicación")) as HTMLButtonElement;
  await act(async () => ofertas.click());
  return d;
}

const formularios = () => [...elemento.querySelectorAll("details")].filter(x => x.querySelector("summary")?.textContent?.startsWith("Revalidar la oferta"));
const pendiente = () => elemento.querySelector('[aria-label="Adjudicación pendiente de confirmar"]');
async function recargar() {
  await act(async () => root.unmount());
  root = createRoot(elemento);
}
function boton(panel: Element, texto: string): HTMLButtonElement {
  const b = [...panel.querySelectorAll("button")].find(x => x.textContent === texto);
  if (!b) throw new Error("No se encontró el botón: " + texto);
  return b;
}

it.each([
  { conRespaldo: false, indice: 0, rol: "primary" },
  { conRespaldo: true, indice: 0, rol: "primary" },
  { conRespaldo: true, indice: 1, rol: "backup" }
])("revalida $rol con respaldo=$conRespaldo solo tras confirmar la oferta visible", async ({ conRespaldo, indice, rol }) => {
  const d = await abrir(conRespaldo);
  expect(formularios()).toHaveLength(conRespaldo ? 2 : 1);
  const panel = formularios()[indice];
  const nombre = rol === "primary" ? "primario" : "respaldo";
  expect(panel.textContent).toContain("Carrier " + indice);
  expect(panel.textContent).toContain((1500 + 100 * indice).toLocaleString("es-MX") + " MXN");
  const confirmar = boton(panel, "Revalidar como " + nombre);
  expect(confirmar.disabled).toBe(true);
  const motivo = rol === "primary" ? "Mejor capacidad semanal" : "Capacidad adicional para la ruta";
  await act(async () => boton(panel, motivo).click());
  expect(confirmar.disabled).toBe(false);
  await act(async () => confirmar.click());
  expect(respuestas).toHaveLength(0);
  await act(async () => boton(panel, "Sí, confirmar").click());
  const p = d.rutas[0].participaciones[indice];
  const huella = versionVigente(p)!.huella;
  expect(respuestas).toEqual([expect.objectContaining({
    action: "award_rfx_lane_vendor", event_id: "evento", rfx_lane_vendor_id: p.id,
    award_role: rol, award_reason: motivo, expected_updated_at: version,
    operation_id: operacionAdjudicacion("evento", p.id, nombre, huella, version, motivo)
  })]);
  expect(respuestas[0].operation_id).not.toBe(operacionAdjudicacion("evento", p.id, nombre, huella, "2026-01-03T11:00:00Z", motivo));
  expect(respuestas[0].operation_id).not.toBe(operacionAdjudicacion("evento", p.id, nombre, huella, version, motivo + " adicional"));
  expect(respuestas[0].operation_id).not.toBe(operacionAdjudicacion("evento", p.id, nombre, huella, version, motivo, true));
});

it.each(["viewer", "operator"])("oculta la revalidación al rol %s", async (rol) => {
  sesion.rol = rol;
  await abrir(true);
  expect(formularios()).toHaveLength(0);
  expect(respuestas).toHaveLength(0);
});

it.each([0, 1])("una participación archivada permanece en el detalle y sale de la decisión activa (%s)", async (i) => {
  const d = await abrir(i === 1, { archivada: i });
  expect(d.rutas[0].participaciones[i].estado).toBe("excluida");
  expect(formularios()).toHaveLength(i);
  const entrega = [...elemento.querySelectorAll("nav button")].find(x => x.textContent?.includes("Entrega a Rateware")) as HTMLButtonElement;
  await act(async () => entrega.click());
  if (i === 0) expect(elemento.textContent).toContain("sin primario");
  else expect(elemento.textContent).not.toContain("respaldo Carrier 1");
});

it("muestra el mismo importe histórico antes de decisión y en su confirmación", async () => {
  await abrir(false, { tarifa: 17.125 });
  const panel = formularios()[0];
  expect(panel.textContent).toContain("17.125 MXN all-in");
  await act(async () => boton(panel, "Mejor capacidad semanal").click());
  await act(async () => boton(panel, "Revalidar como primario").click());
  expect(panel.textContent).toContain("por 17.125 MXN como primario");
  expect(respuestas).toHaveLength(0);
});

async function enviarPrimario() {
  const panel = formularios()[0];
  await act(async () => boton(panel, "Mejor capacidad semanal").click());
  await act(async () => boton(panel, "Revalidar como primario").click());
  await act(async () => boton(panel, "Sí, confirmar").click());
}

it.each([false, true])("una respuesta perdida conserva el cuerpo al recargar (aplicada: %s)", async (aplicada) => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  expect(respuestas).toHaveLength(1);
  const original = respuestas[0];
  expect(pendiente()).not.toBeNull();
  await recargar();
  await abrir(false, aplicada ? { versionVista: "2026-02-01T00:00:00Z", decisionSinFecha: String(original.operation_id), recibo: "presente" } : {});
  expect(respuestas).toHaveLength(1);
  const panel = pendiente()!;
  await act(async () => boton(panel, "Consultar recibo en Rateware").click());
  expect(respuestas).toEqual([original]);
  if (!aplicada) {
    expect(panel.textContent).toContain("aún no tiene un recibo");
    await act(async () => boton(panel, "Reintentar la operación original").click());
    await act(async () => boton(panel, "Sí, confirmar").click());
    expect(respuestas).toEqual([original, original]);
  }
  expect(pendiente()).toBeNull();
});

it.each(["entregado", "vencida", "bloqueado"] as const)("recupera el recibo tras perder la respuesta, recargar y quedar %s sin emitir otra adjudicación", async posterior => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  const original = respuestas[0];
  await recargar();
  await abrir(false, { posterior, recibo: "presente", versionVista: "2026-02-01T00:00:00Z" });
  const panel = pendiente()!;
  expect(panel.textContent).not.toContain("Reintentar la operación original");
  await act(async () => boton(panel, "Consultar recibo en Rateware").click());
  expect(consultasRecibo).toEqual([{
    action: "lookup_rfx_award_receipt", event_id: original.event_id, rfx_lane_vendor_id: original.rfx_lane_vendor_id,
    award_role: original.award_role, award_reason: original.award_reason, operation_id: original.operation_id,
    expected_updated_at: original.expected_updated_at, confirma_sin_vigencia: original.confirma_sin_vigencia
  }]);
  expect(respuestas).toHaveLength(1);
  expect(pendiente()).toBeNull();
  expect(elemento.textContent).toContain("Rateware confirmó el recibo de la operación original");
});

it.each(["antiguo", "incompleto", "sinVersion", "sinVigencia"] as const)("mantiene pendiente la consulta con servidor %s y no adjudica", async recibo => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  await recargar();
  await abrir(false, { recibo });
  const panel = pendiente()!;
  await act(async () => boton(panel, "Consultar recibo en Rateware").click());
  expect(panel.textContent).toContain("No se pudo comprobar el recibo");
  expect(panel.textContent).not.toContain("Reintentar la operación original");
  expect(respuestas).toHaveLength(1);
  await recargar();
  await abrir(false);
  expect(pendiente()).not.toBeNull();
});

it.each(["entregado", "vencida", "bloqueado"] as const)("sin recibo y con la misma versión, el candado %s impide reintentar", async posterior => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  await recargar();
  await abrir(false, { posterior, recibo: "ausente", versionVista: version });
  const panel = pendiente()!;
  await act(async () => boton(panel, "Consultar recibo en Rateware").click());
  expect(panel.textContent).toContain("aún no tiene un recibo");
  expect(panel.textContent).not.toContain("Reintentar la operación original");
  expect(respuestas).toHaveLength(1);
});

it("conserva el intento confirmado y suspende las decisiones hasta leer el detalle actualizado", async () => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  await recargar();
  const d = await abrir(false, { recibo: "presente" });
  let completar!: (d: typeof actualizado) => void;
  const actualizado = { ...d, evento: { ...d.evento, nombre: "Evento con recibo conciliado" } };
  const leer = vi.mocked(sesion.api!.detalle);
  leer.mockImplementationOnce(() => new Promise(resolve => { completar = resolve; }));
  await act(async () => boton(pendiente()!, "Consultar recibo en Rateware").click());
  expect(leer).toHaveBeenCalledTimes(2);
  expect(pendiente()?.textContent).toContain("Actualizando el detalle del evento");
  expect(formularios()).toHaveLength(0);
  expect(elemento.querySelector("nav")).toBeNull();
  await act(async () => completar(actualizado));
  expect(pendiente()).toBeNull();
  expect(elemento.textContent).toContain("Evento con recibo conciliado");
  expect(respuestas).toHaveLength(1);
});

it("conserva el intento tras fallar la lectura del evento que sigue a un recibo confirmado", async () => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  await recargar();
  await abrir(false, { recibo: "presente" });
  vi.mocked(sesion.api!.detalle).mockRejectedValueOnce(new Error("Sin conexión"));
  await act(async () => boton(pendiente()!, "Consultar recibo en Rateware").click());
  expect(formularios()).toHaveLength(0);
  await recargar();
  await abrir(false, { recibo: "presente" });
  expect(pendiente()).not.toBeNull();
  expect(respuestas).toHaveLength(1);
});

it("aísla el intento por rol y cuenta y no reintenta si la oferta cambió sin la referencia esperada", async () => {
  await abrir(false, { incierta: true });
  await enviarPrimario();
  for (const [rol, identidad] of [["viewer", "equipo-sintetico"], ["admin", "otra-organización"]]) {
    await recargar();
    Object.assign(sesion, { rol, identidad });
    await abrir(false);
    expect(pendiente()).toBeNull();
  }
  await recargar();
  Object.assign(sesion, { rol: "admin", identidad: "equipo-sintetico" });
  await abrir(false, { versionVista: "2026-02-01T00:00:00Z" });
  expect(pendiente()?.textContent).toContain("El estado de la oferta cambió");
  expect(pendiente()?.textContent).not.toContain("Reintentar la operación original");
  expect(respuestas).toHaveLength(1);
});

it("detiene el lote en la participación incierta y no adjudica las siguientes al recargar", async () => {
  await abrir(false, { enLote: true, incierta: true });
  await act(async () => boton(elemento, "Mejor all-in de cada ruta con candados en orden").click());
  await act(async () => boton(elemento, "Adjudicar 2 rutas como primario").click());
  await act(async () => boton(elemento, "Sí, confirmar").click());
  const original = respuestas[0];
  expect(respuestas).toHaveLength(1);
  await recargar();
  await abrir(false, { enLote: true });
  const panel = pendiente()!;
  await act(async () => boton(panel, "Consultar recibo en Rateware").click());
  await act(async () => boton(panel, "Reintentar la operación original").click());
  await act(async () => boton(panel, "Sí, confirmar").click());
  expect(respuestas).toEqual([original, original]);
});

it("pide recargar si falta la versión y bloquea la confirmación", async () => {
  await abrir(false, { versionVista: null });
  const panel = formularios()[0];
  await act(async () => boton(panel, "Mejor capacidad semanal").click());
  expect(panel.textContent).toContain("Recarga el evento");
  expect(boton(panel, "Revalidar como primario").disabled).toBe(true);
  expect(respuestas).toHaveLength(0);
});

it("envía la versión vista de cada oferta del lote solo después de confirmarlo", async () => {
  const d = await abrir(false, { enLote: true });
  await act(async () => boton(elemento, "Mejor all-in de cada ruta con candados en orden").click());
  await act(async () => boton(elemento, "Adjudicar 2 rutas como primario").click());
  expect(respuestas).toHaveLength(0);
  await act(async () => boton(elemento, "Sí, confirmar").click());
  expect(respuestas).toEqual(d.rutas.map(r => {
    const p = r.participaciones[0];
    return expect.objectContaining({
      action: "award_rfx_lane_vendor", rfx_lane_vendor_id: p.id, expected_updated_at: p.actualizadaEn,
      operation_id: operacionAdjudicacion("evento", p.id, "primario", versionVigente(p)!.huella, p.actualizadaEn!, "Mejor all-in de cada ruta con candados en orden")
    });
  }));
});

it("identifica la oferta vigente y deja su comprobación a Rateware al entregar", async () => {
  await abrir(false, { decisionSinFecha: "00000000-0000-7000-8000-000000000098" });
  expect(elemento.textContent).toContain("Rateware comprueba la versión adjudicada al entregar");
  expect(elemento.textContent).not.toContain("Versión adjudicada por revisar");
  const entrega = [...elemento.querySelectorAll("nav button")].find(x => x.textContent?.includes("Entrega a Rateware")) as HTMLButtonElement;
  await act(async () => entrega.click());
  await act(async () => boton(elemento.querySelector(".candados")!, "Ver").click());
  expect(elemento.textContent).toContain("Rateware verifica la versión adjudicada al entregar");
  expect(boton(elemento, "Entregar a Rateware").disabled).toBe(false);
  expect(respuestas).toHaveLength(0);
});

it("muestra el importe histórico y bloquea la entrega cuando la moneda solo es operativa", async () => {
  await abrir(false, { monedaAcreditada: null, decisionSinFecha: "00000000-0000-7000-8000-000000000098" });
  const entrega = [...elemento.querySelectorAll("nav button")].find(x => x.textContent?.includes("Entrega a Rateware")) as HTMLButtonElement;
  await act(async () => entrega.click());
  expect(elemento.textContent).toContain("1,500 (moneda sin declarar)");
  expect(elemento.textContent).toContain("Confirma la moneda de la oferta y revalida la adjudicación");
  expect(boton(elemento, "Entregar a Rateware").disabled).toBe(true);
  expect(respuestas).toHaveLength(0);
});

it.each([
  { respaldo: false, botonRetiro: "Anular adjudicación", rol: "primary", uuid: undefined },
  { respaldo: true, botonRetiro: "Anular respaldo", rol: "backup", uuid: "00000000-0000-7000-8000-000000000098" }
])("anula el $rol únicamente con la decisión vista al abrir la confirmación", async ({ respaldo, botonRetiro, rol, uuid }) => {
  const d = await abrir(respaldo, { decisionSinFecha: uuid });
  await act(async () => boton(elemento, botonRetiro).click());
  expect(respuestas).toHaveLength(0);
  await act(async () => boton(elemento, "Sí, confirmar").click());
  expect(respuestas).toEqual([expect.objectContaining({ action: "clear_rfx_award", event_id: d.evento.id,
    rfx_lane_vendor_id: respaldo ? "p1" : "p0", expected_updated_at: version, expected_award_role: rol, expected_award_operation_id: uuid ?? null })]);
});

it("sin versión de adjudicación la página pide recargar antes de retirar", async () => {
  await abrir(false, { versionVista: null });
  expect(elemento.textContent).toContain("Recarga el evento para comprobar la adjudicación");
  expect([...elemento.querySelectorAll("button")].some(b => b.textContent === "Anular adjudicación")).toBe(false);
  expect(respuestas).toHaveLength(0);
});
