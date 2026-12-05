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
    expect(texto).toMatch(/Nunca inventes, completes ni reutilices `frase_ok`/);
    // El «sí» va después de la vista previa y vale solo para ella.
    expect(texto).toMatch(/escrito después de esa vista previa/);
    expect(texto).toMatch(/Un «sí» vale para la vista previa que se mostró, nunca para la siguiente/);
    // Sin persona presente no se confirma, y la rutina corre como Operador (el servidor no detecta presencia).
    expect(texto).toMatch(/sin una persona presente \(rutina programada\), no confirmas nada/);
    expect(texto).toMatch(/Corre siempre con la cuenta del Operador \(agentes@heymarksman\.com\)/);
    expect(texto).toMatch(/el servidor no sabe si hay una persona presente/);
    // El borrador de evento se confirma con su propia herramienta.
    expect(texto).toContain("`confirmar_creacion_evento(`");
    // El Operador no prepara lo que es del Administrador.
    expect(texto).toMatch(/«Revisado», la tanda de envío, el plazo y la reapertura son del Administrador/);
  });

  it("fr8bid-rutina-diaria no prepara ni confirma nada", () => {
    const texto = leer("fr8bid-rutina-diaria");
    expect(texto).not.toContain("preparar_");
    expect(texto).not.toContain("confirmar(");
    expect(texto).toMatch(/Solo lectura/);
    expect(texto).toMatch(/no prueba que estén todos los eventos/);
    for (const estado of ["abierto", "cerrado", "adjudicado"]) expect(texto, estado).toContain(`eventos(estado="${estado}")`);
    expect(texto).toContain("`verificar_adjudicacion`");
    expect(texto).toMatch(/`respuestas_consultadas=false`.*cobertura incompleta/);
    // Cerrados y adjudicados: verificar_adjudicacion paginado, con todos los problemas por ruta.
    expect(texto).toMatch(/Por cada cerrado o adjudicado llama `verificar_adjudicacion` y pagina con `siguiente_offset`/);
    expect(texto).toMatch(/reporta por ruta todos sus `problemas`/);
    // respuestas_evento no trae el texto: la rutina no afirma qué dicen.
    expect(texto).toMatch(/solo da canal y fecha/);
  });
});
