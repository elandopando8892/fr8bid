import { describe, expect, it } from "vitest";
import { aceptarLectura, monedasEnTexto, monedasJuntoATarifa, tarifaEnTexto } from "../src/dominio/lectura";

// Paquete R2 de la revisión del 28-nov-2026: la IA no inventa centavos ni moneda.
const rutas = [{ id: "r1", numero: 1, origen: "Laredo", destino: "Monterrey" }] as any;
const leer = (texto: string, oferta: Record<string, unknown>) => aceptarLectura(texto, rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", ...oferta }] }).ofertas[0];

describe("lectura con IA: tarifa y moneda sostenidas por el texto", () => {
  it("los centavos tienen que estar en el texto", () => {
    expect(tarifaEnTexto(1750.5, "Nuestra tarifa es 1,750.50 USD")).toBe(true);
    expect(tarifaEnTexto(1750.5, "Nuestra tarifa es 1750,5 USD")).toBe(true);
    expect(tarifaEnTexto(1750.99, "Nuestra tarifa es 1750 USD")).toBe(false);
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1,750 USD")).toBe(true);
    // Al revés tampoco: si el texto trae centavos, la IA no los puede perder.
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1750.50 USD")).toBe(false);
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1,750.50 USD")).toBe(false);
    expect(tarifaEnTexto(1750, "1750. Saludos")).toBe(true);
    // Cuarta ronda de Codex: centavos en cero sí respaldan el entero.
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1,750.00 USD")).toBe(true);
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1750,0 USD")).toBe(true);
    expect(leer("Tarifa 1750 USD", { tarifa: 1750.99, moneda: "USD" }).tarifa).toBeNull();
  });

  it("si el texto dice pesos, la IA no la convierte en dólares", () => {
    const o = leer("Les cotizo 17,500 pesos más IVA", { tarifa: 17500, moneda: "USD" });
    expect(o.tarifa).toBe(17500);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/elige la moneda a mano/);
    expect(leer("Les cotizo 17,500 MXN", { tarifa: 17500, moneda: "MXN" }).moneda).toBe("MXN");
  });

  it("sin moneda en el texto, la que supone la IA queda marcada para confirmar", () => {
    const o = leer("Les cotizo $1,750 all in", { tarifa: 1750, moneda: "USD" });
    expect(o.moneda).toBe("USD");
    expect(o.dudas.join(" ")).toMatch(/la IA supuso USD/);
  });

  it("reconoce cómo escriben la moneda los carriers", () => {
    expect([...monedasEnTexto("1,750 dlls")]).toEqual(["USD"]);
    expect([...monedasEnTexto("1,750 dólares")]).toEqual(["USD"]);
    expect([...monedasEnTexto("17,500 M.N.")]).toEqual(["MXN"]);
    expect([...monedasEnTexto("17,500 m.n. o 1,000 usd")].sort()).toEqual(["MXN", "USD"]);
    expect(monedasEnTexto("$1,750 all in").size).toBe(0);
  });

  it("una tarifa de la IA con más de dos decimales no se acepta (hallazgo de Codex)", () => {
    const o = leer("Tarifa 1,750.50 USD", { tarifa: 1750.504, moneda: "USD" });
    expect(o.tarifa).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/captúralo a mano/);
  });

  it("con adjunto, la moneda supuesta sigue marcada para confirmar con el archivo", () => {
    const o = aceptarLectura("Va la cotización adjunta, 1750", rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD" }] }, true).ofertas[0];
    expect(o.moneda).toBe("USD");
    expect(o.dudas.join(" ")).toMatch(/quizá del adjunto/);
  });
});



describe("séptima ronda de Codex: la moneda va con la tarifa, no con otro importe del correo", () => {
  it("«el año pasado 3,000 USD; nueva tarifa 1,750» no deja 1,750 en dólares sin preguntar", () => {
    const o = leer("El año pasado pagamos 3,000 USD; nueva tarifa 1,750, moneda por confirmar", { tarifa: 1750, moneda: "USD" });
    expect(o.tarifa).toBe(1750);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/no junto a 1750/);
  });
  it("la moneda pegada al importe sí cuenta", () => {
    expect([...monedasJuntoATarifa(1750, "Tarifa 1,750 USD all in")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(1750, "USD 1,750 por viaje")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(1750.5, "$1,750.50 dlls")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(17500, "MXN $17,500 más IVA")]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1750, "3,000 USD; nueva tarifa 1,750")]).toEqual([]);
    expect(leer("Nuestra tarifa es 1,750 USD", { tarifa: 1750, moneda: "USD" }).moneda).toBe("USD");
  });
});

describe("octava ronda: la moneda corresponde al importe completo", () => {
  it("no toma USD del entero anterior para una nueva tarifa con centavos MXN", () => {
    const texto = "Anterior 1750 USD; nueva tarifa 1750.50 MXN";
    expect([...monedasJuntoATarifa(1750.5, texto)]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1750, texto)]).toEqual(["USD"]);
    expect(leer(texto, { tarifa: 1750.5, moneda: "USD" })).toMatchObject({ tarifa: 1750.5, moneda: null });
    expect(leer(texto, { tarifa: 1750.5, moneda: "MXN" })).toMatchObject({ tarifa: 1750.5, moneda: "MXN" });
  });

  it("no elige moneda si el mismo importe exacto aparece con dos", () => {
    const texto = "$1,750.00 USD, o MXN $1.750,00";
    expect([...monedasJuntoATarifa(1750, texto)].sort()).toEqual(["MXN", "USD"]);
    for (const moneda of ["USD", "MXN"]) {
      const oferta = leer(texto, { tarifa: 1750, moneda });
      expect(oferta.moneda).toBeNull();
      expect(oferta.dudas.join(" ")).toMatch(/aparece con más de una moneda/);
    }
    expect([...monedasJuntoATarifa(1750, "Histórico en USD. Nueva tarifa: 1750")]).toEqual([]);
    expect([...monedasJuntoATarifa(1750, "USD\n1750")]).toEqual([]);
    expect([...monedasJuntoATarifa(1750.5, "1750 USD 1750.50")]).toEqual([]);
  });

  it("no redondea un importe que no admite centavos ni toma un fragmento de otro", () => {
    expect(tarifaEnTexto(17200.567, "17200.57 USD")).toBe(false);
    expect(tarifaEnTexto(17200.57, "17200.567 USD")).toBe(false);
    expect(tarifaEnTexto(1750.5, "1750.50.75 USD")).toBe(false);
    expect(tarifaEnTexto(1750.5, "251750.5 USD")).toBe(false);
    expect(tarifaEnTexto(1750.5, "-1750.50 USD")).toBe(false);
    expect(tarifaEnTexto(125, "0,125 USD")).toBe(false);
    expect(tarifaEnTexto(50, ".50 USD")).toBe(false);
    expect([...monedasJuntoATarifa(1750.5, "MXN $1.750,5")]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1750.5, "1 750,50 M.N.")]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1, "1 dólar")]).toEqual(["USD"]);
    expect(leer("Tarifa 1750.50MXN", { tarifa: 1750.5, moneda: "USD" }).moneda).toBeNull();
  });

  it("un adjunto no permite conservar una moneda que contradice el mismo importe en el cuerpo", () => {
    const texto = "Anterior 1750 USD; nueva tarifa 1750.50 MXN";
    const lectura = aceptarLectura(texto, rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", tarifa: 1750.5, moneda: "USD" }] }, true);
    expect(lectura.ofertas[0]).toMatchObject({ tarifa: 1750.5, moneda: null });
  });
});
