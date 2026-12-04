// P5 (4-dic): si todas las ofertas vienen en la misma moneda, se dice una vez en
// el encabezado; con monedas distintas o sin declarar, cada importe la conserva.
import { describe, expect, it } from "vitest";
import { dineroOferta, monedaComun, sinMoneda } from "../src/ui/comun";

describe("moneda una vez", () => {
  it("una sola moneda en todas las ofertas", () => {
    expect(monedaComun(["USD", "USD", "USD"])).toBe("USD");
  });
  it("monedas distintas, alguna sin declarar o sin ofertas: cada celda la dice", () => {
    expect(monedaComun(["USD", "MXN"])).toBeNull();
    expect(monedaComun(["USD", null])).toBeNull();
    expect(monedaComun([null, null])).toBeNull();
    expect(monedaComun([])).toBeNull();
  });
  it("quita solo la moneda del encabezado y deja lo demás igual", () => {
    expect(sinMoneda(dineroOferta(1055, "USD"), "USD")).toBe(dineroOferta(1055, "USD").replace(/ USD$/, ""));
    expect(sinMoneda(dineroOferta(1055, "MXN"), "USD")).toBe(dineroOferta(1055, "MXN"));
    expect(sinMoneda(dineroOferta(1055, null), null)).toContain("moneda sin declarar");
  });
});
