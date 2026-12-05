// A3 y revisión de Codex (ronda 5): Hoy y Eventos releen sin «Cargando…» al
// volver, salvo si la lectura es de hace unos segundos.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RELEER_AL_VOLVER_MS, useReleerAlVolver, type LecturaEventos } from "../src/ui/Eventos";

let root: Root;

beforeEach(() => {
  const dom = parseHTML('<html><body><div id="app"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.getElementById("app")!);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

async function llegar(carga: LecturaEventos["carga"]) {
  const refrescar = vi.fn(async () => undefined);
  const lectura = { carga, leer: vi.fn(), refrescar } as unknown as LecturaEventos;
  function Pantalla() { useReleerAlVolver(lectura); return null; }
  await act(async () => root.render(createElement(Pantalla)));
  return refrescar;
}

it("al volver a la lista se relee aunque hayan pasado menos de 30 s", async () => {
  expect(RELEER_AL_VOLVER_MS).toBeLessThanOrEqual(5_000);
  expect(await llegar({ tipo: "ok", datos: [], leidoEn: Date.now() - 10_000 })).toHaveBeenCalledTimes(1);
});

it("no relee si la lectura es de hace un momento ni mientras carga la primera", async () => {
  expect(await llegar({ tipo: "ok", datos: [], leidoEn: Date.now() - 500 })).not.toHaveBeenCalled();
  expect(await llegar({ tipo: "cargando" })).not.toHaveBeenCalled();
});
