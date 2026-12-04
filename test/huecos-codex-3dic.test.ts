import { describe, expect, it } from "vitest";
import { candadosAdjudicacion, puedeAdjudicar } from "../src/dominio/recorrido";

// Revisión con el arnés de lo que Codex fusionó en #132–#134 (3-dic-2026).
const version = (moneda: string | null) => ({ numero: 1, tarifaAllIn: 1800, moneda, modeloComercial: "brokerage", carrierSharePct: null, margenPct: 12, capacidadSemanal: null, transitoDias: null, vigenteHasta: "2099-01-01", huella: "h", creadaEn: "2026-11-01", fuente: "portal_carrier", esFinal: false });
const participacion = (moneda: string | null) => ({ id: "p1", carrier: "Carrier [Sintético]", versiones: [version(moneda)], rubros: {}, condiciones: {}, rol: null, estado: "respondida" }) as any;
const rutaCon = (p: any) => ({ id: "r", numero: 1, origen: "A", destino: "B", equipo: "Caja seca", volumenSemanal: 1, objetivo: 2000, moneda: "USD", desiertaMotivo: null, condiciones: [], participaciones: [p] }) as any;
const ctx = { rol: "admin", hoy: "2026-12-03", entrega: { estado: "sin_preparar", operationId: null, error: null } } as any;

describe("moneda al adjudicar", () => {
  it("una oferta sin moneda no se adjudica (antes se bloqueaba hasta la entrega)", () => {
    const p = participacion(null);
    const r = rutaCon(p);
    const candados = candadosAdjudicacion({ evento: { estado: "cerrado" }, rutas: [r], avisos: [], recibo: null } as any, r, p, ctx);
    expect(candados.find((c) => /no tiene moneda/.test(c.texto))?.ok).toBe(false);
    expect(puedeAdjudicar(candados, true)).toBe(false);
  });
  it("con moneda no aparece ese candado", () => {
    const p = participacion("USD");
    const r = rutaCon(p);
    const candados = candadosAdjudicacion({ evento: { estado: "cerrado" }, rutas: [r], avisos: [], recibo: null } as any, r, p, ctx);
    expect(candados.some((c) => /no tiene moneda/.test(c.texto))).toBe(false);
  });
});

import { mencionaProtegido } from "../src/dominio/protegidos";

describe("HDships también en las claves", () => {
  const HD = "5894a5f1-f523-40b1-963e-445ab780b5f9";
  it("una clave que contiene el id protegido no pasa", () => {
    expect(mencionaProtegido({ [`lane-${HD}`]: 1 })).toBe(true);
    expect(mencionaProtegido({ precios: { [` ${HD.toUpperCase()} `]: 1 } })).toBe(true);
    expect(mencionaProtegido({ "lane-otro": 1 })).toBe(false);
  });
});

import { sinProtegidos } from "../src/servidor/paso";

describe("HDships tampoco sale en claves de las respuestas", () => {
  it("quita claves que contienen el id protegido", () => {
    const HD = "5894a5f1-f523-40b1-963e-445ab780b5f9";
    expect(sinProtegidos({ precios: { [`lane-${HD}`]: 1, "lane-otro": 2 }, [HD]: 3 })).toEqual({ precios: { "lane-otro": 2 } });
  });
});
