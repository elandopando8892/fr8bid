import { describe, expect, it } from "vitest";
import { computeLane, lanePriced } from "@/features/quotedesk/calc";

// Paquete R2 de la revisión del 28-nov-2026: QuoteDesk nunca vende en cero, negativo ni abajo del costo.
describe("QuoteDesk: la venta", () => {
  it("con markup normal calcula venta y margen", () => {
    const r = computeLane({ carrier_rate: 1000, markup_mode: "percent_on_cost", markup_value: 12 } as any);
    expect(r).toMatchObject({ all_in_rate: 1120, markup_amount: 120, problem: null, warning: null });
  });
  it("un markup que deja la venta abajo del costo o en cero se bloquea", () => {
    expect(computeLane({ carrier_rate: 1000, markup_mode: "fixed_amount", markup_value: -200 } as any)).toMatchObject({ all_in_rate: null, problem: expect.stringMatching(/abajo del costo/) });
    expect(computeLane({ carrier_rate: 1000, markup_mode: "fixed_amount", markup_value: -1000 } as any)).toMatchObject({ all_in_rate: null, problem: expect.stringMatching(/mayor que cero/) });
    expect(computeLane({ carrier_rate: 1000, markup_mode: "percent_on_cost", markup_value: -5 } as any).problem).toMatch(/abajo del costo/);
  });
  it("sin markup avisa que no hay margen, sin bloquear", () => {
    const r = computeLane({ carrier_rate: 1000, markup_mode: "percent_on_cost", markup_value: "" } as any);
    expect(r).toMatchObject({ all_in_rate: 1000, problem: null, warning: expect.stringMatching(/Sin margen/) });
  });
});

describe("cotización guardada antes del candado (tercera ronda de Codex)", () => {
  it("no se prepara el envío con venta cero o bajo costo", () => {
    expect(lanePriced({ all_in_rate: 0, markup_amount: 0 })).toBe(false);
    expect(lanePriced({ all_in_rate: 900, markup_amount: -100 })).toBe(false);
    expect(lanePriced({ all_in_rate: null })).toBe(false);
    expect(lanePriced({ all_in_rate: "1100", markup_amount: "100" })).toBe(true);
    expect(lanePriced({ all_in_rate: 1000, markup_amount: null })).toBe(true);
    // Cuarta ronda de Codex: sin markup guardado se compara con el costo guardado.
    expect(lanePriced({ all_in_rate: 900, markup_amount: null, base_cost: 1000, accessorials_total: 0 })).toBe(false);
    expect(lanePriced({ all_in_rate: "1100", markup_amount: null, base_cost: "1000", accessorials_total: "50" })).toBe(true);
  });
});

describe("quinta ronda de Codex: markup guardado contra costo guardado", () => {
  it("markup 0 con venta abajo del costo no se puede enviar", () => {
    expect(lanePriced({ all_in_rate: 900, markup_amount: 0, base_cost: 1000, accessorials_total: 0 })).toBe(false);
    expect(lanePriced({ all_in_rate: 1000, markup_amount: 0, base_cost: 1000, accessorials_total: 0 })).toBe(true);
    expect(lanePriced({ all_in_rate: 1120, markup_amount: 120, base_cost: 1000, accessorials_total: 0 })).toBe(true);
    expect(lanePriced({ all_in_rate: 1120, markup_amount: 120 })).toBe(true);
  });
});

import { quotePriced } from "@/features/quotedesk/calc";

describe("séptima ronda de Codex: la cola de envío usa el mismo candado de precio", () => {
  it("una cotización con una ruta abajo del costo no se envía", () => {
    expect(quotePriced([])).toBe(false);
    expect(quotePriced([{ all_in_rate: 1120, markup_amount: 120, base_cost: 1000, accessorials_total: 0 }])).toBe(true);
    expect(quotePriced([{ all_in_rate: 1120, markup_amount: 120, base_cost: 1000, accessorials_total: 0 }, { all_in_rate: 900, markup_amount: 0, base_cost: 1000, accessorials_total: 0 }])).toBe(false);
  });
});

describe("QuoteDesk: costo capturado contra markup desactualizado", () => {
  it("permite venta que cubre el costo aunque el markup guardado sea negativo", () => {
    const lane = { all_in_rate: 110, base_cost: 100, accessorials_total: 0, markup_amount: -1 };
    expect(quotePriced([lane])).toBe(true);
    expect(lanePriced({ ...lane, all_in_rate: 99.99 })).toBe(false);
    expect(lanePriced({ ...lane, base_cost: 0 })).toBe(true);
    expect(lanePriced({ ...lane, base_cost: null, accessorials_total: 100 })).toBe(true);
    expect(quotePriced([{ ...lane, base_cost: null }])).toBe(false);
  });
});
