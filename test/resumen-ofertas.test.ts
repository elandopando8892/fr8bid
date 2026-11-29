import { describe, expect, it } from "vitest";
import { detalle as mapearDetalle } from "../src/cliente/mapear";
import { hojaComparativo } from "../src/dominio/exportar";
import { propuestaPrimarios } from "../src/dominio/recorrido";
import { proyeccionLoads } from "../src/dominio/loads";
import { propuestaDelEvento } from "../src/dominio/propuesta";
import { dentroDeObjetivo, masBajaComparable, modelosMixtos, ofertasOrdenadas, rangoRutas, respaldosDisponibles, resumenPorRuta } from "../src/dominio/resumenOfertas";
import type { Detalle, OfertaVersion, Participacion, Ruta } from "../src/dominio/tipos";

const version = (allIn: number, modelo = "cost_plus", vigencia: string | null = "2026-12-11"): OfertaVersion => ({
  numero: 1, tarifaAllIn: allIn, moneda: "USD", modeloComercial: modelo, carrierSharePct: null, margenPct: null,
  capacidadSemanal: null, transitoDias: null, vigenteHasta: vigencia, esFinal: true, fuente: "captura_equipo",
  actor: "equipo", nota: null, creadaEn: "2026-11-13T00:00:00Z", huella: `h${allIn}`
});
const oferta = (carrierId: string, v: OfertaVersion): Participacion => ({
  id: `${carrierId}-${v.tarifaAllIn}`, carrierId, carrier: carrierId.toUpperCase(), correo: null, carrierBloqueado: false,
  estado: "oferto" as Participacion["estado"], rubros: {}, condiciones: {}, versiones: [v], rol: null, motivo: null,
  adjudicada: null, entregadaEn: null, vistaEn: null, respondioEn: null
});
const ruta = (numero: number, objetivo: number | null, ps: Participacion[]): Ruta => ({
  id: `r${numero}`, numero, origen: "Tultitlán, MX", destino: "Albany, GA", equipo: "Dry Van", volumenSemanal: null,
  objetivo, moneda: "USD", desiertaMotivo: null, condiciones: [], participaciones: ps
});
const detalle = (rutas: Ruta[]): Detalle => ({
  evento: { id: "e", folio: "RFx1", nombre: "S3", shipper: "Owen Illinois", estado: "cerrado", plazo: "2026-11-20", prueba: false },
  rutas, avisos: [], recibo: null
});

describe("resumen de ofertas arriba de las rutas", () => {
  it("permite elegir cualquier respaldo elegible y solo sugiere el menor entre tarifas comparables", () => {
    const titular = { ...oferta("titular", version(99)), rol: "primario" as const };
    const a = oferta("alfa", version(1200.50)), z = oferta("zeta", version(1100.75));
    const otraDelTitular = oferta("titular", version(80));
    const sinOferta = { ...oferta("vacia", version(0)), versiones: [] };
    const r = ruta(1, null, [z, titular, a, otraDelTitular, sinOferta]);
    expect(respaldosDisponibles(r)).toEqual({ opciones: [z, a], sugerida: z });
    z.versiones[0].moneda = "MXN";
    expect(respaldosDisponibles(r)).toEqual({ opciones: [a, z], sugerida: null });
    z.rol = "respaldo";
    expect(respaldosDisponibles(r)).toBeNull();
  });

  it("un respaldo archivado permite elegir otro hasta que haya un respaldo activo", () => {
    const titular = { ...oferta("titular", version(100)), rol: "primario" as const };
    const archivado = { ...oferta("anterior", version(90)), rol: "respaldo" as const, estado: "excluida" as const };
    const candidata = oferta("candidata", version(110));
    const r = ruta(1, null, [archivado, titular, candidata]);
    expect(respaldosDisponibles(r)).toEqual({ opciones: [candidata], sugerida: candidata });
    r.participaciones.push({ ...oferta("actual", version(120)), rol: "respaldo" });
    expect(respaldosDisponibles(r)).toBeNull();
  });

  it("requiere un titular activo y usa su moneda aunque aparezca primero otro archivado", () => {
    const archivado = { ...oferta("anterior", { ...version(90), moneda: "MXN" }), rol: "primario" as const, estado: "excluida" as const };
    const candidata = oferta("candidata", version(110));
    const r = ruta(1, null, [archivado, candidata]);
    expect(respaldosDisponibles(r)).toBeNull();
    r.participaciones.push({ ...oferta("actual", version(100)), rol: "primario" });
    expect(respaldosDisponibles(r)).toEqual({ opciones: [candidata], sugerida: candidata });
  });

  it.each([
    [undefined, undefined],
    [null, "USD"],
    [" usd ", ""],
    ["USD", "   "],
  ])("preserva la moneda sin declarar desde Rateware (ruta %s, ofertas %s)", (monedaRuta, monedaOferta) => {
    const invitacion = (nombre: string, precio: number) => ({
      id: nombre, vendor_id: nombre, vendors: { vendor_name: nombre }, invitation_status: "quoted",
      bid_rate: precio, currency: "USD", bid_currency: monedaOferta, commercial_model: "brokerage", valid_through: "2027-01-01",
      responded_at: "2026-11-20T00:00:00Z",
    });
    const titular = {
      ...invitacion("Titular", 100), award_role: "primary", awarded_at: "2026-11-21T00:00:00Z", rateware_closeout_at: "2026-11-22T00:00:00Z",
    };
    const d = mapearDetalle({
      event: { id: "sintetico", status: "closed" },
      lanes: [{ id: "ruta", origin: "A", destination: "B", currency: monedaRuta, target_rate: 95,
        invitations: [titular, invitacion("Zeta", 80), invitacion("Alfa", 120)] }],
    });
    const [r] = d.rutas;
    const [t] = r.participaciones;
    const codigoOferta = monedaOferta?.trim() || null;
    expect(r.moneda).toBe(monedaRuta?.trim().toUpperCase() || null);
    expect(t.versiones[0].moneda).toBe(codigoOferta);
    expect(respaldosDisponibles(r)?.sugerida).toBeNull();
    expect(respaldosDisponibles(r)?.opciones.map(p => p.carrier)).toEqual(["Alfa", "Zeta"]);
    expect(masBajaComparable(r)).toBeNull();
    expect(dentroDeObjetivo(80, r.objetivo, codigoOferta, r.moneda)).toBe(false);
    expect(resumenPorRuta(d)[0]).toMatchObject({ ofertas: 3, masBaja: null, contraObjetivo: null, porArriba: false });

    const filas = hojaComparativo(d, false).filas.slice(1);
    if (!codigoOferta) {
      expect(filas.map(f => [f[6], f[7], f[8], f[9]])).toEqual([[null, "Alfa", 120, null], [null, "Titular", 100, null], [null, "Zeta", 80, null]]);
      expect(hojaComparativo(d, true).filas.slice(1).map(f => f[7])).toEqual([null, null, null]);
      expect(propuestaDelEvento(d).faltan).toContainEqual({ numero: 1, motivo: "la oferta adjudicada no tiene moneda declarada" });
      expect(proyeccionLoads(d, t.id)).toBeNull();
    } else {
      // Con moneda conocida entre ofertas, sí se pueden ordenar entre sí en el Excel.
      expect(filas.map(f => [f[6], f[7], f[9]])).toEqual([[1, "Zeta", "USD"], [2, "Titular", "USD"], [3, "Alfa", "USD"]]);
    }
    t.rol = null;
    expect(propuestaPrimarios(d, { rol: "admin", hoy: "2026-11-23", entrega: { estado: "sin_preparar", operationId: null, error: null } })[0].p).toBeNull();
  });

  it("usa la moneda acreditada en cada revisión sin trasladarla entre versiones", () => {
    const d = mapearDetalle({
      event: { id: "evento", status: "open" },
      lanes: [{ id: "ruta", currency: "USD", invitations: [{ id: "p", bid_rate: 130, currency: "USD", bid_currency: "CAD", bid_revisions: [
        { revision: 1, bid_rate: 101, currency: "USD" },
        { revision: 2, bid_rate: 112, currency: "USD", bid_currency: "MXN" },
        { revision: 3, bid_rate: 130, currency: "USD", bid_currency: null }
      ] }] }]
    });
    expect(d.rutas[0].participaciones[0].versiones.map(v => [v.tarifaAllIn, v.moneda])).toEqual([[101, null], [112, "MXN"], [130, null]]);
  });

  it("una fila por ruta con la más baja, contra objetivo y vigencia", () => {
    const d = detalle([
      ruta(1, 4000, [oferta("mj", version(4365.36)), oferta("omega", version(4505, "cost_plus", null))]),
      ruta(2, 2100, [oferta("jpi", version(2370, "cost_plus", null))]),
      ruta(3, 3000, [])
    ]);
    const r = resumenPorRuta(d);
    expect(r.map((x) => [x.ruta.numero, x.ofertas, x.masBaja?.p.carrier ?? null, x.contraObjetivo, x.masBaja?.sinVigencia ?? null])).toEqual([
      [1, 2, "MJ", 9, false],
      [2, 1, "JPI", 13, true],
      [3, 0, null, null, null]
    ]);
  });

  it("avisa cuando un carrier cotiza con modelos distintos", () => {
    const d = detalle([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ruta(n, 5000, [oferta("select", version(5000 + n, n <= 6 ? "brokerage" : "cost_plus")), oferta("mj", version(4000 + n))])));
    const m = modelosMixtos(d);
    expect(m).toHaveLength(1);
    expect(m[0].carrier).toBe("SELECT");
    expect(m[0].modelos.map((x) => rangoRutas(x.rutas))).toEqual(["1–6", "7, 8"]);
  });

  it("«mejor» solo en el objetivo o por debajo", () => {
    expect(dentroDeObjetivo(3900, 4000)).toBe(true);
    expect(dentroDeObjetivo(4000, 4000)).toBe(true);
    expect(dentroDeObjetivo(4365, 4000)).toBe(false);
    expect(dentroDeObjetivo(4365, null)).toBe(true);
    // Sin redondear: 4,010 contra 4,000 ya está por arriba.
    expect(dentroDeObjetivo(4010, 4000)).toBe(false);
    // Otra moneda que la ruta: no se compara.
    expect(dentroDeObjetivo(3000, 4000, "MXN", "USD")).toBe(false);
  });

  it("marca la más baja vencida con la misma fecha que el candado", () => {
    const d = detalle([ruta(1, 4000, [oferta("mj", version(3900, "cost_plus", "2026-11-10"))])]);
    expect(resumenPorRuta(d, "2026-11-22")[0].masBaja?.vencida).toBe(true);
    expect(resumenPorRuta(d, "2026-11-05")[0].masBaja?.vencida).toBe(false);
  });

  it("solo compara importes en la moneda de la ruta", () => {
    const mxn = { ...version(15000), moneda: "MXN" };
    const d = detalle([ruta(1, 1000, [oferta("mx", mxn), oferta("us", version(1010))])]);
    const [r] = resumenPorRuta(d);
    expect(r.ofertas).toBe(2);
    expect(r.otraMoneda).toBe(1);
    expect(r.masBaja?.p.carrier).toBe("US");
    expect(r.porArriba).toBe(true);
    expect(r.contraObjetivo).toBe(1);
  });

  it("la tabla de la ruta no ordena entre monedas: la mejor es la más baja en la moneda de la ruta", () => {
    const mxn = { ...version(900), moneda: "MXN" };
    const r = ruta(1, 1000, [oferta("mx", mxn), oferta("us2", version(1200)), oferta("us", version(1010))]);
    expect(ofertasOrdenadas(r).map((p) => p.carrier)).toEqual(["US", "US2", "MX"]);
    expect(masBajaComparable(r)?.carrier).toBe("US");
    // Solo ofertas en otra moneda: ninguna es «mejor».
    expect(masBajaComparable(ruta(2, 1000, [oferta("mx", mxn), oferta("mx2", { ...version(800), moneda: "MXN" })]))).toBeNull();
    // Una en la moneda de la ruta y otra en otra moneda: no hay con qué compararla.
    expect(masBajaComparable(ruta(4, 1000, [oferta("us", version(1010)), oferta("mx", mxn)]))).toBeNull();
    // Una sola oferta: no hay con qué compararla.
    expect(masBajaComparable(ruta(3, 1000, [oferta("us", version(1010))]))).toBeNull();
  });
});
