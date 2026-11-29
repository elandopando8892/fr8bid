import { afterEach, describe, expect, it, vi } from "vitest";
import { puedeLeerConIA } from "../src/servidor/lectura";
import lectura from "../api/lectura";
import telefonos from "../api/telefonos";

// Paquete R3 de la revisión del 28-nov-2026: la IA cuesta, así que solo la usan Operador y Administrador.
function llamar(handler: any, body: unknown) {
  const res: any = { code: 0, body: null as any };
  res.status = (c: number) => ((res.code = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  res.setHeader = () => res;
  return handler({ method: "POST", headers: { authorization: "Bearer x" }, body } as any, res).then(() => res);
}

describe("IA solo para Operador y Administrador", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reconoce los roles de app_metadata", () => {
    expect(puedeLeerConIA({ app_metadata: { roles: ["admin"] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: ["operator"] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: ["viewer"] } })).toBe(false);
    expect(puedeLeerConIA({ app_metadata: {} })).toBe(false);
    expect(puedeLeerConIA(null)).toBe(false);
  });

  it("Consulta recibe 403 en /api/lectura y /api/telefonos sin llamar a la IA", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    delete process.env.ANTHROPIC_API_KEY;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "u", app_metadata: { roles: ["viewer"] } }), { status: 200 }));
    for (const h of [lectura, telefonos]) {
      const r = await llamar(h, { texto: "Tarifa 1750 USD", rutas: [{ id: "r1" }] });
      expect([r.code, r.body.code]).toEqual([403, "ROL_REQUERIDO"]);
    }
  });

  it("un Operador pasa el candado (sin clave de IA configurada responde que falta)", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    delete process.env.ANTHROPIC_API_KEY;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "u", app_metadata: { roles: ["operator"] } }), { status: 200 }));
    const r = await llamar(lectura, { texto: "Tarifa 1750 USD", rutas: [{ id: "r1", numero: 1 }] });
    expect(r.body.code).toBe("IA_NO_CONFIGURADA");
  });
});

describe("R3: modelo de la lectura con IA", () => {
  it("lee respuestas y documentos con Sonnet 5.5 (decisión de Jose, 29-nov)", async () => {
    const m = await import("../src/servidor/claude");
    expect(m.MODELO_LECTURA).toBe("claude-sonnet-5-5");
    expect(m.MODELO_DOCUMENTOS).toBe("claude-sonnet-5-5");
  });
});
