import { describe, expect, it } from "vitest";
import { aceptarLectura } from "../src/dominio/lectura";

// Revisión con el arnés del 3-dic-2026: una divisa que la captura no admite nunca se precarga como USD.
const rutas = [{ id: "r1", numero: 1, origen: "A", destino: "B" }] as any;
const leer = (texto: string, moneda = "USD") =>
  aceptarLectura(texto, rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda, cita: texto }] }).ofertas[0];

describe("divisas que la captura no admite", () => {
  it.each([
    "Tarifa 1750 EUR", "Rate 1750 euros", "Rate 1750 GBP", "Rate 1750 pounds sterling", "Tarifa 1750 libras esterlinas",
    "1750 Swiss francs", "Rate 1750 CHF", "Tarifa 1750 quetzales", "Tarifa 1750 €", "Tarifa €1750", "Rate £ 1750", "Rate 1750£",
  ])("«%s» pide confirmar con el carrier y no precarga USD", (texto) => {
    const o = leer(texto);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/otra moneda/);
  });

  it.each([
    "Rate 1750 rupees", "Tarifa 1750 rupias", "Rate 1750 INR", "Rate 1750 dirhams", "Tarifa 1750 shekels", "Rate 1750 baht",
    "Rate 1750 zlotys", "Tarifa 1750 liras", "Rate 1750 THB", "Rate 1750 złotych", "Rate 1750 zlotych", "Rate 1750 RUB", "Tarifa 1750 rublos", "Rate 1750 dinars", "Rate 1750 krone", "Rate 1750 rupiahs", "Rate 1750 ringgits",
  ])("otras monedas por su nombre: «%s» queda sin moneda", (texto) => {
    const o = leer(texto);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/otra moneda/);
  });

  it("palabras comunes del correo no se confunden con una moneda", () => {
    for (const t of ["We can try 1750 USD", "Rate 1750 per load", "Tarifa 1750 por viaje, all-in", "Transit 3 days, 1750 USD"])
      expect(leer(t).dudas.join(" ")).not.toMatch(/otra moneda/);
  });

  it("un USD explícito junto a palabras comunes sigue verificado", () => {
    for (const t of ["We can try 1750 USD", "Transit 3 days, 1750 USD"]) expect(leer(t)).toMatchObject({ moneda: "USD", monedaVerificada: true });
  });

  it("«pounds» a secas es peso de carga y no una divisa", () => {
    expect(leer("Weight 1750 pounds").dudas.join(" ")).not.toMatch(/otra moneda/);
  });

  it("USD y MXN claros siguen verificados", () => {
    expect(leer("Rate 1750 USD")).toMatchObject({ moneda: "USD", monedaVerificada: true });
    expect(leer("Tarifa 1750 MXN", "MXN")).toMatchObject({ moneda: "MXN", monedaVerificada: true });
  });

  it.each(["Our rate is 1750 dollars of Australia", "Rate: 1750 Australian dollars", "Tarifa 1750 dólares de Australia"])(
    "«%s» nunca queda como USD",
    (texto) => {
      const o = leer(texto);
      expect(o.moneda).toBeNull();
      expect(o.monedaVerificada).toBeUndefined();
    }
  );
});
