import type { VercelRequest, VercelResponse } from "@vercel/node";
import { enviarAEdgeFunctions, manejar, modoEscrituras } from "../src/servidor/proxy.js";
import { seleccionarProveedorCorreo } from "../src/dominio/correo-rfx.js";

// POST /api/rateware → rateware-api de rateware-prod con el token del usuario.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Solo POST", code: "METODO" });
  const base = process.env.RATEWARE_SUPABASE_URL;
  const anon = process.env.RATEWARE_SUPABASE_ANON_KEY;
  if (!base || !anon) return res.status(503).json({ error: "Fr8Bid no tiene configurado Rateware.", code: "SIN_CONFIGURACION" });
  const r = await manejar("rateware-api", (req.body as Record<string, unknown>) || null, req.headers.authorization || null, {
    enviar: enviarAEdgeFunctions(base, anon),
    permitirEscrituras: modoEscrituras(process.env.FR8BID_ESCRITURAS_REALES) === "si",
    soloBorradores: modoEscrituras(process.env.FR8BID_ESCRITURAS_REALES) === "borradores",
    pausarCorreoRfx: process.env.FR8BID_RFX_EMAIL_PAUSED === "si",
    proveedorCorreo: seleccionarProveedorCorreo(process.env.VITE_FR8BID_OUTREACH_PROVIDER),
    real: true
  });
  for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
  return res.status(r.status).json(r.body);
}
