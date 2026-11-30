import { describe, expect, it } from "vitest";
import { numberText, offerForm, offerPayload, offerProblems, parseAmount, parsePct, parseRate } from "@/features/bid-room/bidroom.service";
import { monedaDistinta, monedaEscrita } from "../src/dominio/montos";
import { moneyExact } from "@/components/ui";

// Paquete R2 de la revisión del 28-nov-2026: «17,50» ya no se lee como 1 750.
describe("el monto que escribe el carrier", () => {
  it("entiende los formatos de México y de EE. UU. sin adivinar", () => {
    const casos: [string, number | null][] = [
      ["17200", 17200], ["17200.50", 17200.5], ["17,200", 17200], ["17 200", 17200], ["$ 1,750 USD", 1750],
      ["1,234.56", 1234.56], ["1.234,56", 1234.56], ["1,234,567", 1234567], ["1.234.567", 1234567],
      ["17,50", 17.5], ["17,5", 17.5], ["17.5", 17.5], ["", null], ["   ", null]
    ];
    // El monto (la tarifa): «17,200» es 17 200 porque un importe no lleva tres decimales.
    for (const [texto, valor] of casos) expect([texto, parseRate(texto)]).toEqual([texto, valor]);
  });

  it("lo ambiguo o mal escrito no se envía: se pide reescribirlo", () => {
    for (const texto of ["17.200", "1,2345", "12,34,56", "1.2.3", "abc", "1,234,56.7", "17,50.00"]) expect([texto, parseAmount(texto)]).toEqual([texto, NaN]);
    const forma = (bid_rate: string) => ({ bid_rate, currency: "USD", commercial_model: "", pct: "", weekly_capacity: "", transit_days: "", deadhead_distance: "", alternative_units: "" }) as any;
    expect(offerProblems(forma("17.200")).join(" ")).toMatch(/No entendemos el monto/);
    expect(offerProblems(forma("")).join(" ")).toMatch(/Escribe tu tarifa/);
  });

  it("la vista previa conserva los centavos", () => {
    expect(moneyExact(17.5, "USD")).toMatch(/17\.50/);
    expect(moneyExact(1750, "USD")).toMatch(/1,750/);
    expect(moneyExact(1750, "USD")).not.toMatch(/1,750\.\d/);
  });
});

describe("la vigencia de la oferta", () => {
  it("una vigencia pasada no se envía", async () => {
    const { localToday } = await import("@/features/bid-room/bidroom.service");
    const forma = (valid_through: string) => ({ bid_rate: "1750", currency: "USD", commercial_model: "", pct: "", weekly_capacity: "", transit_days: "", deadhead_distance: "", alternative_units: "", valid_through }) as any;
    expect(offerProblems(forma("2020-01-01")).join(" ")).toMatch(/La vigencia ya pasó/);
    expect(offerProblems(forma(localToday()))).toEqual([]);
    expect(offerProblems(forma(""))).toEqual([]);
  });

  it("«hoy» es el de Ciudad de México, el mismo calendario que revisa la adjudicación", async () => {
    const { localToday } = await import("@/features/bid-room/bidroom.service");
    // 1-dic 03:00 UTC = 30-nov 21:00 en CDMX (un carrier en Madrid ya vería 1-dic).
    expect(localToday(new Date("2026-12-01T03:00:00Z"))).toBe("2026-11-30");
    expect(localToday(new Date("2026-12-01T07:00:00Z"))).toBe("2026-12-01");
  });
});

describe("hallazgos de Codex sobre R2", () => {
  const forma = (bid_rate: string, currency = "USD") => ({ bid_rate, currency, commercial_model: "", pct: "", weekly_capacity: "", transit_days: "", deadhead_distance: "", alternative_units: "" }) as any;

  it("más de dos decimales no es un importe: se pide reescribirlo", () => {
    expect(parseRate("1750.999")).toBeNaN();
    expect(parseRate("1,750.505")).toBeNaN();
    expect(parseRate("1750.99")).toBe(1750.99);
    expect(offerProblems(forma("1750.999")).join(" ")).toMatch(/No entendemos el monto/);
  });

  it("una moneda escrita distinta a la elegida no se envía", () => {
    expect(offerProblems(forma("17500 MXN", "USD")).join(" ")).toMatch(/Escribiste MXN pero la moneda elegida es USD/);
    expect(offerProblems(forma("17500 mxn", "MXN"))).toEqual([]);
    expect(offerProblems(forma("1750", "USD"))).toEqual([]);
  });

  it("la moneda escrita se detecta con «$», espacios o al principio (segunda ronda de Codex)", () => {
    for (const t of ["17500 MXN $", "MXN $17,500", "$ 17,500 mxn ", "17500MXN"]) {
      expect([t, monedaEscrita(t)]).toEqual([t, "MXN"]);
      expect([t, parseRate(t)]).toEqual([t, 17500]);
      expect(offerProblems(forma(t, "USD")).join(" ")).toMatch(/Escribiste MXN/);
    }
    expect(parseRate("17500 MXN USD")).toBeNaN();
    expect(monedaEscrita("17500 MXN USD")).toBeNull();
  });

  it("la captura del equipo usa la misma comparación", () => {
    expect(monedaDistinta("17500 MXN", "USD")).toMatch(/Escribiste MXN pero la moneda elegida es USD/);
    expect(monedaDistinta("17500 MXN", "MXN")).toBeNull();
    expect(monedaDistinta("17500", "USD")).toBeNull();
  });

  it("un porcentaje con más de dos decimales sigue siendo válido: solo la tarifa se limita a centavos", () => {
    expect(parsePct("12.345")).toBe(12.345);
    expect(parsePct("3,5")).toBe(3.5);
    expect(parsePct("12 %")).toBe(12);
    const conPct = { ...forma("1750"), commercial_model: "direct_cost_plus", pct: "12.345" };
    expect(offerProblems(conPct).join(" ")).not.toMatch(/No entendemos|número/);
  });

  it("tercera ronda de Codex: espacios solo como miles, y «0.125» no es ambiguo", () => {
    expect(parseRate("17 200")).toBe(17200);
    expect(parseRate("1 234 567.50")).toBe(1234567.5);
    expect(parseRate("$ 17 200 MXN")).toBe(17200);
    for (const t of ["17 50", "1 75 0", "17 2000"]) expect([t, parseRate(t)]).toEqual([t, NaN]);
    expect(parseAmount("0.125")).toBe(0.125);
    expect(parseAmount("0,125")).toBe(0.125);
    expect(parseRate("0,50")).toBe(0.5);
    expect(parseAmount("17.200")).toBeNaN();
  });
});

describe("quinta ronda de Codex: un número ya guardado no se vuelve ambiguo", () => {
  it("1.125 días de tránsito guardados se precargan y se reenvían como 1.125", () => {
    expect(numberText(1.125)).toBe("1.1250");
    expect(numberText(2)).toBe("2");
    expect(numberText(1500)).toBe("1500");
    expect(numberText(12.5)).toBe("12.5");
    expect(numberText(null)).toBe("");
    expect(parseAmount(numberText(1.125))).toBe(1.125);
    expect(parseAmount(numberText(12.345))).toBe(12.345);
  });
  it("la precarga de una oferta guardada con 1.125 días pasa sin cambios", () => {
    const lane = { rfx_lane_id: "l1", bid_rate: 1750, currency: "USD", bid_currency: "USD", transit_days: 1.125, weekly_capacity: 2, valid_through: "2099-01-31" } as any;
    const form = offerForm(lane);
    expect(form.transit_days).toBe("1.1250");
    expect(offerProblems(form).join(" ")).not.toMatch(/tr[aá]nsito|transit/i);
    expect(offerPayload(form, lane)).toMatchObject({ transit_days: 1.125 });
  });
});

describe("sexta ronda de Codex: una cantidad con coma y tres cifras se pide sin ambigüedad", () => {
  it("«1,125» días de tránsito no se manda como 1125", () => {
    for (const texto of ["1,125", "17,200", "1 ,125"]) expect([texto, parseAmount(texto)]).toEqual([texto, NaN]);
    expect(parseAmount("1125")).toBe(1125);
    expect(parseAmount("1.1250")).toBe(1.125);
    expect(parseAmount("1,234,567")).toBe(1234567);
    expect(parseAmount("2,5")).toBe(2.5);
    expect(parseAmount("0,125")).toBe(0.125);
    const forma = { bid_rate: "1750", currency: "USD", commercial_model: "", pct: "", weekly_capacity: "", transit_days: "1,125", deadhead_distance: "", alternative_units: "" } as any;
    expect(offerProblems(forma).length).toBeGreaterThan(0);
  });
});

describe("séptima ronda de Codex: objetivo de compra con otra moneda", () => {
  it("«17500 MXN» en una ruta en USD se dice antes de guardar", () => {
    expect(monedaDistinta("17500 MXN", "USD")).toMatch(/MXN.*USD/);
    expect(monedaDistinta("17500", "USD")).toBeNull();
    expect(monedaDistinta("USD 17,500", "USD")).toBeNull();
  });
});
