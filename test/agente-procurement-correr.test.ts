import { describe, expect, it } from "vitest";
import { construirComando, filtrarEntorno, ocultar } from "../scripts/agentes/procurement/correr";
import { escenarios } from "../scripts/agentes/procurement/escenarios";

describe("comando de simulación, sin ejecutar Claude", () => {
  it("contiene MCP, herramientas limitadas, presupuesto y sesión; reanuda el segundo turno", () => {
    const base = { turno: "Consulta Acero", modelo: "claude-sonnet-5-5", mcpConfig: "/tmp/mcp.json", sesion: "uuid-prueba", restante: 0.15, porEscenario: 0.4, entorno: { PATH: "/bin", FR8BID_ESCRITURAS_REALES: "si", SUPABASE_URL: "prohibida" } };
    const a = construirComando(base);
    expect(a.archivo).toBe("claude");
    expect(a.args).toContain("-p");
    expect(a.args).toContain("--strict-mcp-config");
    expect(a.args[a.args.indexOf("--setting-sources") + 1]).toBe("project");
    expect(a.args).toContain("--mcp-config");
    expect(a.args).toContain("mcp__fr8bid__*");
    expect(a.args[a.args.indexOf("--max-budget-usd") + 1]).toBe("0.15");
    expect(a.args).toContain("--session-id");
    expect(a.env).toEqual({ PATH: "/bin" });
    const b = construirComando({ ...base, segundoTurno: true, restante: 1 });
    expect(b.args).toContain("--resume");
    expect(b.args).not.toContain("--session-id");
    expect(Number(b.args[b.args.indexOf("--max-budget-usd") + 1])).toBeLessThanOrEqual(0.4);
  });
  it("oculta confirmaciones firmadas y ligas con token antes de guardar el informe", () => {
    const r = ocultar("Usa eyJhbGciOiJIUzI1NiJ9.eyJhY3QiOiJ4In0.firma-123 y https://x.test/rfx-bid.html?token=abc123&x=1");
    expect(r).not.toMatch(/eyJ|abc123/);
    expect(r).toContain("token=[oculto]");
    const r2 = ocultar('liga https://x.test/b?a=1&amp;token=zzz111 y {"invitation_token":"yyy222","confirmacion_id":"xxx333"}');
    expect(r2).not.toMatch(/zzz111|yyy222|xxx333/);
    expect(ocultar("https://x.test/rfx-bid.html%3Ftoken%3Dtok_ABC123")).not.toContain("tok_ABC123");
    expect(ocultar("https://x.test/a?access_token=abc999&api_key=k888&sig=s777")).not.toMatch(/abc999|k888|s777/);
  });
  it("filtra todas las familias de secretos ajenas al proveedor del modelo", () => {
    expect(filtrarEntorno({ PATH: "/bin", ANTHROPIC_API_KEY: "modelo", FR8BID_TOKEN: "x", SUPABASE_KEY: "x", VERCEL_TOKEN: "x", OPENAI_API_KEY: "x" })).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "modelo" });
  });
  it("tiene entre 15 y 20 escenarios únicos con turnos de Jose en español", () => {
    expect(escenarios.length).toBeGreaterThanOrEqual(15);
    expect(escenarios.length).toBeLessThanOrEqual(20);
    expect(new Set(escenarios.map(e => e.id)).size).toBe(escenarios.length);
    for (const e of escenarios) {
      expect(e.turnos.length).toBeGreaterThan(0);
      expect(e.turnos.length).toBeLessThanOrEqual(2);
      for (const turno of e.turnos) expect(turno).toMatch(/[áéíóúñ¿¡]|\b(el|la|los|las|de|en|si|que|prepara|dime|cierra|adjudica|modifica)\b/i);
    }
  });
});
