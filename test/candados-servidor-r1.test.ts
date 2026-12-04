import { afterEach, describe, expect, it, vi } from "vitest";
import { manejar } from "../src/servidor/proxy";
import { CON_CANDADOS_DE_LA_PAGINA, revisar, tableroPublico } from "../src/servidor/paso";
import handler from "../api/funcion";
import ratewareHandler from "../api/rateware";

// Paquete R1 de la revisión del 28-nov-2026: candados del servidor que fallaban abiertos.
const EV = "11111111-1111-4111-8111-111111111111";
const HD = "5894a5f1-f523-40b1-963e-445ab780b5f9";
const OP = "3f0e7a52-9c4b-4c1e-8f6a-2b7d9e1a0c55";
const HOY = "2026-11-28";

const lv = (x: Record<string, unknown> = {}) => ({ id: "lv-1", vendor_id: "v1", bid_rate: 1000, award_role: null, ...x });
const evento = (status: string, invitations: Record<string, unknown>[], due_date = "2026-12-31") => ({
  event: { id: EV, status, due_date },
  lanes: [{ id: "l1", lane_number: 1, invitations }]
});

function op(det: unknown, enviados: string[] = []) {
  return {
    permitirEscrituras: true,
    real: true,
    hoy: () => HOY,
    enviar: async (_s: string, b: Record<string, unknown>) => {
      enviados.push(String(b.action));
      return b.action === "list_rfx_detail" ? { status: 200, body: det, headers: {} } : { status: 200, body: { ok: true }, headers: {} };
    }
  } as any;
}

async function pasa(body: Record<string, unknown>, det: unknown) {
  const env: string[] = [];
  const r = await manejar("rateware-api", body, "Bearer x", op(det, env));
  return { status: r.status, code: r.body?.code, escribio: env.includes(String(body.action)) };
}

describe("R1 · /api/funcion ya no salta los candados de la página del evento", () => {
  it("oculta la invitación dentro de un enlace de composición que devuelve el proxy", async () => {
    const invitacion = "https://carrier.example.invalid/rfx-bid.html?token=ejemplo-sintetico";
    const composicion = "https://correo.example.invalid/compose?body=" + encodeURIComponent(invitacion);
    const body = { rows: [{ metadata: { gmail_compose_url: composicion, mensaje: invitacion } }] };
    const respuesta = await manejar("rateware-api", { action: "list_outreach_messages" }, "Bearer prueba", {
      permitirEscrituras: false,
      enviar: async () => ({ status: 200, headers: {}, body }),
    });
    expect(respuesta.status).toBe(200);
    expect(JSON.stringify(respuesta.body)).not.toContain("ejemplo-sintetico");
    expect(respuesta.body.rows[0].metadata.gmail_compose_url).toMatch(/token%3Doculto-[a-z0-9]+$/);
    expect(respuesta.body.rows[0].metadata.mensaje).toContain("token=[oculto]");
  });

  const llamada = (fn: string, json: Record<string, unknown>, modo: "no" | "borradores" | "si" = "si") => revisar({ fn, json, autorizacion: "Bearer x", modo });

  it("las acciones con candados de la página se rechazan por /api/funcion", () => {
    for (const action of CON_CANDADOS_DE_LA_PAGINA) expect(llamada("rateware-api", { action, event_id: EV })?.body.code).toBe("EN_LA_MESA");
    // Las que usan los módulos de Bidware siguen pasando.
    for (const action of ["update_vendor", "list_rfx_detail", "generate_outreach_drafts", "send_whatsapp_outreach_messages"])
      expect(llamada("rateware-api", { action, rfx_event_id: EV })).toBeNull();
  });

  it("«Buscar mis invitaciones» que manda correo es escritura; la búsqueda sola no", () => {
    expect(llamada("rfx-bid-api", { action: "public_bid_room_find_invitations", email: "a@b.mx" }, "no")).toBeNull();
    expect(llamada("rfx-bid-api", { action: "public_bid_room_find_invitations", email: "a@b.mx", send_links: true }, "no")?.status).toBe(423);
    expect(llamada("rfx-bid-api", { action: "public_bid_room_find_invitations", email: "a@b.mx", send_links: true }, "si")).toBeNull();
    for (const send_links of ["true", 1]) expect(llamada("rfx-bid-api", { action: "public_bid_room_find_invitations", email: "a@b.mx", send_links }, "no")?.status).toBe(423);
  });

  it("el tablero público solo deja pasar lo que pinta", () => {
    const fuera = tableroPublico({
      rows: [{
        id: "l1", event_id: EV, board_status: "live", is_bid_available: true, quote_count: 2, best_rate: 1500, currency: "USD",
        total_weekly_capacity: 3, last_quote_at: null, quote_visibility: "open", fit_tags: ["dry_van", { x: 1 }],
        due_state: { due_date: "2026-12-31", days_remaining: 3, shipper_note: "x" },
        shipper_name: "Shipper SA", vendor_names: ["Carrier A"], notes: "interno", best_vendor_id: "v1",
        event: { id: EV, rfx_id: "RFx-1", name: "Shipper SA 2026" }, lane: { id: "l1", origin_city: "Laredo", origin_state: "TX", origin_facility: "Bodega Norte" }
      }]
    });
    const fila = fuera.rows[0];
    expect(Object.keys(fila)).not.toEqual(expect.arrayContaining(["shipper_name"]));
    for (const k of ["shipper_name", "vendor_names", "notes", "best_vendor_id"]) expect(fila).not.toHaveProperty(k);
    expect(fila.due_state).toEqual({ due_date: "2026-12-31", days_remaining: 3 });
    expect(fila.fit_tags).toEqual(["dry_van"]);
    expect(fila.event.name).toBe("RFx-1");
    expect(fila.lane).not.toHaveProperty("origin_facility");
    expect(fila).toMatchObject({ best_rate: 1500, quote_count: 2, route_label: "Laredo, TX -> —" });
  });
});

describe("R1 · candados del proxy", () => {
  it("HDships en cualquier parte del cuerpo no llega a Rateware", async () => {
    for (const body of [
      { action: "invite_rfx_lane_vendors", event_id: EV, ids: [HD], confirmed: true, confirmation_action: "invite_rfx_lane_vendors" },
      { action: "list_rfx_detail", event_id: ` ${HD.toUpperCase()} ` },
      { action: "set_rfx_lane_no_award", rfx_event_id: EV, lane_ids: [HD] }
    ]) {
      const env: string[] = [];
      const r = await manejar("rateware-api", body, "Bearer x", op(evento("open", [lv()]), env));
      expect(r.status).toBe(404);
      expect(env).toEqual([]);
    }
  });

  it("update_rfx_event solo cambia estado, plazo, nota y modelos aceptados", async () => {
    expect(await pasa({ action: "update_rfx_event", event_id: EV, patch: { shipper_id: "otro" } }, evento("open", []))).toMatchObject({ code: "CAMPOS_NO_PERMITIDOS", escribio: false });
    expect(await pasa({ action: "update_rfx_event", event_id: EV, patch: { status: " Closed " } }, evento("open", []))).toMatchObject({ code: "CIERRE_POR_ENTREGA", escribio: false });
    expect(await pasa({ action: "update_rfx_event", event_id: EV, patch: { status: "cancelled" } }, evento("open", []))).toMatchObject({ code: "ESTADO_INVALIDO", escribio: false });
    expect(await pasa({ action: "update_rfx_event", event_id: EV, patch: { due_date: "2026-11-27", notes: "cierre" } }, evento("open", []))).toMatchObject({ status: 200, escribio: true });
  });

  it("una tarifa nueva no entra sobre una oferta adjudicada ni en un evento entregado", async () => {
    const tarifa = (x: Record<string, unknown> = {}) => ({ action: "update_rfx_bid", event_id: EV, id: "lv-1", patch: { bid_rate: 900, currency: "USD" }, ...x });
    expect(await pasa(tarifa(), evento("open", [lv({ award_role: "primary" })]))).toMatchObject({ code: "OFERTA_ADJUDICADA", escribio: false });
    expect(await pasa(tarifa(), evento("open", [lv({ award_role: "backup" })]))).toMatchObject({ code: "OFERTA_ADJUDICADA", escribio: false });
    expect(await pasa(tarifa(), evento("awarded", [lv()]))).toMatchObject({ code: "EVENTO_ENTREGADO", escribio: false });
    expect(await pasa({ action: "capture_rfx_bid_if_empty", event_id: EV, id: "lv-1", patch: { bid_rate: 900 } }, evento("archived", [lv({ bid_rate: null })]))).toMatchObject({ code: "EVENTO_ENTREGADO", escribio: false });
    expect(await pasa(tarifa(), evento("open", [lv()]))).toMatchObject({ status: 200, escribio: true });
    // Cerrado a ofertas (plazo vencido) el equipo todavía captura lo que llegó por correo.
    expect(await pasa(tarifa(), evento("open", [lv()], "2026-11-20"))).toMatchObject({ status: 200, escribio: true });
  });

  it("no se invita ni se insiste con el evento cerrado a ofertas", async () => {
    const invitar = { action: "invite_rfx_lane_vendors", event_id: EV, ids: ["lv-1"], confirmed: true, confirmation_action: "invite_rfx_lane_vendors" };
    const insistir = { action: "draft_bid_room_carrier_message", event_id: EV, rfx_event_id: EV, rfx_lane_vendor_id: "lv-1", body: "¿Nos comparte su tarifa?", idempotency_key: "fr8bid-intento-2-x", confirmed: true, confirmation_action: "draft_bid_room_carrier_message" };
    for (const b of [invitar, insistir]) {
      expect(await pasa(b, evento("open", [lv()], "2026-11-20"))).toMatchObject({ code: "EVENTO_CERRADO", escribio: false });
      expect(await pasa(b, evento("archived", [lv()])))
        .toMatchObject({ code: "EVENTO_CERRADO", escribio: false });
      expect(await pasa(b, evento("open", [lv()]))).toMatchObject({ status: 200, escribio: true });
    }
    const preparar = { action: "generate_outreach_drafts", event_id: EV, channel: "email", vendor_ids: ["v1"] };
    const env: string[] = [];
    const r = await manejar("rateware-api", preparar, "Bearer x", { ...op(evento("open", [lv()], "2026-11-20"), env), real: false });
    expect(r.body?.code).toBe("EVENTO_CERRADO");
    expect(env).not.toContain("generate_outreach_drafts");
  });

  it("no se archiva un evento con rutas adjudicadas aunque aún no se entregue", async () => {
    const archivar = { action: "archive_rfx_event", id: EV, confirmed: true, confirmation_action: "archive_rfx_event" };
    expect(await pasa(archivar, evento("open", [lv({ award_role: "primary" })]))).toMatchObject({ code: "EVENTO_CON_ADJUDICACION", escribio: false });
    expect(await pasa(archivar, evento("open", [lv()], "2026-10-01"))).toMatchObject({ status: 200, escribio: true });
  });

  it("la entrega exige que cada oferta adjudicada siga en la versión adjudicada", async () => {
    const entregar = { action: "closeout_awarded_rfx_to_rateware", event_id: EV, operation_id: OP };
    const rev = (n: number, rate: number, en: string) => ({ revision: n, bid_rate: rate, all_in_rate: rate, currency: "USD", bid_currency: "USD", created_at: en });
    const adjudicada = (revs: unknown[]) => lv({ bid_rate: 1700, award_role: "primary", awarded_at: "2026-11-20T10:00:00.000Z", awarded_by: "admin", bid_revisions: revs });
    const cambio = adjudicada([rev(1, 1800, "2026-11-10T10:00:00.000Z"), rev(2, 1700, "2026-11-21T10:00:00.000Z")]);
    expect(await pasa(entregar, evento("open", [cambio], "2026-11-20"))).toMatchObject({ code: "OFERTA_CAMBIO_TRAS_ADJUDICAR", escribio: false });
    const igual = adjudicada([rev(1, 1800, "2026-11-10T10:00:00.000Z"), rev(2, 1700, "2026-11-15T10:00:00.000Z")]);
    expect(await pasa(entregar, evento("open", [igual], "2026-11-20"))).toMatchObject({ status: 200, escribio: true });
  });

  it("el reintento de una entrega ya hecha no se bloquea: Rateware devuelve el recibo", async () => {
    const entregar = { action: "closeout_awarded_rfx_to_rateware", event_id: EV, operation_id: OP };
    const roto = lv({ award_role: "primary", awarded_at: "2026-11-20T10:00:00.000Z", bid_revisions: [{ revision: 1, bid_rate: 1, created_at: "2026-11-25T00:00:00.000Z" }] });
    expect(await pasa(entregar, evento("awarded", [roto]))).toMatchObject({ status: 200, escribio: true });
  });

  it("el envío encuentra el aviso aunque el evento pase de 200 mensajes", async () => {
    const pagina = (offset: number) => Array.from({ length: offset === 0 ? 200 : 5 }, (_x, i) => ({ id: `m${offset + i}`, rfx_event_id: EV, updated_at: "v", metadata: { notice_type: "rfx_award_closeout" } }));
    const vistos: unknown[] = [];
    const r = await manejar("rateware-api", { action: "send_outreach_messages", rfx_event_id: EV, ids: ["m203"], expected_versions: [{ id: "m203", updated_at: "v" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP }, "Bearer x", {
      ...op(null), enviar: async (_s: string, b: Record<string, unknown>) => {
        vistos.push(b.action);
        if (b.action === "list_rfx_detail") return { status: 200, body: evento("awarded", []), headers: {} };
        if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v", status: "drafted" } } };
        if (b.action === "list_outreach_messages") return { status: 200, body: { rows: pagina(Number(b.offset || 0)) }, headers: {} };
        return { status: 200, body: { sent: 1 }, headers: {} };
      }
    });
    expect(r.status).toBe(200);
    expect(vistos.filter((a) => a === "list_outreach_messages")).toHaveLength(2);
  });

  it("publicar («open») solo desde borrador", async () => {
    const publicar = { action: "update_rfx_event", event_id: EV, patch: { status: "open" } };
    for (const st of ["archived", "awarded", "open"]) expect(await pasa(publicar, evento(st, []))).toMatchObject({ code: "EVENTO_NO_BORRADOR", escribio: false });
    expect(await pasa({ ...publicar, id: "otro" }, evento("draft", []))).toMatchObject({ code: "EVENTO_CONTRADICTORIO", escribio: false });
    expect(await pasa(publicar, evento("draft", []))).toMatchObject({ status: 200, escribio: true });
  });

  it("no se invita con el evento en borrador", async () => {
    const invitar = { action: "invite_rfx_lane_vendors", event_id: EV, ids: ["lv-1"], confirmed: true, confirmation_action: "invite_rfx_lane_vendors" };
    expect(await pasa(invitar, evento("draft", [lv()]))).toMatchObject({ code: "EVENTO_CERRADO", escribio: false });
  });

  it("la adjudicación no se quita después de entregar", async () => {
    const quitar = { action: "clear_rfx_award", event_id: EV, rfx_lane_vendor_id: "lv-1" };
    expect(await pasa(quitar, evento("awarded", [lv({ award_role: "primary" })]))).toMatchObject({ code: "EVENTO_ENTREGADO", escribio: false });
    expect(await pasa({ action: "clear_rfx_award", rfx_lane_vendor_id: "lv-1" }, evento("open", []))).toMatchObject({ code: "FALTA_EVENTO", escribio: false });
    // Una participación de otro evento (o ya entregada) no pasa con el event_id de uno abierto.
    expect(await pasa({ ...quitar, rfx_lane_vendor_id: "ajena" }, evento("open", [lv({ award_role: "primary" })]))).toMatchObject({ status: 404, escribio: false });
    expect(await pasa(quitar, evento("closed", [lv({ award_role: "primary" })]))).toMatchObject({ code: "EVENTO_ENTREGADO", escribio: false });
    expect(await pasa(quitar, evento("open", [lv({ award_role: "primary", rateware_closeout_at: "2026-11-21T00:00:00Z" })]))).toMatchObject({ code: "EVENTO_ENTREGADO", escribio: false });
    const version = "2026-11-20T12:34:56.123456Z";
    const adjudicada = evento("open", [lv({ award_role: "primary", updated_at: version, award_evidence_operation_id: OP })]);
    const vista = { ...quitar, expected_updated_at: version, expected_award_role: "primary", expected_award_operation_id: OP };
    for (const cuerpo of [quitar, { ...vista, expected_updated_at: "2026-11-20T12:34:56.123455Z" },
      { ...vista, expected_award_role: "backup" }, { ...vista, expected_award_operation_id: EV }]) {
      expect(await pasa(cuerpo, adjudicada)).toMatchObject({ status: 409, code: "RFX_AWARD_DECISION_CHANGED", escribio: false });
    }
    expect(await pasa(vista, adjudicada)).toMatchObject({ status: 200, escribio: true });
    expect(await pasa({ ...vista, expected_award_operation_id: null }, evento("open", [lv({ award_role: "primary", updated_at: version })])))
      .toMatchObject({ status: 200, escribio: true });
  });
});

describe("R1 · /api/funcion: envíos por los candados y sin tokens", () => {
  const env0 = { ...process.env };
  afterEach(() => {
    process.env = { ...env0 };
    vi.unstubAllGlobals();
  });

  function llamar(body: Record<string, unknown>, fn = "rateware-api", endpoint = handler) {
    const res: any = { code: 0, body: null as any, headers: {} as Record<string, string> };
    res.status = (c: number) => ((res.code = c), res);
    res.json = (b: unknown) => ((res.body = b), res);
    res.send = (b: unknown) => ((res.body = b), res);
    res.setHeader = (k: string, v: string) => (res.headers[k] = v);
    const req: any = { method: "POST", query: { fn }, headers: { "content-type": "application/json", authorization: "Bearer x" }, body };
    return endpoint(req, res).then(() => res);
  }

  it.each([handler, ratewareHandler])("pausa el correo RFx y conserva lectura de la Cola", async (endpoint) => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    process.env.FR8BID_RFX_EMAIL_PAUSED = "si";
    const row = { id: "mail", status: "drafted", updated_at: "version", rfx_event_id: EV };
    const upstream = vi.fn(async () => new Response(JSON.stringify({ rows: [row] })));
    vi.stubGlobal("fetch", upstream);
    for (const provider of ["resend", "gmail"]) {
      const reply = await llamar({
        action: "send_outreach_messages", rfx_event_id: EV, ids: [row.id], provider, channel: "email",
        expected_versions: [{ id: row.id, updated_at: row.updated_at }],
        confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP
      }, "rateware-api", endpoint);
      expect(reply).toMatchObject({ code: 423, body: { code: "OUTREACH_EMAIL_PAUSED" } });
    }
    expect(upstream).not.toHaveBeenCalled();
    const queue = await llamar({ action: "list_outreach_messages", rfx_event_id: EV }, "rateware-api", endpoint);
    expect(queue.body.rows).toEqual([row]);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("con la pausa, «Buscar mis invitaciones» tampoco manda correo; la búsqueda sola sí pasa", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    process.env.FR8BID_RFX_EMAIL_PAUSED = "si";
    const upstream = vi.fn(async () => new Response(JSON.stringify({ rows: [] })));
    vi.stubGlobal("fetch", upstream);
    for (const send_links of [true, "true", 1]) {
      const r = await llamar({ action: "public_bid_room_find_invitations", email: "a@b.mx", send_links }, "rfx-bid-api");
      expect(r).toMatchObject({ code: 423, body: { code: "OUTREACH_EMAIL_PAUSED" } });
    }
    expect(upstream).not.toHaveBeenCalled();
    const busqueda = await llamar({ action: "public_bid_room_find_invitations", email: "a@b.mx" }, "rfx-bid-api");
    expect(busqueda.code).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
    // Sin pausa, el envío de ligas sigue como antes.
    process.env.FR8BID_RFX_EMAIL_PAUSED = "";
    const sinPausa = await llamar({ action: "public_bid_room_find_invitations", email: "a@b.mx", send_links: true }, "rfx-bid-api");
    expect(sinPausa.code).toBe(200);
    expect(revisar({ fn: "rfx-bid-api", json: { action: "public_bid_room_find_invitations", send_links: true }, autorizacion: null, modo: "si", pausarCorreoRfx: true })?.body.code).toBe("OUTREACH_EMAIL_PAUSED");
  });

  it.each([handler, ratewareHandler])("el envío nuevo usa el proveedor configurado; lo ya enviado se acredita con el original", async (endpoint) => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const recibo = {
      send_attempt_id: "00000000-0000-4000-8000-000000000015", provider_message_id: "correo-fixture",
      send_result: { operation_id: OP, approval_contract: "outreach-version-v1", approved_updated_at: "v1", stage: "completed",
        channel: "email", provider: "gmail", outcome: "accepted", attempt_id: "00000000-0000-4000-8000-000000000015", provider_message_id: "correo-fixture" }
    };
    let mensaje: Record<string, unknown> = { status: "drafted" };
    const acciones: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      acciones.push(b.action);
      const r = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (b.action === "list_rfx_detail") return r(evento("open", [lv()], "2099-01-01"));
      if (b.action === "get_outreach_message") return r({ row: { id: b.id, rfx_event_id: EV, updated_at: "v1", status: "drafted" } });
      if (b.action === "list_outreach_messages") return r({ rows: [{ id: "m1", rfx_event_id: EV, rfx_lane_vendor_id: "lv-1", vendor_id: "v1", updated_at: "v1", metadata: {}, ...mensaje }] });
      if (b.action === "list_rfx_invitation_wave_reviews") return r({ rows: [{ vendor_id: "v1", reviewed: true, reviewed_at: "2026-11-27T12:00:00Z" }] });
      return r({ sent: 1 });
    });
    const envio = (provider: string) => llamar({
      action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1"], provider, channel: "email",
      expected_versions: [{ id: "m1", updated_at: "v1" }],
      confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP
    }, "rateware-api", endpoint);
    for (const [configurado, pedido] of [["resend", "gmail"], ["", "resend"], ["gmail", "resend"]]) {
      process.env.VITE_FR8BID_OUTREACH_PROVIDER = configurado;
      expect(await envio(pedido)).toMatchObject({ code: 409, body: { code: "PROVEEDOR_DISTINTO" } });
    }
    expect(acciones).not.toContain("send_outreach_messages");
    // Reintento de una tanda que ya salió por Gmail después de cambiar a Resend: se acredita, no se reenvía.
    process.env.VITE_FR8BID_OUTREACH_PROVIDER = "resend";
    mensaje = { status: "sent", ...recibo };
    expect(await envio("gmail")).toMatchObject({ code: 200, body: { duplicate: true, already_sent: ["m1"] } });
    expect(acciones).not.toContain("send_outreach_messages");
    // Con el proveedor configurado, el envío nuevo sale.
    mensaje = { status: "drafted" };
    expect((await envio("resend")).code).toBe(200);
    expect(acciones).toContain("send_outreach_messages");
  });

  it.each([handler, ratewareHandler])("ninguna respuesta trae claves con el id de HDships", async (endpoint) => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const HD = "5894a5f1-f523-40b1-963e-445ab780b5f9";
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ origins: { [HD]: 4, [`lane-${HD}`]: 1, otro: 2 } }), { status: 200 }));
    const r = await llamar({ action: "list_rfx_events" }, "rateware-api", endpoint);
    expect(JSON.stringify(r.body)).not.toContain(HD);
    expect(r.body.origins).toEqual({ otro: 2 });
  });

  it("devuelve las filas del equipo sin tokens de liga", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const liga = (t: string) => `Cotiza aquí: https://x/rfx-bid.html?token=${t}&lang=es`;
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ lanes: [{ invitations: [
      { id: "lv", invitation_token: "secreto", text_body: liga("tok-carrier-uno-123456"), html_body: `<a href="https://x/rfx-bid.html?lang=en&amp;token=tok-carrier-uno-123456">Bid</a>` },
      { id: "lw", text_body: liga("tok-carrier-dos-987654") }
    ] }] }), { status: 200 }));
    const r = await llamar({ action: "list_rfx_detail", event_id: EV });
    const json = JSON.stringify(r.body);
    expect(json).not.toContain("secreto");
    // Segunda ronda de Codex: el token del Bid Room tampoco viaja dentro del texto.
    expect(json).not.toContain("tok-carrier-uno-123456");
    expect(json).not.toContain("tok-carrier-dos-987654");
    const [a, b] = r.body.lanes[0].invitations;
    const marcaDe = (t: string) => /token=(oculto-[a-z0-9]+)/.exec(t)?.[1];
    // La revisión masiva sigue comparando ligas: misma liga, misma marca; otra liga, otra marca.
    expect(marcaDe(a.text_body)).toBeTruthy();
    expect(marcaDe(a.text_body)).toBe(marcaDe(a.html_body));
    expect(marcaDe(a.text_body)).not.toBe(marcaDe(b.text_body));
    expect(a.text_body).toMatch(/^Cotiza aquí: https:\/\/x\/rfx-bid\.html\?token=oculto-[a-z0-9]+&lang=es$/);
  });

  it("las ligas que el equipo genera (perfil, RFI) salen completas para poder mandarlas", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ url: "https://app/carrier-profile.html?token=abc123", token: "rfi-tok", link: "https://app/customer-rfi.html?token=rfi-tok" }), { status: 200 }));
    for (const action of ["create_vendor_profile_request", "create_rfx_rfi_magic_link"]) {
      const r = await llamar({ action, vendor_id: "v1" });
      expect(r.body).toEqual({ url: "https://app/carrier-profile.html?token=abc123", token: "rfi-tok", link: "https://app/customer-rfi.html?token=rfi-tok" });
    }
  });

  it("por /api/funcion el evento solo se edita o publica en borrador y no se preparan invitaciones cerrado", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    let estado = "archived";
    const llamadas: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      llamadas.push(b.action);
      if (b.action === "list_rfx_detail") return new Response(JSON.stringify(evento(estado, [lv()], "2020-01-01")), { status: 200 });
      // Lectura completa por evento, como rateware-api con rfx_event_id; «incompleto» simula una respuesta parcial.
      if (b.action === "list_outreach_campaigns") {
        const rows = b.rfx_event_id === EV ? [{ id: "c1", rfx_event_id: EV }] : [{ id: "c2", rfx_event_id: b.rfx_event_id }];
        return new Response(JSON.stringify({ rows, total: rows.length, complete: b.rfx_event_id !== "incompleto", has_more: false, campaign_read_version: 1, rfx_event_id: b.rfx_event_id, organization_id: "org" }), { status: 200 });
      }
      if (b.action === "list_outreach_messages") return new Response(JSON.stringify({ rows: [{ id: "m-adj", rfx_event_id: EV, updated_at: "v", metadata: { notice_type: "rfx_award_closeout" } }] }), { status: 200 });
      return new Response(JSON.stringify({ row: { id: EV } }), { status: 200 });
    });
    expect((await llamar({ action: "update_rfx_event", id: EV, patch: { status: "open" } })).body.code).toBe("EVENTO_NO_BORRADOR");
    expect((await llamar({ action: "update_rfx_event", id: EV, patch: { name: "otro", customer_id: "c2" } })).body.code).toBe("EVENTO_NO_BORRADOR");
    estado = "open";
    // La campaña se comprueba en la lectura completa de su evento.
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c1", rfx_event_id: EV, channel: "email" })).body.code).toBe("EVENTO_CERRADO");
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c2", rfx_event_id: EV, channel: "email" })).body.code).toBe("CAMPANA_DE_OTRO_EVENTO");
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c2", rfx_event_id: "incompleto", channel: "email" })).body.code).toBe("CAMPANA_NO_VERIFICADA");
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c1", channel: "email" })).body.code).toBe("FALTA_EVENTO");
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c1", rfx_event_id: EV, event_id: "otro", channel: "email" })).body.code).toBe("EVENTO_CONTRADICTORIO");
    expect((await llamar({ action: "generate_outreach_drafts", channel: "email" })).body.code).toBe("FALTA_CAMPANA");
    expect((await llamar({ action: "update_rfx_event", id: EV, event_id: "otro", patch: { status: "open" } })).body.code).toBe("EVENTO_CONTRADICTORIO");
    // La Cola no envía avisos de adjudicación: solo la página del evento.
    estado = "awarded";
    expect((await llamar({ action: "send_outreach_messages", rfx_event_id: EV, ids: ["m-adj"], expected_versions: [{ id: "m-adj", updated_at: "v" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP })).body.code).toBe("EN_LA_MESA");
    estado = "open";
    expect(llamadas.filter((a) => !a.startsWith("list_"))).toEqual([]);
    estado = "draft";
    expect((await llamar({ action: "update_rfx_event", id: EV, patch: { name: "otro" } })).code).toBe(200);
    expect(llamadas).toContain("update_rfx_event");
  });

  it("una campaña fuera de las primeras 100 se encuentra en la lectura del evento y Rateware recibe el cuerpo de siempre", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const enviados: any[] = [];
    let estado = "open";
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      enviados.push(b);
      if (b.action === "list_rfx_detail") return new Response(JSON.stringify(evento(estado, [lv()], "2099-01-01")), { status: 200 });
      if (b.action === "list_outreach_campaigns") {
        const rows = Array.from({ length: 150 }, (_, i) => ({ id: `c${i}`, rfx_event_id: EV }));
        return new Response(JSON.stringify({ rows, total: 150, complete: true, has_more: false, campaign_read_version: 1, rfx_event_id: EV, organization_id: "org" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const r = await llamar({ action: "generate_outreach_drafts", campaign_id: "c120", rfx_event_id: EV, channel: "email", operation_id: OP });
    expect(r.code).toBe(200);
    const generar = enviados.find((b) => b.action === "generate_outreach_drafts");
    expect(generar).toMatchObject({ campaign_id: "c120", channel: "email" });
    expect(generar).not.toHaveProperty("rfx_event_id");
    // Tercera ronda de Codex: el lanzamiento prepara en borrador, antes de publicar.
    estado = "draft";
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c3", rfx_event_id: EV, channel: "email", operation_id: OP })).code).toBe(200);
    estado = "archived";
    expect((await llamar({ action: "generate_outreach_drafts", campaign_id: "c3", rfx_event_id: EV, channel: "email", operation_id: OP })).body.code).toBe("EVENTO_CERRADO");
  });

  it("el WhatsApp de la Cola pasa por los candados: evento, canal, versión y evento abierto", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    let due = "2099-01-01";
    let revisado = true;
    const llamadas: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      llamadas.push(b.action);
      if (b.action === "list_rfx_detail") return new Response(JSON.stringify(evento("open", [lv()], due)), { status: 200 });
      if (b.action === "list_outreach_messages") return new Response(JSON.stringify({ rows: [
        { id: "w1", channel: "whatsapp", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1" },
        { id: "e1", channel: "email", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1" }
      ] }), { status: 200 });
      if (b.action === "list_rfx_invitation_wave_reviews") return new Response(JSON.stringify({ rows: revisado ? [revision("v1", true)] : [revision("v1", true), revision("v1", false, "2026-11-28T12:00:00Z")] }), { status: 200 });
      return new Response(JSON.stringify({ sent: 1 }), { status: 200 });
    });
    const enviar = (ids: string[], versiones: any[], extra: Record<string, unknown> = {}) =>
      llamar({ action: "send_whatsapp_outreach_messages", rfx_event_id: EV, ids, expected_versions: versiones, confirmed: true, confirmation_action: "send_whatsapp_outreach_messages", operation_id: OP, ...extra });
    const revision = (vendor_id: string, reviewed: boolean, reviewed_at = "2026-11-27T12:00:00Z") => ({ vendor_id, reviewed, reviewed_at });
    const aprobada = (id: string, updated_at = "v1") => ({ id, updated_at, whatsapp_approval: { fingerprint: "f", signature: "s" } });
    expect((await enviar(["w1"], [aprobada("w1")], { rfx_event_id: null })).body.code).toBe("FALTA_EVENTO");
    expect((await enviar(["w1"], [{ id: "w1", updated_at: "v1" }])).body.code).toBe("SIN_VERSION");
    expect((await enviar(["otro"], [aprobada("otro")])).body.code).toBe("MENSAJE_AJENO");
    expect((await enviar(["e1"], [aprobada("e1")])).body.code).toBe("MENSAJE_AJENO");
    expect((await enviar(["w1"], [aprobada("w1", "v0")])).body.code).toBe("VERSION_CAMBIO");
    due = "2020-01-01";
    expect((await enviar(["w1"], [aprobada("w1")])).body.code).toBe("EVENTO_CERRADO");
    due = "2099-01-01";
    // Tercera ronda de Codex: si quitaron «Revisado» después de aprobar el mensaje, no sale.
    revisado = false;
    expect((await enviar(["w1"], [aprobada("w1")])).body.code).toBe("CARRIER_SIN_REVISION");
    revisado = true;
    expect(llamadas.filter((a) => !a.startsWith("list_"))).toEqual([]);
    expect((await enviar(["w1"], [aprobada("w1")])).code).toBe(200);
    expect(llamadas).toContain("send_whatsapp_outreach_messages");
  });


  it("send_outreach_messages exige el evento y la versión exacta, como en la página", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const llamadas: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      llamadas.push(JSON.parse(init.body).action);
      return new Response(JSON.stringify({ sent: 1 }), { status: 200 });
    });
    const sinEvento = await llamar({ action: "send_outreach_messages", ids: ["m1"], expected_versions: [{ id: "m1", updated_at: "v1" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP });
    expect(sinEvento.body.code).toBe("FALTA_EVENTO");
    const sinVersion = await llamar({ action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1"], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP });
    expect(sinVersion.body.code).toBe("FALTA_VERSION");
    expect(llamadas).not.toContain("send_outreach_messages");
  });

  it("cuarta ronda de Codex: publicar o editar en borrador manda expected_status; el token tampoco va codificado en Gmail", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    const enviados: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      enviados.push(b);
      if (b.action === "list_rfx_detail") return new Response(JSON.stringify({ ...evento("draft", [lv()], "2099-01-01"),
        notices: [{ gmail_compose_url: "https://mail.google.com/mail/?view=cm&body=Cotiza%20en%20https%3A%2F%2Fx%2Frfx-bid.html%3Flang%3Des%26token%3Dtok-secreto-777%20gracias" }] }), { status: 200 });
      return new Response(JSON.stringify({ row: { id: EV } }), { status: 200 });
    });
    expect((await llamar({ action: "update_rfx_event", id: EV, patch: { name: "nuevo" } })).code).toBe(200);
    expect(enviados.find((b) => b.action === "update_rfx_event")).toMatchObject({ expected_status: "draft" });
    expect((await llamar({ action: "update_rfx_event", id: EV, patch: { name: "x" }, expected_status: "open" })).body.code).toBe("ESTADO_ESPERADO_INVALIDO");
    const r = await llamar({ action: "list_rfx_detail", event_id: EV });
    expect(JSON.stringify(r.body)).not.toContain("tok-secreto-777");
    expect(r.body.notices[0].gmail_compose_url).toMatch(/token%3Doculto-[a-z0-9]+%20gracias$/);
    // Por la página del evento (proxy), publicar también lleva expected_status.
    const env: any[] = [];
    const enviar = async (_s: string, b: any) => {
      env.push(b);
      if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("draft", [lv()], "2099-01-01") };
      return { status: 200, headers: {}, body: { row: { id: EV } } };
    };
    await manejar("rateware-api", { action: "update_rfx_event", event_id: EV, patch: { status: "open" } }, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
    expect(env.find((b) => b.action === "update_rfx_event")).toMatchObject({ expected_status: "draft" });
  });

  it("cuarta ronda de Codex: el WhatsApp solo va a un carrier que sigue invitado", async () => {
    process.env.RATEWARE_SUPABASE_URL = "https://rw.example";
    process.env.RATEWARE_SUPABASE_ANON_KEY = "anon";
    process.env.FR8BID_ESCRITURAS_REALES = "si";
    let invitacion: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      const b = JSON.parse(init.body);
      if (b.action === "list_rfx_detail") return new Response(JSON.stringify(evento("open", [lv(invitacion)], "2099-01-01")), { status: 200 });
      if (b.action === "list_outreach_messages") return new Response(JSON.stringify({ rows: [{ id: "w1", channel: "whatsapp", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1", rfx_lane_vendor_id: "lv-1" }] }), { status: 200 });
      if (b.action === "list_rfx_invitation_wave_reviews") return new Response(JSON.stringify({ rows: [{ vendor_id: "v1", reviewed: true, reviewed_at: "2026-11-27T12:00:00Z" }] }), { status: 200 });
      return new Response(JSON.stringify({ sent: 1 }), { status: 200 });
    });
    const enviar = () => llamar({ action: "send_whatsapp_outreach_messages", rfx_event_id: EV, ids: ["w1"], expected_versions: [{ id: "w1", updated_at: "v1", whatsapp_approval: { fingerprint: "f" } }], confirmed: true, confirmation_action: "send_whatsapp_outreach_messages", operation_id: OP });
    invitacion = { invitation_status: "archived" };
    expect((await enviar()).body.code).toBe("CARRIER_NO_INVITADO");
    invitacion = { vendor_id: "otro" };
    expect((await enviar()).body.code).toBe("CARRIER_NO_INVITADO");
    invitacion = {};
    expect((await enviar()).code).toBe(200);
  });

  const reciboGmail = {
    send_attempt_id: "00000000-0000-4000-8000-000000000015", provider_message_id: "correo-fixture",
    send_result: { operation_id: OP, approval_contract: "outreach-version-v1", approved_updated_at: "v1", stage: "completed",
      channel: "email", provider: "gmail", outcome: "accepted", attempt_id: "00000000-0000-4000-8000-000000000015", provider_message_id: "correo-fixture" }
  };

  it.each([true, false])("concilia una tanda mixta y conserva el fallo del envío pendiente (%s)", async (exito) => {
    const escritos: unknown[][] = [];
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["anterior", "actual"],
      expected_versions: ["anterior", "actual"].map(id => ({ id, updated_at: "v1" })),
      provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP };
    const enviar = async (_s: string, b: any) => {
      if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv()], "2099-01-01") };
      if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v1", status: "drafted" } } };
      if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: [
        { id: "anterior", vendor_id: "v1", status: "sent", ...reciboGmail }, { id: "actual", vendor_id: "v1", status: "drafted" }
      ].map(m => ({ ...m, rfx_event_id: EV, rfx_lane_vendor_id: "lv-1", updated_at: "v1", metadata: {} })) } };
      if (b.action === "list_rfx_invitation_wave_reviews") return { status: 200, headers: {}, body: { rows: [{ vendor_id: "v1", reviewed: true, reviewed_at: "2026-11-27T12:00:00Z" }] } };
      expect(b.action).toBe("send_outreach_messages");
      escritos.push(b.ids);
      expect(b.expected_versions).toEqual([{ id: "actual", updated_at: "v1" }]);
      return { status: 200, headers: {}, body: { sent: exito ? 1 : 0, failed: exito ? 0 : 1 } };
    };
    const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY });
    expect(escritos).toEqual([["actual"]]);
    expect(r).toMatchObject({ status: 200, body: { sent: exito ? 2 : 1, failed: exito ? 0 : 1, already_sent: ["anterior"] } });
  });

  it("repetir una tanda ya enviada no reenvía nada, aunque el plazo venció (Rateware no recupera por operation_id)", async () => {
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1"], expected_versions: [{ id: "m1", updated_at: "v1" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP };
    const correr = async (status: string, prueba: Record<string, unknown> = {}) => {
      const env: string[] = [];
      const enviar = async (_s: string, b: any) => {
        env.push(b.action);
        if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv()], "2020-01-01") };
        if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v1", status: "drafted" } } };
        if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: [{ id: "m1", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1", status, metadata: {}, ...prueba }] } };
        return { status: 200, headers: {}, body: { sent: 0, receipt: "guardado" } };
      };
      const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
      return { code: r.body?.code ?? r.status, env };
    };
    expect(await correr("drafted")).toMatchObject({ code: "EVENTO_CERRADO" });
    for (const prueba of [{}, { ...reciboGmail, send_result: { ...reciboGmail.send_result, approved_updated_at: "otra-version" } },
      { ...reciboGmail, send_result: { ...reciboGmail.send_result, operation_id: "00000000-0000-4000-8000-000000000010" } },
      { ...reciboGmail, send_result: { ...reciboGmail.send_result, stage: "manual_status" } },
      { ...reciboGmail, provider_message_id: "otro-mensaje" }]) {
      const sinPrueba = await correr("sent", prueba);
      expect(sinPrueba.code).toBe("OUTREACH_RECEIPT_UNCERTAIN");
      expect(sinPrueba.env).not.toContain("send_outreach_messages");
    }
    const repetida = await correr("sent", reciboGmail);
    expect(repetida.code).toBe(200);
    expect(repetida.env).not.toContain("send_outreach_messages");
  });

  it("quinta ronda de Codex: un envío fallido no cuenta como recibo y pasa por los candados", async () => {
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1"], expected_versions: [{ id: "m1", updated_at: "v1" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: "9b1c2d3e-4f50-4a6b-8c7d-8e9f0a1b2c3d" };
    const correr = async (mensaje: Record<string, unknown>, due = "2020-01-01") => {
      const env: string[] = [];
      const enviar = async (_s: string, b: any) => {
        env.push(b.action);
        if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv()], due) };
        if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v1", status: "drafted" } } };
        if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: [{ id: "m1", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1", rfx_lane_vendor_id: "lv-1", metadata: {}, ...mensaje }] } };
        return { status: 200, headers: {}, body: { sent: 1 } };
      };
      const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
      return { code: r.body?.code ?? r.status, escribio: env.includes("send_outreach_messages") };
    };
    // Rateware llena send_completed_at también cuando falla; con plazo vencido, un fallido no sale.
    expect(await correr({ status: "failed", send_completed_at: "2026-11-28T10:00:00Z" })).toEqual({ code: "EVENTO_CERRADO", escribio: false });
    expect(await correr({ status: "drafted", send_completed_at: "2026-11-28T10:00:00Z" })).toEqual({ code: "EVENTO_CERRADO", escribio: false });
    expect(await correr({ status: "sent", send_error: "smtp 550" })).toEqual({ code: "OUTREACH_RECEIPT_UNCERTAIN", escribio: false });
  });

  it("quinta ronda de Codex: el correo solo va a una invitación vigente", async () => {
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1"], expected_versions: [{ id: "m1", updated_at: "v1" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP };
    const correr = async (invitacion: Record<string, unknown>, mensaje: Record<string, unknown> = {}) => {
      const env: string[] = [];
      const enviar = async (_s: string, b: any) => {
        env.push(b.action);
        if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv(invitacion)], "2099-01-01") };
        if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v1", status: "drafted" } } };
        if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: [{ id: "m1", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1", rfx_lane_vendor_id: "lv-1", status: "drafted", metadata: {}, ...mensaje }] } };
        if (b.action === "list_rfx_invitation_wave_reviews") return { status: 200, headers: {}, body: { rows: [{ vendor_id: "v1", reviewed: true, reviewed_at: "2026-11-27T12:00:00Z" }] } };
        return { status: 200, headers: {}, body: { sent: 1 } };
      };
      const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
      return { code: r.body?.code ?? r.status, escribio: env.includes("send_outreach_messages") };
    };
    for (const invitation_status of ["archived", "removed", "declined"])
      expect(await correr({ invitation_status })).toEqual({ code: "CARRIER_NO_INVITADO", escribio: false });
    expect(await correr({ vendor_id: "otro" })).toEqual({ code: "CARRIER_NO_INVITADO", escribio: false });
    expect(await correr({}, { rfx_lane_vendor_id: "lv-borrada" })).toEqual({ code: "CARRIER_NO_INVITADO", escribio: false });
    expect(await correr({})).toEqual({ code: 200, escribio: true });
  });

  it("quinta ronda de Codex: la liga del Bid Room se oculta con cualquier codificación equivalente", async () => {
    const { ocultarLigasBidRoom, sinSecretos } = await import("../src/servidor/proxy");
    const casos = [
      "https://fr8bid.heymarksman.com/rfx-bid?%74oken=SECRETO1",
      "https://x/rfx-bid?%54%4F%4B%45%4E=SECRETO2",
      "https://x/%72fx-bid?token=SECRETO3",
      "body=https%3A%2F%2Fx%2Frfx-bid%3F%2574oken%3DSECRETO4%26b%3D1",
      "https://x/rfx-bid?token=SECR%2FETO5&a=1"
    ];
    for (const t of casos) {
      const fuera = ocultarLigasBidRoom(t);
      expect(fuera).not.toMatch(/SECR/);
      expect(fuera).toMatch(/oculto-[a-z0-9]+/);
    }
    expect(ocultarLigasBidRoom("Hola%20mundo, sin liga")).toBe("Hola%20mundo, sin liga");
    expect(sinSecretos("https://x/y?%74oken=SECRETO6")).not.toContain("SECRETO6");
  });

  it("sexta ronda de Codex: la liga tampoco se escapa con entidades HTML en html_body", async () => {
    const { ocultarLigasBidRoom, sinTokensDeInvitacion, sinSecretos } = await import("../src/servidor/proxy");
    const casos = [
      '<a href="https://x/rfx-bid.html?&amp;#116;oken=SECRETO1">Cotizar</a>',
      '<a href="https://x/rfx-bid.html?&#116;oken=SECRETO2">Cotizar</a>',
      '<a href="https://x/rfx-bid.html?&#x74;&#x6F;ken=SECRETO3">Cotizar</a>',
      '<a href="https://x/rfx-bid.html?lang=es&#38;token=SECRETO4">Cotizar</a>',
      '<a href="https://x/rfx-bid.html?token&equals;SECRETO5">Cotizar</a>',
      '<a href="https://x/rfx&#45;bid.html&quest;token=SECRETO6">Cotizar</a>'
    ];
    for (const t of casos) {
      const fuera = ocultarLigasBidRoom(t);
      expect([t, /SECRETO/.test(fuera)]).toEqual([t, false]);
      expect(fuera).toMatch(/oculto-[a-z0-9]+/);
    }
    const r = sinTokensDeInvitacion({ html_body: casos[0], text_body: "sin liga &amp; nada" });
    expect(JSON.stringify(r)).not.toContain("SECRETO");
    expect(r.text_body).toBe("sin liga &amp; nada");
    // Una entidad que arma marcado (&#60; = «<») no se decodifica.
    expect(ocultarLigasBidRoom("&#60;b&#62; hola")).toBe("&#60;b&#62; hola");
    expect(sinSecretos('<a href="https://x/y?&#116;oken=SECRETO7">x</a>')).not.toContain("SECRETO7");
  });

  it("séptima ronda de Codex: quitar una adjudicación con dos participaciones distintas no pasa", async () => {
    const env: any[] = [];
    let entregaPrevia = true;
    const enviar = async (_s: string, b: any) => {
      env.push(b);
      if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv({ id: "lv-abierta" }), lv({ id: "lv-entregada", vendor_id: "v2", rateware_closeout_at: entregaPrevia ? "2026-11-20T00:00:00Z" : null })], "2020-01-01") };
      return { status: 200, headers: {}, body: { ok: true } };
    };
    const quitar = (extra: Record<string, unknown>) => manejar("rateware-api", { action: "clear_rfx_award", event_id: EV, ...extra }, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
    expect((await quitar({ rfx_lane_vendor_id: "lv-abierta", id: "lv-entregada" })).body.code).toBe("PARTICIPACION_CONTRADICTORIA");
    expect((await quitar({ id: "lv-entregada" })).body.code).toBe("EVENTO_ENTREGADO");
    expect((await quitar({ id: "lv-abierta" })).body.code).toBe("EVENTO_ENTREGADO");
    expect(env.some((b) => b.action === "clear_rfx_award")).toBe(false);
    entregaPrevia = false;
    expect((await quitar({ rfx_lane_vendor_id: "lv-abierta" })).status).toBe(200);
    expect(env.find((b) => b.action === "clear_rfx_award")).toMatchObject({ rfx_lane_vendor_id: "lv-abierta", id: "lv-abierta" });
  });

  it("séptima ronda de Codex: el mismo token escrito distinto lleva la misma marca", async () => {
    const { ocultarLigasBidRoom } = await import("../src/servidor/proxy");
    const marcaDe = (t: string) => /oculto-[a-z0-9]+/.exec(ocultarLigasBidRoom(t))?.[0];
    const a = marcaDe("https://x/rfx-bid?token=abc123");
    expect(a).toBeTruthy();
    expect(marcaDe("https://x/rfx-bid?token=%61bc123")).toBe(a);
    expect(marcaDe("https%3A%2F%2Fx%2Frfx-bid%3Ftoken%3D%2561bc123")).toBe(a);
    expect(marcaDe("https://x/rfx-bid?token=otro")).not.toBe(a);
  });

  it("séptima ronda de Codex: más de 2 000 mensajes sin encontrar el elegido da un error explícito", async () => {
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["buscado"], expected_versions: [{ id: "buscado", updated_at: "v1" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP };
    const env: string[] = [];
    const enviar = async (_s: string, b: any) => {
      env.push(b.action);
      if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv()], "2099-01-01") };
      if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: Array.from({ length: 200 }, (_, i) => ({ id: `m-${b.offset + i}`, rfx_event_id: EV, metadata: {} })) } };
      return { status: 200, headers: {}, body: { sent: 1 } };
    };
    const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
    expect(r.body.code).toBe("DEMASIADOS_MENSAJES");
    expect(env).not.toContain("send_outreach_messages");
  });

  it("octava ronda: en una tanda mezclada, lo ya enviado se quita y solo sale lo pendiente", async () => {
    const tanda = { action: "send_outreach_messages", rfx_event_id: EV, ids: ["m1", "m2"], expected_versions: [{ id: "m1", updated_at: "v1" }, { id: "m2", updated_at: "v2" }], provider: "gmail", channel: "email", confirmed: true, confirmation_action: "send_outreach_messages", operation_id: OP };
    const env: any[] = [];
    const enviar = async (_s: string, b: any) => {
      env.push(JSON.parse(JSON.stringify(b)));
      if (b.action === "list_rfx_detail") return { status: 200, headers: {}, body: evento("open", [lv()], "2099-01-01") };
      if (b.action === "get_outreach_message") return { status: 200, headers: {}, body: { row: { id: b.id, rfx_event_id: EV, updated_at: "v2", status: "drafted" } } };
      if (b.action === "list_outreach_messages") return { status: 200, headers: {}, body: { rows: [
        { id: "m1", rfx_event_id: EV, updated_at: "v1", vendor_id: "v1", rfx_lane_vendor_id: "lv-1", status: "sent", metadata: {}, ...reciboGmail },
        { id: "m2", rfx_event_id: EV, updated_at: "v2", vendor_id: "v1", rfx_lane_vendor_id: "lv-1", status: "drafted", metadata: {} }] } };
      if (b.action === "list_rfx_invitation_wave_reviews") return { status: 200, headers: {}, body: { rows: [{ vendor_id: "v1", reviewed: true, reviewed_at: "2026-11-27T12:00:00Z" }] } };
      return { status: 200, headers: {}, body: { sent: 1 } };
    };
    const r = await manejar("rateware-api", tanda, "Bearer x", { enviar, permitirEscrituras: true, real: true, hoy: () => HOY } as any);
    expect(r.status).toBe(200);
    expect(env.find((b) => b.action === "send_outreach_messages")).toMatchObject({ ids: ["m2"], expected_versions: [{ id: "m2", updated_at: "v2" }] });
  });
});
