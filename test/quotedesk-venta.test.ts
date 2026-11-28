import { describe, expect, it } from "vitest";
import { computeLane } from "@/features/quotedesk/calc";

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
