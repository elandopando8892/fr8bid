import { describe, expect, it } from "vitest";
import { revisarCondiciones } from "../src/dominio/recorrido";

// Paquete R2 de la revisión del 28-nov-2026: «No aplica» en una condición obligatoria no la cumple.
const ruta = (obligatoria: boolean) => ({ condiciones: [{ clave: "gps", etiqueta: "GPS en tiempo real", obligatoria, revision: 1 }] }) as any;
const part = (estado: string) => ({ condiciones: { gps: { estado, revision: 1 } } }) as any;

describe("condiciones de la ruta", () => {
  it("«No aplica» en una obligatoria bloquea hasta confirmarla", () => {
    expect(revisarCondiciones(ruta(true), part("no_aplica"))).toMatchObject({ bloquean: ["GPS en tiempo real"], cumplidas: 0 });
  });
  it("en una opcional solo se marca", () => {
    expect(revisarCondiciones(ruta(false), part("no_aplica"))).toMatchObject({ bloquean: [], marcadas: ["GPS en tiempo real"], cumplidas: 0 });
  });
  it("«De acuerdo» la cumple", () => {
    expect(revisarCondiciones(ruta(true), part("de_acuerdo"))).toMatchObject({ bloquean: [], cumplidas: 1 });
  });
});
