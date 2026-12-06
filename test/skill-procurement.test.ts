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

  it("fr8bid-carriers-fuera-de-base busca con Fr8Growth sin escribir, enviar ni inventar CP", () => {
    const texto = leer("fr8bid-carriers-fuera-de-base");
    expect(leer("fr8bid-procurement")).toContain("fr8bid-carriers-fuera-de-base");
    expect(texto).toContain("`buscar_cobertura_ruta`");
    // La cobertura y la presencia en el evento se cuentan por ruta, no con Carrier fit del evento.
    expect(texto).toContain("`ofertas_evento(event_id, ruta_id)`");
    expect(texto).not.toContain("seguimiento_evento");
    // La caja sale de segmento.caja y lo que falta de la ruta se pide antes de buscar.
    expect(texto).toContain("`segmento.caja`");
    expect(texto).toMatch(/sin que el usuario haya dado su CP, pídelos antes de buscar; no los deduzcas/);
    // Los descartados se separan primero, tengan o no ID de Rateware, y nadie cuenta dos veces.
    expect(texto).toMatch(/clasifica primero los descartados/);
    expect(texto).toMatch(/tengan o no `rateware_vendor_id`\. No se proponen para nada/);
    // Ningún candidato desaparece: los que ya están en la ruta se cuentan.
    expect(texto).toMatch(/\*\*Ya en esta ruta\*\*/);
    expect(texto).toMatch(/deben sumar los candidatos que devolvió la herramienta/);
    expect(texto).toMatch(/no lo uses como prueba de que la ruta está cubierta/);
    expect(texto).toMatch(/`yaEnEvento` cuenta cualquier ruta/);
    // Sin ID de Rateware no se afirma que el carrier sea nuevo: se busca antes del alta.
    expect(texto).toMatch(/Sin vínculo confirmado con la base/);
    expect(texto).toMatch(/para no duplicar/);
    expect(texto).toMatch(/`REQUIERE_CP`.*nunca lo inventes/);
    expect(texto).toMatch(/No amplíes el radio/);
    // Lo nuevo no existe en Rateware: solo Jose lo da de alta en Fr8Bid.
    expect(texto).toContain("https://fr8bid.heymarksman.com/crm");
    // Ni escribe ni envía: las altas y la invitación van por sus skills con su «sí».
    expect(texto).not.toContain("confirmar(");
    // La única preparar_* que nombra es la de Fr8Growth, para decir que no la usa.
    expect(texto.replace("`preparar_borrador_ronda`", "")).not.toMatch(/`preparar_/);
    expect(texto).toMatch(/no usa `buscar_cobertura` ni `preparar_borrador_ronda`/);
    expect(texto).toMatch(/no revela contactos en Apollo/);
    expect(texto).toMatch(/HDships está fuera/);
  });
});
