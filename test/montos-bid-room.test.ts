import { describe, expect, it } from "vitest";
import { offerProblems, parseAmount } from "@/features/bid-room/bidroom.service";
import { moneyExact } from "@/components/ui";

// Paquete R2 de la revisión del 28-nov-2026: «17,50» ya no se lee como 1 750.
describe("el monto que escribe el carrier", () => {
  it("entiende los formatos de México y de EE. UU. sin adivinar", () => {
    const casos: [string, number | null][] = [
      ["17200", 17200], ["17200.50", 17200.5], ["17,200", 17200], ["17 200", 17200], ["$ 1,750 USD", 1750],
      ["1,234.56", 1234.56], ["1.234,56", 1234.56], ["1,234,567", 1234567], ["1.234.567", 1234567],
      ["17,50", 17.5], ["17,5", 17.5], ["17.5", 17.5], ["", null], ["   ", null]
    ];
    for (const [texto, valor] of casos) expect([texto, parseAmount(texto)]).toEqual([texto, valor]);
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
});
