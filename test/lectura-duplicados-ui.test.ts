import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { detalle } from "../src/cliente/mapear";
import { LecturaIA } from "../src/ui/LecturaIA";

const api = vi.hoisted(() => ({
  lecturasServidor: vi.fn(), capturarOferta: vi.fn(), marcarLectura: vi.fn(),
}));
vi.mock("../src/ui/sesion", () => ({ useSesion: () => ({ rol: "admin", api }) }));

const fechaCorreo = "2026-01-01T12:00:00Z";
let root: Root;
let panel: HTMLElement;

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="app"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  panel = document.getElementById("app")!;
  root = createRoot(panel);
  api.lecturasServidor.mockResolvedValue([{
    gmail_message_id: "correo", vendor_id: "v1", received_at: fechaCorreo, created_at: fechaCorreo, status: "proposed",
    reading: { lectura: { tipo: "oferta", resumen: "Oferta sintética", dudas: [], ofertas: [{
      rutaId: "r1", tarifa: 17.5, moneda: "USD", vigencia: null, capacidadSemanal: null, diasTransito: null,
      notas: "", cita: "17,50", dudas: [],
    }] } },
  }]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mostrar(tarifaGuardada: number) {
  const d = detalle({
    event: { id: "evento", status: "open", name: "PRUEBA CONTROLADA" },
    lanes: [{ id: "r1", lane_number: 1, invitations: [{
      id: "p1", vendor_id: "v1", vendors: { vendor_name: "Carrier de prueba" }, invitation_status: "quoted",
      bid_rate: tarifaGuardada, bid_currency: "MXN", responded_at: "2026-01-02T12:00:00Z",
    }] }],
  }, []);
  await act(async () => root.render(createElement(LecturaIA, {
    d, accion: async (f) => { await f(); }, advertenciaReal: "",
  })));
}
function boton(texto: RegExp) {
  const found = [...panel.querySelectorAll("button")].find((b) => texto.test(b.textContent ?? ""));
  if (!found) throw new Error(`Falta el botón ${texto}`);
  return found;
}
function elegir(elemento: HTMLSelectElement, valor: string) {
  act(() => {
    Object.defineProperty(elemento, "value", { configurable: true, value: valor });
    Simulate.change(elemento);
  });
}
const casilla = () => panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const moneda = () => panel.querySelector<HTMLSelectElement>(".aviso-caja.atencion select")!;

it("compara la moneda elegida y la tarifa editada, y permite confirmar una repetición deliberada", async () => {
  await mostrar(17.5);
  await act(async () => boton(/^Revisar$/).click());
  expect(boton(/^Guardar .* como nueva versión$/).disabled).toBe(true);
  elegir(moneda(), "MXN");
  expect(panel.querySelector('[role="note"]')?.textContent).toContain("17.50 MXN");
  expect(casilla().checked).toBe(false);
  expect(boton(/^Guardar .* como nueva versión$/).disabled).toBe(true);
  const tarifa = Array.from(panel.querySelectorAll("label")).find((l) => l.textContent === "Tarifa all-in")!.querySelector("input")!;
  act(() => { tarifa.value = "18"; Simulate.change(tarifa); });
  expect(panel.querySelector('[role="note"]')).toBeNull();
  act(() => { tarifa.value = "17,50"; Simulate.change(tarifa); });
  expect(panel.querySelector('[role="note"]')).not.toBeNull();
  expect(casilla().checked).toBe(false);
  expect(api.capturarOferta).not.toHaveBeenCalled();
  act(() => { casilla().checked = true; Simulate.change(casilla()); });
  await act(async () => boton(/^Guardar 1 oferta como nueva versión$/).click());
  await act(async () => boton(/^Sí, confirmar$/).click());
  expect(api.capturarOferta).toHaveBeenCalledTimes(1);
  expect(api.capturarOferta).toHaveBeenCalledWith(expect.objectContaining({ participacionId: "p1", tarifa: 17.5, moneda: "MXN" }));
});

it("cierra la confirmación si llega una captura coincidente después de abrirla", async () => {
  await mostrar(18);
  await act(async () => boton(/^Revisar$/).click());
  elegir(moneda(), "MXN");
  await act(async () => boton(/^Guardar 1 oferta como nueva versión$/).click());
  expect(boton(/^Sí, confirmar$/).disabled).toBe(false);
  await mostrar(17.5);
  expect(panel.querySelector('[role="note"]')?.textContent).toContain("17.50 MXN");
  expect(panel.querySelector(".confirmar")).toBeNull();
  expect(casilla().checked).toBe(false);
  expect(boton(/^Guardar 0 ofertas como nueva versión$/).disabled).toBe(true);
  // Rateware puede devolver sólo la vigente: el refresco no borra la coincidencia ya observada.
  await mostrar(19);
  expect(panel.querySelector('[role="note"]')?.textContent).toContain("17.50 MXN");
  expect(casilla().checked).toBe(false);
  expect(boton(/^Guardar 0 ofertas como nueva versión$/).disabled).toBe(true);
  expect(api.capturarOferta).not.toHaveBeenCalled();
});

it("tras una respuesta perdida, editar el importe no oculta que el intento anterior pudo entrar", async () => {
  api.capturarOferta.mockRejectedValueOnce(new Error("respuesta perdida"));
  const d = (tarifaGuardada: number | null) => detalle({
    event: { id: "evento", status: "open", name: "PRUEBA CONTROLADA" },
    lanes: [{ id: "r1", lane_number: 1, invitations: [{
      id: "p1", vendor_id: "v1", vendors: { vendor_name: "Carrier de prueba" }, invitation_status: tarifaGuardada === null ? "invited" : "quoted",
      ...(tarifaGuardada === null ? {} : { bid_rate: tarifaGuardada, bid_currency: "MXN", responded_at: "2026-01-02T12:00:00Z" }),
    }] }],
  }, []);
  const pintar = (detalleActual: ReturnType<typeof d>) => act(async () => root.render(createElement(LecturaIA, {
    d: detalleActual, accion: async (f) => { try { await f(); } catch { /* el aviso de error es de la página */ } }, advertenciaReal: "",
  })));
  await pintar(d(null));
  await act(async () => boton(/^Revisar$/).click());
  elegir(moneda(), "MXN");
  await act(async () => boton(/^Guardar 1 oferta como nueva versión$/).click());
  await act(async () => boton(/^Sí, confirmar$/).click());
  expect(api.capturarOferta).toHaveBeenCalledTimes(1);
  // La captura sí entró en Rateware, pero la respuesta se perdió. La persona corrige el importe a 18.
  const tarifa = Array.from(panel.querySelectorAll("label")).find((l) => l.textContent === "Tarifa all-in")!.querySelector("input")!;
  act(() => { tarifa.value = "18"; Simulate.change(tarifa); });
  await pintar(d(17.5));
  // 17.50 MXN ya está en Rateware y era el intento anterior de esta fila: no se guarda otra sin confirmarlo.
  expect(panel.querySelector('[role="note"]')?.textContent).toContain("17.50 MXN");
  expect(casilla().checked).toBe(false);
  expect(api.capturarOferta).toHaveBeenCalledTimes(1);
});

it("si se pierden dos respuestas con importes distintos, la fila recuerda los dos", async () => {
  api.capturarOferta.mockRejectedValue(new Error("respuesta perdida"));
  const d = (tarifaGuardada: number | null) => detalle({
    event: { id: "evento", status: "open", name: "PRUEBA CONTROLADA" },
    lanes: [{ id: "r1", lane_number: 1, invitations: [{
      id: "p1", vendor_id: "v1", vendors: { vendor_name: "Carrier de prueba" }, invitation_status: tarifaGuardada === null ? "invited" : "quoted",
      ...(tarifaGuardada === null ? {} : { bid_rate: tarifaGuardada, bid_currency: "MXN", responded_at: "2026-01-02T12:00:00Z" }),
    }] }],
  }, []);
  const pintar = (detalleActual: ReturnType<typeof d>) => act(async () => root.render(createElement(LecturaIA, {
    d: detalleActual, accion: async (f) => { try { await f(); } catch { /* el aviso de error es de la página */ } }, advertenciaReal: "",
  })));
  const tarifa = () => Array.from(panel.querySelectorAll("label")).find((l) => l.textContent === "Tarifa all-in")!.querySelector("input")!;
  await pintar(d(null));
  await act(async () => boton(/^Revisar$/).click());
  elegir(moneda(), "MXN");
  await act(async () => boton(/^Guardar 1 oferta como nueva versión$/).click());
  await act(async () => boton(/^Sí, confirmar$/).click());
  act(() => { tarifa().value = "18"; Simulate.change(tarifa()); });
  await act(async () => boton(/^Guardar 1 oferta como nueva versión$/).click());
  await act(async () => boton(/^Sí, confirmar$/).click());
  expect(api.capturarOferta).toHaveBeenCalledTimes(2);
  // En Rateware quedó la primera (17.50), no la última: la fila no la olvida.
  act(() => { tarifa().value = "19"; Simulate.change(tarifa()); });
  await pintar(d(17.5));
  expect(panel.querySelector('[role="note"]')?.textContent).toContain("17.50 MXN");
  expect(casilla().checked).toBe(false);
});
