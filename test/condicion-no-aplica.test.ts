import { describe, expect, it } from "vitest";
import { revisarCondiciones } from "../src/dominio/recorrido";

// Paquete R2 de la revisión del 28-nov-2026: «No aplica» en una condición obligatoria no la cumple.
const ruta = (obligatoria: boolean) => ({ condiciones: [{ clave: "gps", etiqueta: "GPS en tiempo real", obligatoria, revision: 1 }] }) as any;
const part = (estado: string) => ({ condiciones: { gps: { estado, revision: 1 } } }) as any;

describe("condiciones de la ruta", () => {
  it("«No aplica» en una obligatoria bloquea hasta confirmarla", () => {
    expect(revisarCondiciones(ruta(true), part("no_aplica"))).toMatchObject({ bloquean: ["GPS en tiempo real"], cumplidas: 0 });
  });
  it("en una opcional solo se marca", () => {
    expect(revisarCondiciones(ruta(false), part("no_aplica"))).toMatchObject({ bloquean: [], marcadas: ["GPS en tiempo real"], cumplidas: 0 });
  });
  it("dice cómo destrabar un «no aplica» confirmado con el carrier", () => {
    expect(revisarCondiciones(ruta(true), part("no_aplica")).noAplica).toEqual(["GPS en tiempo real"]);
    expect(revisarCondiciones(ruta(true), part("no_puedo")).noAplica).toEqual([]);
  });
  it("«De acuerdo» la cumple", () => {
    expect(revisarCondiciones(ruta(true), part("de_acuerdo"))).toMatchObject({ bloquean: [], cumplidas: 1 });
  });
});

import { hojaComparativo } from "../src/dominio/exportar";

describe("Excel comparativo con monedas mezcladas", () => {
  it("no pone una oferta en MXN como «la más baja» frente a dólares", () => {
    const v = (tarifaAllIn: number, moneda: string) => ({ numero: 1, tarifaAllIn, moneda, modeloComercial: "brokerage", carrierSharePct: null, margenPct: 12, capacidadSemanal: null, transitoDias: null, vigenteHasta: null, huella: "h", creadaEn: "2026-11-01", fuente: "portal_carrier", esFinal: false });
    const p = (id: string, carrier: string, tarifa: number, moneda: string) => ({ id, carrier, versiones: [v(tarifa, moneda)], rubros: {}, condiciones: {}, rol: null, estado: "respondida" });
    const d = { evento: {}, avisos: [], recibo: null, rutas: [{ id: "r", numero: 1, origen: "A", destino: "B", equipo: "Caja seca", volumenSemanal: 1, objetivo: 2000, moneda: "USD", desiertaMotivo: null, condiciones: [], participaciones: [p("1", "Pesos SA", 1500, "MXN"), p("2", "Dólar Inc", 1900, "USD"), p("3", "Barato LLC", 1800, "USD")] }] } as any;
    const filas = hojaComparativo(d, false).filas.slice(1).map((f) => [f[7], f[9]]);
    expect(filas).toEqual([["Barato LLC", "USD"], ["Dólar Inc", "USD"], ["Pesos SA", "MXN"]]);
    // El lugar se cuenta dentro de cada moneda (hallazgo de Codex): la de pesos no es «3».
    expect(hojaComparativo(d, false).filas.slice(1).map((f) => f[6])).toEqual(["1 en USD", "2 en USD", "1 en MXN"]);
  });

  it("en el Excel, «no aplica» sale como «Por confirmar», no como «No cumple»", () => {
    const v = { numero: 1, tarifaAllIn: 1800, moneda: "USD", modeloComercial: "brokerage", carrierSharePct: null, margenPct: 12, capacidadSemanal: null, transitoDias: null, vigenteHasta: null, huella: "h", creadaEn: "2026-11-01", fuente: "portal_carrier", esFinal: false };
    const p = (id: string, estado: string) => ({ id, carrier: id, versiones: [v], rubros: {}, condiciones: { gps: { estado, revision: 1 } }, rol: null, estado: "respondida" });
    const d = { evento: {}, avisos: [], recibo: null, rutas: [{ id: "r", numero: 1, origen: "A", destino: "B", equipo: "Caja seca", volumenSemanal: 1, objetivo: 2000, moneda: "USD", desiertaMotivo: null, condiciones: [{ clave: "gps", etiqueta: "GPS", obligatoria: true, revision: 1 }], participaciones: [p("NA", "no_aplica"), p("NO", "no_puedo")] }] } as any;
    const ult = (anonimo: boolean) => hojaComparativo(d, anonimo).filas.slice(1).map((f) => f.find((c) => typeof c === "string" && /cumple|confirmar/.test(c)));
    for (const anonimo of [true, false]) expect(ult(anonimo).sort()).toEqual(["No cumple: GPS", "Por confirmar: GPS"]);
  });
});

import { candadosAdjudicacion } from "../src/dominio/recorrido";

describe("quinta ronda de Codex: el candado no promete una corrección que el Bid Room no tiene", () => {
  it("con «no aplica» en una obligatoria, el texto manda a otro carrier o a desierta, no a reabrir", () => {
    const r = { ...ruta(true), participaciones: [] };
    const p = { ...part("no_aplica"), versiones: [], rubros: {}, rol: null } as any;
    const c = candadosAdjudicacion({ evento: { estado: "cerrado" }, rutas: [r], avisos: [], recibo: null } as any, r, p, { rol: "admin", entrega: { estado: "pendiente" } } as any)
      .find((x) => x.texto.includes("GPS en tiempo real"));
    expect(c?.ok).toBe(false);
    expect(c?.texto).toMatch(/elige a otro carrier o déjala desierta/);
    expect(c?.texto).not.toMatch(/reabre/i);
  });
});
