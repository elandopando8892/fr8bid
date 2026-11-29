import { describe, expect, it } from "vitest";
import type { ResumenEvento } from "../src/dominio/tipos";
import { folioCorto, grupoDe, nombreEvento, porUrgencia, resumenRutas, shipperAparte } from "../src/ui/eventosVista";
import { dinero, dineroOferta } from "../src/ui/comun";

const ev = (x: Partial<ResumenEvento>): ResumenEvento => ({ id: "e", folio: "RFx-1", nombre: "Evento", shipper: "Owens Illinois", estado: "abierto", plazo: "2026-11-10", prueba: false, rutas: [], ofertas: 0, participaciones: 0, ...x });

describe("presentación de eventos en Hoy y Eventos", () => {
  it("resume varias rutas sin repetirlas", () => {
    expect(resumenRutas(["Monterrey, NL → Dallas, TX · Dry Van"])).toBe("Monterrey, NL → Dallas, TX");
    expect(resumenRutas(["Monterrey, NL → Albany, GA", "Tultitlán, MX → Houston, TX", "Tultitlán, MX → Trenton, OH", "Tultitlán, MX → Windsor, CO"])).toBe("Monterrey, Tultitlán → Albany, Houston +2");
  });
  it("nombra los spots que Rateware dejó sin ruta", () => {
    expect(nombreEvento(ev({ nombre: "Spot — → — · 2026-10-28", shipper: "David Luna" }))).toBe("David Luna · spot sin ruta");
    expect(nombreEvento(ev({ nombre: "Tradeco · Q-1011" }))).toBe("Tradeco · Q-1011");
  });
  it("separa pruebas y borradores vencidos de lo que te toca", () => {
    const hoy = "2026-11-04";
    expect(grupoDe(ev({ estado: "borrador", plazo: "2026-10-01" }), hoy, true)).toBe("borradores_viejos");
    expect(grupoDe(ev({ estado: "borrador", plazo: "2026-11-10" }), hoy, true)).toBe("te_toca");
    expect(grupoDe(ev({ estado: "cerrado", prueba: true }), hoy, true)).toBe("pruebas");
    expect(grupoDe(ev({ estado: "abierto", ofertas: 1, participaciones: 4 }), hoy, true)).toBe("carriers");
    expect(grupoDe(ev({ estado: "adjudicado" }), hoy, true)).toBe("entregados");
    expect(grupoDe(ev({ estado: "cerrado" }), hoy, false)).toBeNull();
  });
  it("lo urgente primero: adjudicar antes que publicar", () => {
    const xs = [ev({ id: "b", estado: "borrador" }), ev({ id: "c", estado: "cerrado", plazo: "2026-12-01", ofertas: 3 })].sort(porUrgencia);
    expect(xs.map((x) => x.id)).toEqual(["c", "b"]);
  });
  it("al adjudicar, el que cerró más reciente va primero (O-I antes que septiembre)", () => {
    const xs = [ev({ id: "sep", estado: "cerrado", plazo: "2026-09-30", ofertas: 2 }), ev({ id: "oi", estado: "cerrado", plazo: "2026-11-20", ofertas: 5 })].sort(porUrgencia);
    expect(xs.map((x) => x.id)).toEqual(["oi", "sep"]);
    const pub = [ev({ id: "dic", estado: "borrador", plazo: "2026-12-15" }), ev({ id: "nov", estado: "borrador", plazo: "2026-11-30" })].sort(porUrgencia);
    expect(pub.map((x) => x.id)).toEqual(["nov", "dic"]);
  });
});

describe("un mismo nombre y folio legible (recorrido 22-nov)", () => {
  it("acorta el folio con UUID de los eventos creados desde el chat", () => {
    expect(folioCorto("FR8-ec3eecfc-8424-4b39-a859-79a8190f4781")).toBe("FR8-EC3EECFC");
    expect(folioCorto("RFx09302601")).toBe("RFx09302601");
  });
  it("el shipper va aparte solo si existe y el nombre no lo dice", () => {
    const base = { folio: "RFx1", nombre: "S3 | FTL D2D Crossborder Exports", shipper: "Owen Illinois" };
    expect(nombreEvento(base)).toBe("S3 | FTL D2D Crossborder Exports");
    expect(shipperAparte(base)).toBe("Owen Illinois");
    expect(shipperAparte({ ...base, shipper: "—" })).toBeNull();
    expect(shipperAparte({ ...base, nombre: "PRIMA Manufacturing | Flatbed", shipper: "prima manufacturing" })).toBeNull();
  });
});

describe("dinero", () => {
  it("dos decimales cuando hay centavos, ninguno si es entero", () => {
    expect(dineroOferta(17.125, null)).toBe("17.125 (moneda sin declarar)");
    expect(dineroOferta(17.125, "CAD")).toBe("17.125 CAD");
    expect(dineroOferta(17.5, "CAD")).toBe("17.50 CAD");
    expect(dinero(17.125, "CAD")).toBe("17.13 CAD");
    expect(dinero(4501.7)).toBe("4,501.70 USD");
    expect(dinero(4000)).toBe("4,000 USD");
    expect(dinero(null)).toBe("—");
  });
});
