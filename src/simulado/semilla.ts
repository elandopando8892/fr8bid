// Evento simulado de D5: «PRUEBA CONTROLADA», shipper de prueba, una ruta
// Monterrey → Dallas Dry Van, tres carriers de prueba cuyo buzón es
// sales@heymarksman.com. Ofertas sin valor comercial.

import { EVENTOS_PROTEGIDOS } from "../dominio/protegidos";
import { RatewareSimulado } from "./rateware";

export const ORG = "sales@heymarksman.com";
const RUBRICAS = ["logistics_model", "operation_criteria", "business_rules", "service_specifications", "carrier_requirements", "other_notes"];
export const OTRA_ORG = "otra@ejemplo.test";

// Fechas de la demo. Las pruebas usan las fijas (octubre–noviembre de 2026); la vista local
// las calcula desde hoy para que nada nazca vencido (revisión general 4-dic, E1).
export interface FechasDemo { plazoPrueba: string; vigB: string; vigC: string; plazoVidrio: string; plazoAcero: string; vigencia: string; correo1: string; correo2: string; correo3: string }
export const FECHAS_FIJAS: FechasDemo = { plazoPrueba: "2026-10-31", vigB: "2026-11-30", vigC: "2026-11-15", plazoVidrio: "2026-11-20", plazoAcero: "2026-11-25", vigencia: "2026-12-31", correo1: "2026-10-24T16:20:00Z", correo2: "2026-10-24T18:05:00Z", correo3: "2026-10-23T09:40:00Z" };
const sumarDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export function fechasDesde(hoy: string): FechasDemo {
  return { plazoPrueba: sumarDias(hoy, -1), vigB: sumarDias(hoy, 35), vigC: sumarDias(hoy, 20), plazoVidrio: sumarDias(hoy, 26), plazoAcero: sumarDias(hoy, 31), vigencia: sumarDias(hoy, 60), correo1: `${sumarDias(hoy, -1)}T16:20:00Z`, correo2: `${sumarDias(hoy, -1)}T18:05:00Z`, correo3: `${sumarDias(hoy, -2)}T09:40:00Z` };
}

export function crearSimulado() {
  const sim = new RatewareSimulado();
  sim.agregarUsuario({ clave: "admin", email: "sales@heymarksman.com", ownerEmail: ORG, roles: ["admin"] });
  sim.agregarUsuario({ clave: "operador", email: "operador@heymarksman.com", ownerEmail: ORG, roles: ["operator"] });
  sim.agregarUsuario({ clave: "consulta", email: "consulta@heymarksman.com", ownerEmail: ORG, roles: ["viewer"] });
  sim.agregarUsuario({ clave: "ajeno", email: "admin@ejemplo.test", ownerEmail: OTRA_ORG, roles: ["admin"] });
  const carriers = {
    A: sim.agregarVendor(ORG, "Carrier Prueba A"),
    B: sim.agregarVendor(ORG, "Carrier Prueba B"),
    C: sim.agregarVendor(ORG, "Carrier Prueba C")
  };
  // Carrier fuera del evento con historial en el corredor, para «Carrier fit».
  const d = sim.agregarVendor(ORG, "Carrier Prueba D");
  sim.fitCarrier.set(d.id, { score: 82, evidence: ["6 cotizaciones Monterrey → Dallas", "Dry Van", "Ofertó en 2 RFx anteriores"], gaps: [], linked_rates: 6 });
  sim.fitCarrier.set(carriers.B.id, { score: 74, evidence: ["3 cotizaciones Monterrey → Dallas", "Dry Van"], gaps: ["Sin tarifa aprobada reciente"], linked_rates: 3 });
  // HDships existe en las mismas tablas; Fr8Bid no debe verlo nunca (I12).
  const [hdships] = EVENTOS_PROTEGIDOS;
  sim.events.push({ id: hdships, owner_email: ORG, rfx_id: "RFX-HDSHIPS", name: "HDships", customer: "HDships", status: "open", due_date: null });
  return { sim, carriers };
}

// Lleva el evento simulado hasta «ofertas recibidas» usando solo acciones del
// contrato, como lo haría el equipo. Sirve para la vista local.
export async function sembrarDemo(base = crearSimulado(), f: FechasDemo = FECHAS_FIJAS) {
  const { sim, carriers } = base;
  const como = (clave: string) => (body: Record<string, unknown>) => sim.llamar("rateware-api", body, `Bearer sim:${clave}`).then((r) => r.body);
  const op = como("operador");
  const admin = como("admin");
  const { row: event } = await op({ action: "create_rfx_event", name: "PRUEBA CONTROLADA · Monterrey → Dallas", customer: "Shipper de Prueba", due_date: f.plazoPrueba, rfx_id: "RFX-0001-PRBA" });
  const { rows: lanes } = await op({
    action: "import_rfx_lanes",
    event_id: event.id,
    rows: [{ origin_city: "Monterrey", origin_state: "NL", origin_country: "MX", destination_city: "Dallas", destination_state: "TX", destination_country: "US", equipment: "Dry Van", weekly_volume: 4, target_rate: 1700, currency: "USD" }]
  });
  const { rows } = await op({ action: "shortlist_rfx_lane_vendors", lane_id: lanes[0].id, vendor_ids: [carriers.A.id, carriers.B.id, carriers.C.id] });
  await op({ action: "update_rfx_event", event_id: event.id, patch: { status: "open" } });
  // Jose revisa a los tres en Bidware antes de preparar las invitaciones.
  for (const c of Object.values(carriers)) sim.revisar(event.id, c.id);
  const { rows: messages } = await op({ action: "generate_outreach_drafts", event_id: event.id, reviewed_vendor_ids: Object.values(carriers).map((c) => c.id) });
  await admin({
    action: "send_outreach_messages",
    ids: messages.map((m: any) => m.id),
    expected_versions: messages.map((m: any) => ({ id: m.id, updated_at: m.updated_at })),
    confirmed: true,
    confirmation_action: "send_outreach_messages"
  });

  const liga = (id: string) => (body: Record<string, unknown>) => sim.llamar("rfx-bid-api", { ...body, token: sim.tokenDe(id) }, null);
  const [a, b, c] = rows.map((r: any) => r.id);
  await liga(a)({ action: "get_invitation" });
  await liga(a)({ action: "submit_bid", bid_rate: 1800, currency: "USD", bid_currency: "USD", commercial_model: "fee_plus", weekly_capacity: 5, transit_days: 2 });
  // Como Nexos: la versión nueva cambia de modelo y trae su porcentaje.
  await liga(a)({ action: "submit_bid", bid_rate: 1750, currency: "USD", bid_currency: "USD", commercial_model: "sell_share", carrier_share_pct: 3, weekly_capacity: 5, transit_days: 2, notes: "ajuste por volumen" });
  await liga(a)({ action: "save_segment_confirmations", confirmations: RUBRICAS.slice(0, 5).map((k) => ({ segment_key: "general", rubric_key: k, answer: "agree" })) });
  await liga(b)({ action: "get_invitation" });
  await liga(b)({ action: "submit_bid", bid_rate: 1690, currency: "USD", bid_currency: "USD", commercial_model: "fee_plus", marksman_margin_pct: 3, weekly_capacity: 4, transit_days: 2, valid_through: f.vigB });
  await liga(b)({ action: "save_segment_confirmations", confirmations: RUBRICAS.map((k) => ({ segment_key: "general", rubric_key: k, answer: "agree" })) });
  await liga(c)({ action: "get_invitation" });
  await liga(c)({ action: "submit_bid", bid_rate: 1820, currency: "USD", bid_currency: "USD", commercial_model: "cost_plus", weekly_capacity: 3, transit_days: 3, valid_through: f.vigC });
  await liga(c)({ action: "save_segment_confirmations", confirmations: [{ segment_key: "general", rubric_key: "carrier_requirements", answer: "disagree" }] });
  return { sim, carriers, eventId: event.id as string, participaciones: { A: a, B: b, C: c } };
}

// Para la vista local: además del evento de D5, un segundo evento en borrador
// con varias rutas y una docena de carriers, como O-I, para ver Hoy, Eventos
// y la invitación con volumen real. Las pruebas usan solo sembrarDemo().
export async function sembrarDemoAmplia() {
  // El evento de D5 cierra ayer: sus ofertas se capturan una semana «antes» del
  // plazo para que la vista local muestre comparar y adjudicar con datos. Las
  // demás fechas salen de hoy (E1): nada de la demo nace vencido.
  const base = crearSimulado();
  const reloj = base.sim.hoy;
  const f = fechasDesde(reloj());
  base.sim.hoy = () => sumarDias(reloj(), -7);
  const demo = await sembrarDemo(base, f);
  base.sim.hoy = reloj;
  const { sim } = demo;
  const como = (clave: string) => (body: Record<string, unknown>) => sim.llamar("rateware-api", body, `Bearer sim:${clave}`).then((r) => r.body);
  const op = como("operador");
  const admin = como("admin");
  const nombres = ["Transportes del Norte", "Fletes Monterrey", "Cargo Express Laredo", "Logística Bajío", "Autotransportes Saltillo", "Trailers del Golfo", "Mexus Freight", "Frontera Cargo", "Ruta 57 Transportes", "Dry Van Services", "Intermodal Noreste", "Fletes Industriales"];
  const vendors = nombres.map((n) => sim.agregarVendor(ORG, n));
  const { row: event } = await op({ action: "create_rfx_event", name: "Vidrio Industrial · 4 rutas", customer: "Vidrio Industrial", due_date: f.plazoVidrio, rfx_id: "RFX-0002-VIDR" });
  const rutas = [
    ["Monterrey", "NL", "Albany", "GA", 2900],
    ["Tultitlán", "MX", "Houston", "TX", 2100],
    ["Tultitlán", "MX", "Trenton", "OH", 3400],
    ["Tultitlán", "MX", "Windsor", "CO", 3600]
  ] as const;
  const { rows: lanes } = await op({
    action: "import_rfx_lanes",
    event_id: event.id,
    rows: rutas.map(([oc, os, dc, ds, t]) => ({ origin_city: oc, origin_state: os, origin_country: "MX", destination_city: dc, destination_state: ds, destination_country: "US", equipment: "Dry Van", weekly_volume: 2, target_rate: t, currency: "USD" }))
  });
  for (const l of lanes) await op({ action: "shortlist_rfx_lane_vendors", lane_id: l.id, vendor_ids: vendors.map((v) => v.id) });
  // Diez revisados con borrador preparado; dos sin revisar, para ver la omisión.
  const revisados = vendors.slice(0, 10);
  for (const v of revisados) sim.revisar(event.id, v.id);
  await op({ action: "generate_outreach_drafts", event_id: event.id, reviewed_vendor_ids: revisados.map((v) => v.id) });

  // Tercero: abierto con tres rutas y ofertas de seis carriers, para ver el
  // comparativo con volumen mientras los carriers siguen respondiendo.
  const seis = vendors.slice(0, 6);
  const { row: acero } = await op({ action: "create_rfx_event", name: "Aceros del Norte · 3 rutas", customer: "Aceros del Norte", due_date: f.plazoAcero, rfx_id: "RFX-0003-ACER" });
  const rutasAcero = [
    ["Monterrey", "NL", "Laredo", "TX", 1100],
    ["Monterrey", "NL", "San Antonio", "TX", 1500],
    ["Saltillo", "CO", "Dallas", "TX", 1900]
  ] as const;
  const { rows: lanesAcero } = await op({
    action: "import_rfx_lanes",
    event_id: acero.id,
    rows: rutasAcero.map(([oc, os, dc, ds, t]) => ({ origin_city: oc, origin_state: os, origin_country: "MX", destination_city: dc, destination_state: ds, destination_country: "US", equipment: "Flatbed", weekly_volume: 3, target_rate: t, currency: "USD" }))
  });
  const filas: { lane: number; id: string }[] = [];
  for (const [i, l] of lanesAcero.entries()) {
    const { rows } = await op({ action: "shortlist_rfx_lane_vendors", lane_id: l.id, vendor_ids: seis.map((v) => v.id) });
    for (const r of rows) filas.push({ lane: i, id: r.id });
  }
  await op({ action: "update_rfx_event", event_id: acero.id, patch: { status: "open" } });
  for (const v of seis) sim.revisar(acero.id, v.id);
  const { rows: msgs } = await op({ action: "generate_outreach_drafts", event_id: acero.id, reviewed_vendor_ids: seis.map((v) => v.id) });
  await admin({ action: "send_outreach_messages", ids: msgs.map((m: any) => m.id), expected_versions: msgs.map((m: any) => ({ id: m.id, updated_at: m.updated_at })), confirmed: true, confirmation_action: "send_outreach_messages" });
  const liga = (id: string) => (body: Record<string, unknown>) => sim.llamar("rfx-bid-api", { ...body, token: sim.tokenDe(id) }, null);
  // Cuatro de seis responden; las tarifas rondan el objetivo de cada ruta.
  const ajuste = [0.96, 1.02, 0.99, 1.08];
  for (const [k, f] of filas.entries()) {
    const v = k % 6;
    if (v >= 4) continue;
    await liga(f.id)({ action: "get_invitation" });
    // El cuarto carrier no elige modelo comercial: su oferta entra «sin elegir».
    await liga(f.id)({ action: "submit_bid", bid_rate: Math.round((rutasAcero[f.lane][4] * ajuste[v]) / 5) * 5, currency: "USD", bid_currency: "USD", ...(v === 3 ? {} : { commercial_model: v % 2 ? "cost_plus" : "fee_plus" }), weekly_capacity: 2 + v, transit_days: 1 + f.lane, valid_through: "2026-12-31" });
  }
  // Los dos que no cotizaron en la liga contestaron por correo: la lectura automática dejó sus
  // borradores para la bandeja de Respuestas (uno con oferta, uno que no cotiza y uno ilegible).
  const leido = (id: string, vendor: string, en: string, reading: unknown, error: string | null = null) =>
    sim.lecturasIA.push({ rfx_event_id: acero.id, gmail_message_id: id, vendor_id: vendor, received_at: en, status: reading ? "proposed" : "failed", reading, error, created_at: en });
  const oferta = (i: number) => ({ rutaId: lanesAcero[i].id, tarifa: Math.round((rutasAcero[i][4] * 1.01) / 5) * 5, moneda: "USD", vigencia: f.vigencia, capacidadSemanal: 2, diasTransito: 2, notas: "", cita: `Ruta ${i + 1}: ${Math.round((rutasAcero[i][4] * 1.01) / 5) * 5} USD all-in`, dudas: [] });
  leido("demo-correo-0001", seis[4].id, f.correo1, { lectura: { tipo: "oferta", resumen: "Cotiza las primeras dos rutas en USD, vigentes al 31 de diciembre.", ofertas: [oferta(0), oferta(1)], dudas: [] }, recortado: true });
  leido("demo-correo-0002", seis[5].id, f.correo2, { lectura: { tipo: "rechazo", resumen: "No tiene plataformas disponibles este trimestre.", ofertas: [], dudas: [] }, recortado: false });
  leido("demo-correo-0003", seis[5].id, f.correo3, null, "El adjunto es un Excel; la IA solo lee PDF e imágenes.");
  return demo;
}
