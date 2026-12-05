import type { VercelRequest, VercelResponse } from "@vercel/node";
import { enviarAEdgeFunctions, manejar, modoEscrituras } from "../src/servidor/proxy.js";
import { seleccionarProveedorCorreo } from "../src/dominio/correo-rfx.js";
import { configuracion } from "../src/mcp/auth.js";
import { secretoConfirmacion } from "../src/mcp/confirmacion.js";
import { aprobadoresDe } from "../src/mcp/escrituras.js";
import { transporteEscritura } from "../src/mcp/transporte.js";
import { porAprobar, soloDesdeLaBandeja, transporteBandeja, usuarioSupabase } from "../src/servidor/porAprobar.js";

// POST /api/rateware → rateware-api de rateware-prod con el token del usuario.
// POST /api/rateware?bandeja=por-aprobar → revisar, aprobar o descartar lo que dejó un agente, en la
// sesión del propietario (P3). Va aquí y no en una función propia: el plan de Vercel limita las funciones.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Solo POST", code: "METODO" });
  const base = process.env.RATEWARE_SUPABASE_URL;
  const anon = process.env.RATEWARE_SUPABASE_ANON_KEY;
  if (!base || !anon) return res.status(503).json({ error: "Fr8Bid no tiene configurado Rateware.", code: "SIN_CONFIGURACION" });
  const opciones = {
    enviar: enviarAEdgeFunctions(base, anon),
    permitirEscrituras: modoEscrituras(process.env.FR8BID_ESCRITURAS_REALES) === "si",
    soloBorradores: modoEscrituras(process.env.FR8BID_ESCRITURAS_REALES) === "borradores",
    pausarCorreoRfx: process.env.FR8BID_RFX_EMAIL_PAUSED === "si",
    proveedorCorreo: seleccionarProveedorCorreo(process.env.VITE_FR8BID_OUTREACH_PROVIDER),
    real: true
  };
  if (req.query?.bandeja === "por-aprobar") {
    res.setHeader("Cache-Control", "no-store");
    const c = configuracion(process.env);
    if (!c) return res.status(503).json({ codigo: "SIN_CONFIGURACION", mensaje: "La bandeja «Por aprobar» no está configurada." });
    const r = await porAprobar(req.body, req.headers.authorization, {
      usuario: usuarioSupabase(base, anon),
      // Escribe por este mismo /api/rateware (proxy con FR8BID_ESCRITURAS_REALES), igual que el MCP,
      // más la decisión de la bandeja.
      transporte: (token) => transporteBandeja(transporteEscritura(c.resource, token),
        (body) => manejar("rateware-api", body, `Bearer ${token}`, opciones)),
      aprobadores: aprobadoresDe(process.env),
      secreto: secretoConfirmacion(process.env),
      secretoReapertura: process.env.FR8BID_RFX_REOPEN_APPROVAL_SECRET,
      proveedorCorreo: seleccionarProveedorCorreo(process.env.VITE_FR8BID_OUTREACH_PROVIDER)
    });
    return res.status(r.status).json(r.body);
  }
  // La decisión de la bandeja solo se registra dentro del paso del propietario (arriba).
  if (soloDesdeLaBandeja(req.body)) return res.status(403).json({ error: "Esa acción solo se hace desde «Por aprobar».", code: "SOLO_POR_APROBAR" });
  const r = await manejar("rateware-api", (req.body as Record<string, unknown>) || null, req.headers.authorization || null, opciones);
  for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
  return res.status(r.status).json(r.body);
}
