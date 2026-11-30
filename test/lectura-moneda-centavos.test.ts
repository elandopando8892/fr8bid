import { describe, expect, it } from "vitest";
import { aceptarLectura, monedasEnTexto, monedasJuntoATarifa, tarifaEnTexto } from "../src/dominio/lectura";

// Paquete R2 de la revisión del 28-nov-2026: la IA no inventa centavos ni moneda.
const rutas = [{ id: "r1", numero: 1, origen: "Laredo", destino: "Monterrey" }] as any;
const leer = (texto: string, oferta: Record<string, unknown>) => aceptarLectura(texto, rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", ...oferta }] }).ofertas[0];

describe("lectura con IA: tarifa y moneda sostenidas por el texto", () => {
  it.each(["1.250", "1,250"])("pide aclarar los miles o centavos de %s antes de capturar", (importe) => {
    for (const tarifa of [1250, 1.25]) {
      const texto = `Nuestra tarifa es ${importe} USD.`;
      expect(tarifaEnTexto(tarifa, texto)).toBe(false);
      expect([...monedasJuntoATarifa(tarifa, texto)]).toEqual([]);
      for (const conAdjuntos of [false, true]) {
        const entrada = { ofertas: [{ ruta_id: "r1", tarifa, moneda: "USD", cita: texto }] };
        const oferta = aceptarLectura(texto, rutas, entrada, conAdjuntos).ofertas[0];
        expect(oferta).toMatchObject({ tarifa: null, moneda: null });
        expect(oferta.dudas.join(" ")).toMatch(/miles o decimales/);
      }
    }
  });

  it.each([
    ["1 250", 1250], ["1,250.00", 1250], ["1.250,00", 1250],
    ["1.25", 1.25], ["1,25", 1.25], ["1,250.75", 1250.75], ["1.250,75", 1250.75],
  ] as const)("conserva un importe sin ambigüedad: %s", (texto, tarifa) => {
    expect(leer(`Tarifa ${texto} USD`, { tarifa, moneda: "USD" })).toMatchObject({ tarifa, moneda: "USD" });
  });

  it.each([
    "1750 dólares australianos", "dólar australiano 1750", "Australian dollars 1750",
    "1750 dólares de Australia", "1750 dollars (AUD)", "1750 AUD", "A$1750",
    "New Zealand dollars 1750", "1750 dólares neozelandeses", "1750 SGD", "Hong Kong dollar 1750",
  ])("una denominación extranjera de dólar no acredita USD: %s", (texto) => {
    expect([...monedasJuntoATarifa(1750, texto)]).toEqual(["otra moneda"]);
    const oferta = leer(texto, { tarifa: 1750, moneda: "USD" });
    expect(oferta).toMatchObject({ tarifa: 1750, moneda: null });
    expect(oferta.dudas.join(" ")).toMatch(/otra moneda/);
  });

  it.each(["1750 dólares estadounidenses", "US dollars 1750", "dólares de Estados Unidos 1750"])(
    "conserva la denominación explícita estadounidense: %s", (texto) => {
      expect(leer(texto, { tarifa: 1750, moneda: "USD" })).toMatchObject({ tarifa: 1750, moneda: "USD", monedaVerificada: true });
    }
  );

  it("los centavos tienen que estar en el texto", () => {
    expect(tarifaEnTexto(1750.5, "Nuestra tarifa es 1,750.50 USD")).toBe(true);
    expect(tarifaEnTexto(1750.5, "Nuestra tarifa es 1750,5 USD")).toBe(true);
    expect(tarifaEnTexto(1750.99, "Nuestra tarifa es 1750 USD")).toBe(false);
    expect(tarifaEnTexto(1750, "Nuestra tarifa es 1750 USD")).toBe(true);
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
    const o = leer("Les cotizo 17500 pesos más IVA", { tarifa: 17500, moneda: "USD" });
    expect(o.tarifa).toBe(17500);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/elige la moneda a mano/);
    expect(leer("Les cotizo 17500 MXN", { tarifa: 17500, moneda: "MXN" })).toMatchObject({ moneda: "MXN", monedaVerificada: true });
  });

  it("sin moneda en el texto, la que supone la IA queda marcada para confirmar", () => {
    const o = leer("Les cotizo $1750 all in", { tarifa: 1750, moneda: "USD" });
    expect(o.moneda).toBe("USD");
    expect(o.monedaVerificada).toBeUndefined();
    expect(o.dudas.join(" ")).toMatch(/la IA supuso USD/);
  });

  it("reconoce cómo escriben la moneda los carriers", () => {
    expect([...monedasEnTexto("1750 dlls")]).toEqual([]);
    expect([...monedasEnTexto("1750 dólares")]).toEqual([]);
    expect([...monedasEnTexto("17500 M.N.")]).toEqual([]);
    expect([...monedasEnTexto("17500 m.n. o 1000 usd")]).toEqual(["USD"]);
    expect(monedasEnTexto("$1750 all in").size).toBe(0);
  });

  it.each([
    ["1750 dólares", "USD"], ["dollars 1750", "USD"], ["1750 dólares jamaiquinos", "USD"],
    ["1750 pesos", "MXN"], ["pesos 1750", "MXN"], ["1750 pesos isleños", "MXN"],
    ["1750 dlls", "USD"], ["1750 M.N.", "MXN"], ["pesos 1750 USD", "USD"],
    ["MXN 1750 dollars", "MXN"], ["Anterior 1750 USD. Nueva tarifa 1750 dólares", "USD"],
    ["USD 1750 dólares jamaiquinos", "USD"], ["USD 1750 island dollars", "USD"],
  ] as const)("una etiqueta genérica no acredita la divisa: %s", (importe, moneda) => {
    const texto = `Nuestra tarifa es ${importe}`;
    for (const conAdjuntos of [false, true]) {
      const entrada = { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda, cita: texto }] };
      const oferta = aceptarLectura(texto, rutas, entrada, conAdjuntos).ofertas[0];
      expect(oferta).toMatchObject({ tarifa: 1750, moneda: null });
      expect(oferta.monedaVerificada).toBeUndefined();
      expect(oferta.dudas.join(" ")).toMatch(/elige|elígela/);
    }
  });

  it.each([
    ["1750 pesos mexicanos", "MXN"], ["Mexican pesos 1750", "MXN"], ["pesos de México 1750", "MXN"],
    ["pesos 1750 MXN", "MXN"], ["USD 1750 dollars", "USD"], ["US$1750", "USD"],
  ] as const)("un código o país explícito permite acreditar: %s", (importe, moneda) => {
    const texto = `Nuestra tarifa es ${importe}`;
    for (const conAdjuntos of [false, true]) {
      const entrada = { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda, cita: texto }] };
      expect(aceptarLectura(texto, rutas, entrada, conAdjuntos).ofertas[0]).toMatchObject({ tarifa: 1750, moneda, monedaVerificada: true });
    }
  });

  it.each([
    "1750 USD, o MXN", "USD, o MXN 1750", "1750 USD, o\nMXN", "USD,\n o MXN 1750", "1750 USD o MXN", "USD/MXN 1750", "1750 MXN, USD", "USD or MXN 1750", "1750 USD o USD o MXN", "1750 USD o pesos",
    "USD o\nMXN 1750", "USD\n  o MXN 1750", "1750 USD o\r\n  MXN", "1750 USD\n or MXN",
  ])(
    "requiere elegir entre denominaciones del mismo importe: %s", (importe) => {
      const texto = `Nuestra tarifa es ${importe}`;
      for (const moneda of ["USD", "MXN"]) {
        for (const conAdjuntos of [false, true]) {
          const entrada = { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda, cita: texto }] };
          const oferta = aceptarLectura(texto, rutas, entrada, conAdjuntos).ofertas[0];
          expect(oferta).toMatchObject({ tarifa: 1750, moneda: null });
          expect(oferta.monedaVerificada).toBeUndefined();
        }
      }
    }
  );

  it.each(["1750 USD o MXN 2000", "1750 USD / MXN $2000", "1750 USD y 2000 MXN", "1750 USD o\nMXN 2000"])(
    "conserva la moneda específica cuando cada alternativa aporta su cifra: %s", (texto) => {
      expect(leer(texto, { tarifa: 1750, moneda: "USD" })).toMatchObject({ moneda: "USD", monedaVerificada: true });
      expect(leer(texto, { tarifa: 2000, moneda: "MXN" })).toMatchObject({ moneda: "MXN", monedaVerificada: true });
    }
  );

  it.each([
    ["Otra ruta en USD\nMXN 1750", "MXN"], ["1750 USD\nMXN para otra ruta", "USD"],
    ["USD o\n\nMXN 1750", "MXN"], ["1750 USD.\nOtras tarifas en MXN", "USD"],
    ["1750 USD,\nMXN para otra ruta", "USD"],
  ] as const)("la moneda de otra línea sin una alternativa contigua no modifica la oferta: %s", (texto, moneda) => {
    expect(leer(texto, { tarifa: 1750, moneda })).toMatchObject({ tarifa: 1750, moneda, monedaVerificada: true });
  });

  it("una tarifa de la IA con más de dos decimales no se acepta (hallazgo de Codex)", () => {
    const o = leer("Tarifa 1,750.50 USD", { tarifa: 1750.504, moneda: "USD" });
    expect(o.tarifa).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/captúralo a mano/);
  });

  it("con adjunto y sin cita, exige elegir la moneda aun si el importe está en el cuerpo", () => {
    const o = aceptarLectura("Va la cotización adjunta, 1750", rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD" }] }, true).ofertas[0];
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/moneda.*archivo adjunto.*elígela/);
  });
});



describe("séptima ronda de Codex: la moneda va con la tarifa, no con otro importe del correo", () => {
  it("«el año pasado 3000 USD; nueva tarifa 1750» no deja 1750 en dólares sin preguntar", () => {
    const o = leer("El año pasado pagamos 3000 USD; nueva tarifa 1750, moneda por confirmar", { tarifa: 1750, moneda: "USD" });
    expect(o.tarifa).toBe(1750);
    expect(o.moneda).toBeNull();
    expect(o.dudas.join(" ")).toMatch(/no junto a 1750/);
  });
  it("la moneda pegada al importe sí cuenta", () => {
    expect([...monedasJuntoATarifa(1750, "Tarifa 1750 USD all in")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(1750, "USD 1750 por viaje")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(1750.5, "$1,750.50 USD")]).toEqual(["USD"]);
    expect([...monedasJuntoATarifa(17500, "MXN $17500 más IVA")]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1750, "3000 USD; nueva tarifa 1750")]).toEqual([]);
    expect(leer("Nuestra tarifa es 1750 USD", { tarifa: 1750, moneda: "USD" }).moneda).toBe("USD");
  });
});

describe("octava ronda: la moneda corresponde al importe completo", () => {
  it.each(["1750 dólares canadienses", "Canadian dollars 1750", "1750 CAD", "C$1750", "1750 dólares de Canadá", "1750 dollars (CAD)", "1750 dollars CAD", "CAD dollars 1750"])(
    "pide revisar una tarifa canadiense en lugar de capturarla en USD: %s",
    (texto) => {
      const oferta = leer(texto, { tarifa: 1750, moneda: "USD" });
      expect(oferta).toMatchObject({ tarifa: 1750, moneda: null });
      expect(oferta.dudas.join(" ")).toContain("CAD");
    }
  );

  it("distingue una tarifa CAD de otra USD en el mismo correo, incluso con adjunto", () => {
    const texto = "Anterior 1700 USD; nueva tarifa 1750 dólares canadienses";
    for (const [tarifa, esperada] of [[1700, null], [1750, null]] as const) {
      const lectura = aceptarLectura(texto, rutas, { ofertas: [{ ruta_id: "r1", tarifa, moneda: "USD", cita: texto }] }, true);
      expect(lectura.ofertas[0]).toMatchObject({ tarifa, moneda: esperada });
    }
  });

  it("un adjunto no resuelve una etiqueta de moneda que queda entre dos importes del texto", () => {
    const texto = "Tarifa 1750 CAD 2000 USD";
    for (const conAdjuntos of [false, true]) {
      const leida = (tarifa: number) => aceptarLectura(texto, rutas, { ofertas: [{ ruta_id: "r1", tarifa, moneda: "USD", cita: texto }] }, conAdjuntos).ofertas[0];
      expect(leida(1750)).toMatchObject({ tarifa: 1750, moneda: null });
      expect(leida(2000)).toMatchObject({ tarifa: 2000, moneda: "USD" });
    }
  });

  it.each([
    ["Anterior 1750 USD; nueva tarifa 1750", null],
    ["Anterior 1750; nueva tarifa USD 1750", null],
    ["Ruta A: 1750 USD. Ruta B: $1750 sin confirmar", null],
    ["Anterior 1750 MXN. Nueva tarifa USD 1750", null],
    ["Anterior 1750 USD. Nueva tarifa: USD 1750", "USD"],
    ["Anterior 1700 MXN. Nueva tarifa: 1750 USD", "USD"],
  ] as const)("comprueba todas las apariciones, aun si la IA cita solo una: %s", (texto, esperada) => {
    for (const conAdjuntos of [false, true]) {
      const resultado = aceptarLectura(texto, rutas, { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD", cita: "1750 USD" }] }, conAdjuntos);
      const citaSoloHistorica = texto === "Anterior 1750 USD. Nueva tarifa: USD 1750";
      expect(resultado.ofertas[0]).toMatchObject({ tarifa: 1750, moneda: conAdjuntos && citaSoloHistorica ? null : esperada });
    }
  });

  it.each(["Tarifa en el PDF", "Anterior 1700 USD; va tarifa adjunta", "Anterior 1700 MXN; nuevo importe adjunto", "Anterior 1750 USD; nueva tarifa en adjunto"])(
    "exige cotejar y elegir la moneda de una oferta citada al adjunto: %s",
    (texto) => {
      const lectura = aceptarLectura(texto, rutas, { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD", cita: "Página 2 del PDF: tarifa nueva 1750 dólares" }] }, true);
      expect(lectura.ofertas[0]).toMatchObject({ tarifa: 1750, moneda: null });
      expect(lectura.ofertas[0].dudas).toContainEqual(expect.stringMatching(/moneda.*archivo adjunto.*elígela/));
    }
  );

  it.each([
    ["", null],
    ["La tarifa nueva está en el PDF", null],
    ["PDF, página 2: nueva tarifa 1750 USD", null],
    ["1750", null],
    ["Referencia en dólares", null],
    ["Nueva tarifa  1750\nUSD", "USD"],
  ] as const)("si hay adjunto, atribuye al cuerpo la cita entera, con importe y moneda: %s", (cita, esperada) => {
    const texto = "Referencia en dólares. Nueva tarifa 1750 USD. Adjunto el certificado de seguro.";
    const entrada = { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD", cita }] };
    const leida = aceptarLectura(texto, rutas, entrada, true).ofertas[0];
    expect(leida).toMatchObject({ tarifa: 1750, moneda: esperada });
    if (!esperada) expect(leida.dudas).toContainEqual(expect.stringMatching(/moneda.*archivo adjunto.*elígela/));
  });

  it.each([
    ["Anterior 1750 USD. La tarifa nueva está en PDF", "1750 USD", null],
    ["Cotizamos 1750 USD el mes pasado. Cotización adjunta", "1750 USD", null],
    ["Cotizamos 1750 USD en 2025. Te envío la propuesta vigente adjunta", "1750 USD", null],
    ["Previous rate: 1750 USD. Updated rate attached", "1750 USD", null],
    ["Nuestra tarifa actual es 1750 USD. Adjunto el certificado de seguro", "1750 USD", "USD"],
  ] as const)("solo acredita la oferta actual cuando también hay archivo: %s", (texto, cita, esperada) => {
    const entrada = { ofertas: [{ ruta_id: "r1", tarifa: 1750, moneda: "USD", cita }] };
    const o = aceptarLectura(texto, rutas, entrada, true).ofertas[0];
    expect(o).toMatchObject({ tarifa: 1750, moneda: esperada });
    if (!esperada) expect(o.dudas).toContainEqual(expect.stringMatching(/archivo adjunto.*elígela/));
  });

  it.each(["1750 pesos colombianos", "1750 pesos de Colombia", "Colombian pesos 1750", "1750 pesos (COP)", "1750 COP", "1750 pesos argentinos", "1750 Philippine pesos"])(
    "una denominación extranjera del peso exige confirmar importe y moneda: %s", (texto) => {
      const o = leer(texto, { tarifa: 1750, moneda: "MXN" });
      expect(o).toMatchObject({ tarifa: 1750, moneda: null });
      expect(o.dudas.join(" ")).toMatch(/otra moneda/);
      expect(leer("Tarifa 1750 pesos mexicanos", { tarifa: 1750, moneda: "MXN" }).moneda).toBe("MXN");
    }
  );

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
    expect([...monedasJuntoATarifa(1750.5, "1 750,50 MXN")]).toEqual(["MXN"]);
    expect([...monedasJuntoATarifa(1, "1 dólar")]).toEqual([]);
    expect(leer("Tarifa 1750.50MXN", { tarifa: 1750.5, moneda: "USD" }).moneda).toBeNull();
  });

  it("un adjunto no permite conservar una moneda que contradice el mismo importe en el cuerpo", () => {
    const texto = "Anterior 1750 USD; nueva tarifa 1750.50 MXN";
    const lectura = aceptarLectura(texto, rutas, { tipo: "oferta", ofertas: [{ ruta_id: "r1", tarifa: 1750.5, moneda: "USD" }] }, true);
    expect(lectura.ofertas[0]).toMatchObject({ tarifa: 1750.5, moneda: null });
  });
});
