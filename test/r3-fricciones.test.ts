// R3 · D1: un botón apagado dice qué falta.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Confirmar } from "../src/ui/comun";

let root: Root;
beforeEach(() => {
  const dom = parseHTML('<html><body><div id="app"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.getElementById("app")!);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

const pintar = async (deshabilitado: boolean, porQueNo?: string | null) => {
  await act(async () => root.render(createElement(Confirmar, { etiqueta: "Adjudicar como primario", advertencia: "x", onConfirmar: () => undefined, deshabilitado, porQueNo })));
  return document.getElementById("app")!;
};

it("apagado con razón: el botón sigue apagado y la razón se lee", async () => {
  const app = await pintar(true, "Elige un motivo (un clic basta) para continuar.");
  expect(app.querySelector("button")!.hasAttribute("disabled")).toBe(true);
  expect(app.textContent).toContain("Elige un motivo");
  const razon = app.querySelector("p")!;
  expect(app.querySelector("button")!.getAttribute("aria-describedby")).toBe(razon.getAttribute("id"));
});

it("habilitado o sin razón: no sale ninguna nota", async () => {
  expect((await pintar(false, "Elige un motivo")).querySelector("p")).toBeNull();
  expect((await pintar(true, null)).querySelector("p")).toBeNull();
});
