import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Rol de Procurement (paquete P2, 5-dic-2026): el manual nombra las skills de envío y
// adjudicación y la regla de frase_ok; la rutina sin persona presente es solo lectura.
const leer = (n: string) => readFileSync(`.claude/skills/${n}/SKILL.md`, "utf8");

describe("skills del rol de Procurement", () => {
  it("fr8bid-procurement remite a las skills de envío y adjudicación y exige el «sí» literal", () => {
    const texto = leer("fr8bid-procurement");
    for (const s of ["fr8bid-insistir", "fr8bid-invitar-tanda", "fr8bid-whatsapp-pendientes", "fr8bid-avisos-no-adjudicacion", "fr8bid-verificar-adjudicacion", "fr8bid-rutina-diaria"])
      expect(texto, s).toContain(s);
    expect(texto).toContain("frase_ok");
    expect(texto).toMatch(/Nunca inventes/);
    expect(texto).toMatch(/Operador/);
  });

  it("fr8bid-rutina-diaria no prepara ni confirma nada", () => {
    const texto = leer("fr8bid-rutina-diaria");
    expect(texto).not.toContain("preparar_");
    expect(texto).not.toContain("confirmar(");
    expect(texto).toMatch(/Solo lectura/);
  });
});
