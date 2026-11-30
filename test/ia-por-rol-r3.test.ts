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

const AUTH = "https://rw.example/auth/v1/user";
const IA = "https://ia.example/v1/messages";
const muestras = [
  { handler: lectura, body: { texto: "Tarifa 1750 USD", rutas: [{ id: "r1", numero: 1 }] }, ia: { ofertas: [] } },
  { handler: telefonos, body: { telefonos: [{ id: "ficticio", valor: "8125550100" }] }, ia: { telefonos: [] } },
];

function simularServicios(usuario: unknown, salida: unknown, authStatus = 200) {
  vi.stubEnv("RATEWARE_SUPABASE_URL", "https://rw.example");
  vi.stubEnv("RATEWARE_SUPABASE_ANON_KEY", "anon-sintetico");
  vi.stubEnv("ANTHROPIC_API_KEY", "clave-sintetica");
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://ia.example");
  const peticion = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.href === AUTH) return Response.json(usuario, { status: authStatus });
    if (url.origin + url.pathname === IA) return Response.json({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(salida) }],
    });
    throw new Error("No se permite acceso externo en esta prueba");
  });
  vi.stubGlobal("fetch", peticion);
  return peticion;
}

describe("IA solo para Operador y Administrador", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reconoce los roles de app_metadata", () => {
    expect(puedeLeerConIA({ app_metadata: { roles: ["admin"] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: ["operator"] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: [null, " AdMiN "] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: ["viewer", "\tOPERATOR "] } })).toBe(true);
    expect(puedeLeerConIA({ app_metadata: { roles: ["viewer"] } })).toBe(false);
    expect(puedeLeerConIA({ app_metadata: { roles: "admin" } })).toBe(false);
    expect(puedeLeerConIA({ app_metadata: { roles: ["admin-otro", ["admin"], { role: "operator" }] } })).toBe(false);
    expect(puedeLeerConIA({ user_metadata: { roles: ["admin"] } })).toBe(false);
    expect(puedeLeerConIA({ app_metadata: {} })).toBe(false);
    expect(puedeLeerConIA(null)).toBe(false);
  });

  it("Consulta recibe 403 en ambos endpoints y solo consulta Auth, aun con la IA configurada", async () => {
    for (const { handler, body, ia } of muestras) {
      const peticion = simularServicios({ id: "u", app_metadata: { roles: [" Viewer "] }, user_metadata: { roles: ["admin"] } }, ia);
      const r = await llamar(handler, body);
      expect([r.code, r.body.code]).toEqual([403, "ROL_REQUERIDO"]);
      expect(peticion.mock.calls).toHaveLength(1);
      expect(peticion.mock.calls[0]?.[0]).toBe(AUTH);
    }
  });

  it("una sesión inválida no consulta al proveedor", async () => {
    for (const { handler, body, ia } of muestras) {
      const peticion = simularServicios({}, ia, 401);
      const r = await llamar(handler, body);
      expect([r.code, r.body.code]).toEqual([401, "SIN_SESION"]);
      expect(peticion.mock.calls).toHaveLength(1);
      expect(peticion.mock.calls[0]?.[0]).toBe(AUTH);
    }
  });

  it("un Operador normalizado sí alcanza al proveedor simulado en ambos endpoints", async () => {
    for (const { handler, body, ia } of muestras) {
      const peticion = simularServicios({ id: "u", app_metadata: { roles: [" OPERAtor "] } }, ia);
      const r = await llamar(handler, body);
      expect(r.code).toBe(200);
      expect(peticion.mock.calls).toHaveLength(2);
      expect(peticion.mock.calls[0]?.[0]).toBe(AUTH);
      expect(String(peticion.mock.calls[1]?.[0])).toMatch(/^https:\/\/ia\.example\/v1\/messages(?:\?|$)/);
    }
  });
});

describe("R3: modelo de la lectura con IA", () => {
  it("lee respuestas y documentos con Sonnet 5.5 (decisión de Jose, 29-nov)", async () => {
    const m = await import("../src/servidor/claude");
    expect(m.MODELO_LECTURA).toBe("claude-sonnet-5-5");
    expect(m.MODELO_DOCUMENTOS).toBe("claude-sonnet-5-5");
  });
});
