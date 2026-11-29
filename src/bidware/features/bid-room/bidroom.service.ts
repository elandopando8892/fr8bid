import { q } from "../../i18n/bid-room-quote";
import { getLang } from "../../i18n/language";
import { lockedBrokeragePolicy } from "../../../../packages/carrier-commercial/locked-policy.mjs";
import { acceptedCommercialModels } from "../../../dominio/modelosAceptados";
import { callRfxBidApi, ApiError } from "@/lib/api-client";
import { leerCantidad, leerMonto, leerNumero, monedaEscrita } from "../../../dominio/montos";

/**
 * Carrier private Bid Room, over the token-based `rfx-bid-api`. The invitation
 * token IS the credential — there is no login.
 *
 * The contract detail that shapes this whole screen: **one invitation covers
 * one lane, and every lane in the carrier's book carries its OWN
 * `invitation_token`.** The token in the URL only opens the door; to price lane
 * N you must submit against that lane's token. Submitting everything against
 * the URL token would quietly re-price the same lane over and over.
 */

export type PrivateWorkspace = "master" | "bids" | "award" | "chat";

/** The event as the book projects it (rfx-bid-api publicEvent). */
export interface BookEvent {
  id?: string;
  rfx_id?: string;
  name?: string;
  event_type?: string;
  status?: string;
  due_date?: string | null;
  /** When the operation is expected to start (arranque estimado). */
  operation_start_date?: string | null;
  bid_visibility_mode?: string;
  rfx_master_package?: { segments?: Record<string, unknown>[] } & Record<string, unknown>;
}

/** rfx-bid-api dueState: the deadline is the due date at 23:59:59 Mexico City. */
export interface DueState {
  due_date?: string | null;
  days_remaining?: number | null;
  status?: "open" | "closing" | "closed" | "no_deadline" | "unknown";
}

export interface BookLane {
  rfx_lane_id: string;
  rfx_event_id?: string;
  invitation_id?: string;
  /** The token to submit THIS lane with. */
  invitation_token?: string;
  participation_status?: string;
  /** quoted | invited | declined | withdrawn | awarded | backup | not_awarded */
  business_status?: string;
  bid_rate?: number | null;
  /** Declared on the saved bid; older API responses expose only a display default. */
  bid_currency?: string | null;
  currency?: string | null;
  lane_number?: number | string | null;
  origin?: string;
  destination?: string;
  equipment?: string;
  weekly_volume?: number | string | null;
  due_state?: DueState;
  event?: BookEvent;
  [key: string]: unknown;
}

export interface InvitationResponse {
  invitation?: Record<string, unknown>;
  live_board?: Record<string, unknown>;
  carrier_book?: {
    invited?: BookLane[];
    /** Open lanes of this RFx owner the carrier was not invited to. */
    open_not_invited?: BookLane[];
    carrier?: { vendor_name?: string };
    [k: string]: unknown;
  };
  bid_history?: Record<string, unknown>[];
  segment_confirmations?: Record<string, unknown>[];
  [key: string]: unknown;
}

/**
 * `carrier_book` rows carry the lane itself under `lane` (origin, equipment,
 * the six rubro texts, the segment) and the event under `event`. Everything in
 * the Bid Room reads the lane's fields flat, so they are lifted here; the row's
 * own values (currency, status, token, notes) win over the lane's.
 */
function flattenBookRow<T extends Record<string, unknown>>(row: T): T {
  const lane = (row.lane ?? {}) as Record<string, unknown>;
  const { id: laneId, ...laneFields } = lane;
  // The lane currency can prefill a new quote. A saved rate has only its invitation's currency.
  return { ...laneFields, rfx_lane_id: laneId, ...row, ...(row.bid_rate != null ? { currency: row.bid_currency ?? null } : {}) };
}

/**
 * The backend returns the book ordered by last update, so a lane jumps to the
 * top every time it is quoted. Carriers read it against the route table in
 * the invitation email, which follows the event's lane numbers. Events keep
 * the order in which they first appear.
 */
function byLaneNumber<T extends Record<string, unknown>>(rows: T[]): T[] {
  const eventOrder = new Map<string, number>();
  rows.forEach((r) => {
    const key = String(r.rfx_event_id ?? "");
    if (!eventOrder.has(key)) eventOrder.set(key, eventOrder.size);
  });
  const num = (r: T) => {
    const n = Number(r.lane_number);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  };
  return [...rows].sort(
    (a, b) =>
      eventOrder.get(String(a.rfx_event_id ?? ""))! - eventOrder.get(String(b.rfx_event_id ?? ""))! ||
      num(a) - num(b),
  );
}

export async function getInvitation(token: string) {
  const res = await callRfxBidApi<InvitationResponse>("get_invitation", { token });
  const book = res.carrier_book;
  if (book) {
    book.invited = byLaneNumber((book.invited ?? []).map(flattenBookRow));
    book.open_not_invited = (book.open_not_invited ?? []).map(flattenBookRow);
  }
  return res;
}

/**
 * The link's own event. The book spans every event of this RFx owner that
 * invited the carrier, past ones included; rateware's portal shows only the
 * link's event (currentEventBookRows), and so does this one.
 */
export function eventLanes(book: InvitationResponse["carrier_book"], eventId: string): BookLane[] {
  return (book?.invited ?? []).filter((l) => String(l.rfx_event_id ?? "") === eventId);
}

/** The carrier's other events that can still be quoted, each opened with one of its own lane tokens. */
export function otherOpenEvents(book: InvitationResponse["carrier_book"], eventId: string) {
  const groups = new Map<string, { event: BookEvent; lanes: BookLane[] }>();
  for (const lane of book?.invited ?? []) {
    const id = String(lane.rfx_event_id ?? "");
    if (!id || id === eventId || !lane.invitation_token || windowClosed(lane)) continue;
    const group = groups.get(id) ?? { event: lane.event ?? {}, lanes: [] };
    group.lanes.push(lane);
    groups.set(id, group);
  }
  return [...groups.values()];
}

/**
 * The event's deadline. Every lane row carries the server's own reading
 * (dueState); without lanes it is worked out the same way: the due date at
 * 23:59:59 Mexico City.
 */
export function dueOf(lanes: BookLane[], dueDate?: string | null): DueState {
  const fromServer = lanes.find((l) => l.due_state?.status)?.due_state;
  if (fromServer) return fromServer;
  if (!dueDate) return { due_date: null, days_remaining: null, status: "no_deadline" };
  const at = new Date(`${String(dueDate).slice(0, 10)}T23:59:59-06:00`);
  if (Number.isNaN(at.getTime())) return { due_date: dueDate, days_remaining: null, status: "unknown" };
  const ms = at.getTime() - Date.now();
  const days = Math.ceil(ms / 86400000);
  return { due_date: dueDate, days_remaining: days, status: ms < 0 ? "closed" : days <= 1 ? "closing" : "open" };
}

/** The bid window, as the server enforces it on submit (bidSubmissionBlockReason). */
export function windowClosed(lane: BookLane): boolean {
  const status = String(lane.event?.status ?? "").toLowerCase();
  return ["closed", "awarded", "archived"].includes(status) || lane.due_state?.status === "closed";
}

export type LaneState =
  | "awarded"
  | "backup"
  | "not_awarded"
  | "declined"
  | "withdrawn"
  | "quoted"
  | "closed"
  | "pending";

/** One status per lane, in the order the server decides it (businessBookStatus). */
export function laneState(lane: BookLane): LaneState {
  const status = String(lane.business_status ?? "").toLowerCase();
  if (status === "awarded" || status === "backup" || status === "not_awarded") return status;
  if (status === "declined" || status === "withdrawn") return status;
  if (status === "quoted" || lane.bid_rate != null) return "quoted";
  return windowClosed(lane) ? "closed" : "pending";
}

/** A lane can be priced while its window is open and it was not awarded. */
export function canQuote(lane: BookLane): boolean {
  const state = laneState(lane);
  return Boolean(lane.invitation_token) && !windowClosed(lane) && !["awarded", "backup", "not_awarded"].includes(state);
}

/**
 * Commercial models, keyed as the portal sends them. "direct_cost_plus", not
 * "cost_plus": the server keeps a legacy fee_plus offer as fee_plus only for
 * the direct_* spellings, so re-sending "cost_plus" would silently re-model
 * it. Percent bounds and blank defaults are the server's own (submit_bid);
 * outside the range the offer is rejected.
 */
export const COMMERCIAL_MODELS = [
  {
    key: "direct_cost_plus",
    label: "Costo + margen",
    pctField: "marksman_margin_pct",
    pctLabel: "Margen sugerido",
    min: 2,
    max: 5,
    blank: 3,
    enter: "Capturas tu costo directo como carrier.",
    effect: "El tablero suma el margen sugerido; la comisión se calcula cuando paga el cliente.",
  },
  {
    key: "carrier_share",
    label: "Carrier comparte facturación",
    pctField: "carrier_share_pct",
    pctLabel: "Share de facturación",
    min: 2,
    max: 5,
    blank: 3,
    enter: "Capturas el all-in que quieres conservar.",
    effect: "Tu tarifa no cambia; el porcentaje se cobra como comisión después del pago del cliente.",
  },
  {
    key: "xbf_buy_sell",
    label: "XBF compra-venta",
    pctField: "marksman_margin_pct",
    pctLabel: "Margen XBF sugerido",
    min: 7.5,
    max: 15,
    blank: 12,
    enter: "Capturas tu tarifa de venta a XBF.",
    effect: "El precio del tablero suma el margen XBF sugerido.",
  },
] as const;

export type ModelKey = (typeof COMMERCIAL_MODELS)[number]["key"];

/**
 * What the carrier picks in the form. "" is no model: choosing one is optional
 * (decided 2026-11-23) and MARKSMAN defines it before awarding.
 */
export type ModelChoice = ModelKey | "";

/** A stored model (cost_plus, fee_plus, sell_share, brokerage…) as one of the three above. */
export function modelKeyOf(stored: unknown): ModelKey {
  const text = String(stored ?? "").toLowerCase().replace(/[\s-]+/g, "_");
  if (["sell_share", "carrier_share", "shared_margin", "share"].includes(text)) return "carrier_share";
  if (["brokerage", "xbf_buy_sell", "xbf", "buy_sell"].includes(text)) return "xbf_buy_sell";
  return "direct_cost_plus";
}

export function modelSpec(key: ModelKey) {
  return COMMERCIAL_MODELS.find((m) => m.key === key) ?? COMMERCIAL_MODELS[0];
}

/** The model's texts in the carrier's language (the constants above stay in Spanish). */
export function modelCopy(key: ModelKey) {
  const { key: k } = modelSpec(key);
  return {
    label: q(`model.${k}.label`),
    pctLabel: q(`model.${k}.pct`),
    enter: q(`model.${k}.enter`),
    effect: q(`model.${k}.effect`),
  };
}

/** Everything `submit_bid` writes. */
export interface BidInput {
  bid_currency?: string;
  bid_rate: number;
  currency: string;
  weekly_capacity: number | null;
  transit_days: number | null;
  valid_through: string | null;
  /** null: the carrier did not choose; the server uses the event's only model or leaves it open. */
  commercial_model: ModelKey | null;
  marksman_margin_pct?: number | null;
  carrier_share_pct?: number | null;
  notes: string;
  equipment_available: boolean | null;
  current_unit_location: string;
  deadhead_distance: number | null;
  deadhead_unit: "mi" | "km";
  unit_details: string;
  eta_pickup: string | null;
  eta_delivery: string | null;
  mirror_account_enabled: boolean;
  availability_validation_status: string;
  availability_validation_notes: string;
  best_alternative_offered: boolean;
  alternative_equipment: string;
  alternative_units: number | null;
  alternative_notes: string;
  /** Marks the quote as final; the backend records it as `best_final`. */
  best_final: boolean;
}

/**
 * The quote form. `submit_bid` REPLACES the whole offer — a field left out is
 * cleared, not kept — so a revision starts from the lane's current values and
 * sends every one of them back, including the ones this form keeps folded.
 */
export interface OfferForm {
  bid_rate: string;
  currency: string;
  weekly_capacity: string;
  transit_days: string;
  valid_through: string;
  commercial_model: ModelChoice;
  pct: string;
  notes: string;
  equipment_available: "" | "yes" | "no";
  current_unit_location: string;
  deadhead_distance: string;
  deadhead_unit: "mi" | "km";
  unit_details: string;
  eta_pickup: string;
  eta_delivery: string;
  mirror_account_enabled: boolean;
  best_alternative_offered: boolean;
  alternative_equipment: string;
  alternative_units: string;
  alternative_notes: string;
  best_final: boolean;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
/**
 * A number already stored (or typed as a number in Excel) back into the form. JavaScript writes
 * 1.125 as "1.125", which a carrier could also mean as 1,125, so the ambiguous form gets a
 * trailing zero ("1.1250"): same value, and the parser reads it as a decimal.
 */
export function numberText(v: unknown): string {
  const text = str(v).trim();
  if (typeof v !== "number" && !/^\d+\.\d+$/.test(text)) return text;
  return /^[1-9]\d{0,2}\.\d{3}$/.test(text) ? `${text}0` : text;
}

/** An ISO instant as a datetime-local value, in the carrier's own clock. */
function toLocalInput(value: unknown): string {
  if (!value) return "";
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const isLockedBrokerage = (lane: BookLane) => Boolean(lockedBrokeragePolicy(lane));

/**
 * The models the lane's event accepts from its carriers, as the portal names
 * them; an event that says nothing accepts all three. cost_plus and fee_plus
 * are both "Costo + margen" here: the server keeps whichever the event accepts.
 */
export function acceptedModelKeys(lane: BookLane): ModelKey[] {
  if (isLockedBrokerage(lane)) return ["xbf_buy_sell"];
  const keys = COMMERCIAL_MODELS.map((m) => m.key);
  const accepted = acceptedCommercialModels(lane);
  return accepted ? keys.filter((key) => accepted.some((model) => modelKeyOf(model) === key)) : keys;
}

/** The lane's own model as a portal key, only while its event still accepts it. */
function storedModelKey(lane: BookLane): ModelKey | null {
  if (!str(lane.commercial_model).trim()) return null;
  const key = modelKeyOf(lane.commercial_model);
  return acceptedModelKeys(lane).includes(key) ? key : null;
}

/**
 * The event's only model as a portal key, or null. It counts Rateware's own
 * models, not the portal's labels: an event that accepts cost_plus and fee_plus
 * shows one option here but has not settled on a model, so its offers still
 * arrive "not chosen" unless the carrier picks the option.
 */
export function eventModelKey(lane: BookLane): ModelKey | null {
  if (isLockedBrokerage(lane)) return "xbf_buy_sell";
  const accepted = acceptedCommercialModels(lane);
  return accepted?.length === 1 ? modelKeyOf(accepted[0]) : null;
}

/**
 * Whether the offer may go without a model: the event has not settled on one
 * and the lane has none of the accepted ones yet. An offer that already has one
 * keeps it (the server would keep it anyway), so "not chosen" would be a lie there.
 */
export function modelIsOptional(lane: BookLane): boolean {
  return !eventModelKey(lane) && !storedModelKey(lane);
}

/**
 * The lane's own model when its event no longer accepts it. Resending the
 * offer changes that model, so the carrier is told before it happens.
 * It compares the portal's options on purpose: cost_plus and fee_plus are one
 * option to the carrier ("Costo + margen", same percentage and same billing
 * terms), so an event moving from one to the other changes nothing the carrier
 * can see or choose. That move keeps the percentage and shows in the offer's
 * history on the event page, where the team tells the two apart.
 */
export function droppedModelKey(lane: BookLane): ModelKey | null {
  if (!str(lane.commercial_model).trim()) return null;
  const key = modelKeyOf(lane.commercial_model);
  // A locked event accepts buy-sell alone, so an offer stored with another model is told as well.
  return acceptedModelKeys(lane).includes(key) ? null : key;
}

/** What happens to a model the event dropped, in the carrier's language; null when there is nothing to say. */
export function droppedModelNotice(lane: BookLane): string | null {
  const dropped = droppedModelKey(lane);
  if (!dropped) return null;
  const only = eventModelKey(lane);
  return only
    ? q("form.modelDroppedOne", modelCopy(dropped).label, modelCopy(only).label)
    : q("form.modelDroppedMany", modelCopy(dropped).label);
}

export function offerForm(lane: BookLane): OfferForm {
  const locked = isLockedBrokerage(lane);
  const stored = storedModelKey(lane);
  // The event's only model is the event's choice, not the carrier's; otherwise
  // the offer starts with its own model or with none.
  const model: ModelChoice = eventModelKey(lane) ?? stored ?? "";
  // A percentage belongs to the model it was stored with.
  const pct = !model || model !== stored ? null : model === "carrier_share" ? lane.carrier_share_pct : lane.marksman_margin_pct;
  const available = lane.equipment_available;
  return {
    bid_rate: numberText(lane.bid_rate),
    currency: str(lane.currency).trim().toUpperCase() || (isRevision(lane) ? "" : "USD"),
    weekly_capacity: numberText(lane.weekly_capacity),
    transit_days: numberText(lane.transit_days),
    valid_through: str(lane.valid_through).slice(0, 10),
    commercial_model: model,
    pct: locked ? "" : numberText(pct),
    notes: str(lane.notes),
    equipment_available: available === true ? "yes" : available === false ? "no" : "",
    current_unit_location: str(lane.current_unit_location),
    deadhead_distance: numberText(lane.deadhead_distance),
    deadhead_unit: lane.deadhead_unit === "km" ? "km" : "mi",
    unit_details: str(lane.unit_details),
    eta_pickup: toLocalInput(lane.eta_pickup),
    eta_delivery: toLocalInput(lane.eta_delivery),
    mirror_account_enabled: lane.mirror_account_enabled === true,
    best_alternative_offered: lane.best_alternative_offered === true,
    alternative_equipment: str(lane.alternative_equipment),
    alternative_units: numberText(lane.alternative_units),
    alternative_notes: str(lane.alternative_notes),
    best_final: false,
  };
}

/** Any number the carrier types (capacity, %, units): México and US formats, never a guess. */
export function parseAmount(value: string): number | null {
  return leerCantidad(value);
}

/** A percentage: "12.345" is twelve point three four five, never twelve thousand. */
export function parsePct(value: string): number | null {
  const text = String(value ?? "").replace(/[\s%]/g, "");
  if (/^\d{1,3}\.\d+$/.test(text)) return Number(text);
  return leerNumero(text);
}

/** The rate: same formats, and money stops at cents (see leerMonto). */
export function parseRate(value: string): number | null {
  return leerMonto(value);
}

/** Commercial notice supplied by the owner; informational, not an invoicing scheduler. */
export function billingNotice(form: Pick<OfferForm, "commercial_model" | "pct">): string | null {
  if (!form.commercial_model || form.commercial_model === "xbf_buy_sell") return null;
  const pct = parsePct(form.pct) ?? modelSpec(form.commercial_model).blank;
  const amount = Number.isFinite(pct) ? ` (${pct} %)` : "";
  return q("billing.notice", amount);
}

/** What stops the form from being sent, in the carrier's words. */
export function offerProblems(form: OfferForm): string[] {
  const problems: string[] = [];
  const rate = parseRate(form.bid_rate);
  if (rate !== null && Number.isNaN(rate)) problems.push(q("form.rateUnclear"));
  else if (rate === null || rate <= 0) problems.push(q("problem.rate"));
  const written = monedaEscrita(form.bid_rate);
  if (!/^[A-Z]{3}$/.test(form.currency)) problems.push(q("form.chooseCurrency"));
  else if (written && written !== form.currency) problems.push(q("problem.currencyMismatch", written, form.currency));
  for (const [value, label] of [
    [form.weekly_capacity, q("problem.capacity")],
    [form.transit_days, q("problem.transit")],
    [form.deadhead_distance, q("problem.deadhead")],
    [form.alternative_units, q("problem.altUnits")],
  ] as const) {
    const n = parseAmount(value);
    if (n !== null && (Number.isNaN(n) || n < 0)) problems.push(q("problem.number", label));
  }
  // An offer that already expired cannot be awarded: say so before it is sent.
  if (form.valid_through && /^\d{4}-\d{2}-\d{2}$/.test(form.valid_through) && form.valid_through < localToday()) problems.push(q("problem.validPast"));
  const pct = parsePct(form.pct);
  if (!form.commercial_model) {
    // A percentage means nothing without the model it belongs to.
    if (pct !== null) problems.push(q("problem.pctNoModel"));
    return problems;
  }
  const spec = modelSpec(form.commercial_model);
  if (pct !== null && (Number.isNaN(pct) || pct < spec.min || pct > spec.max)) {
    problems.push(q("problem.pct", spec.min, spec.max));
  }
  return problems;
}

/** Today in Mexico City: the same calendar the award checks use (hoyMexico). */
export function localToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Advisory completeness, separate from errors: missing context never blocks a bid. */
export function offerWarnings(form: OfferForm): string[] {
  const warnings: string[] = [];
  if (!form.weekly_capacity.trim()) warnings.push(q("warn.capacity"));
  if (!form.transit_days.trim()) warnings.push(q("warn.transit"));
  if (!form.valid_through) warnings.push(q("warn.valid"));
  if (!form.equipment_available) warnings.push(q("warn.equipment"));
  if (form.equipment_available === "yes") {
    if (!form.current_unit_location.trim()) warnings.push(q("warn.location"));
    if (!form.deadhead_distance.trim()) warnings.push(q("warn.deadhead"));
    if (!form.unit_details.trim()) warnings.push(q("warn.unit"));
    if (!form.eta_pickup) warnings.push(q("warn.etaPickup"));
    if (!form.eta_delivery) warnings.push(q("warn.etaDelivery"));
  }
  if (form.best_alternative_offered) {
    if (!form.alternative_equipment.trim() && !form.alternative_units.trim()) warnings.push(q("warn.altEquipment"));
    if (!form.alternative_notes.trim()) warnings.push(q("warn.altNotes"));
  }
  return warnings;
}

/** The same gaps as offerWarnings, in a word each, for the panel's one-line reminder. */
export function offerGaps(form: OfferForm): string[] {
  const gaps: string[] = [];
  if (!form.weekly_capacity.trim()) gaps.push(q("gap.capacity"));
  if (!form.transit_days.trim()) gaps.push(q("gap.transit"));
  if (!form.valid_through) gaps.push(q("gap.valid"));
  if (!form.equipment_available) gaps.push(q("gap.equipment"));
  if (form.equipment_available === "yes") {
    if (!form.current_unit_location.trim()) gaps.push(q("gap.location"));
    if (!form.deadhead_distance.trim()) gaps.push(q("gap.deadhead"));
    if (!form.unit_details.trim()) gaps.push(q("gap.unit"));
    if (!form.eta_pickup) gaps.push(q("gap.etaPickup"));
    if (!form.eta_delivery) gaps.push(q("gap.etaDelivery"));
  }
  if (form.best_alternative_offered) {
    if (!form.alternative_equipment.trim() && !form.alternative_units.trim()) gaps.push(q("gap.altEquipment"));
    if (!form.alternative_notes.trim()) gaps.push(q("gap.altNotes"));
  }
  return gaps;
}

/**
 * Validation is MARKSMAN's call once it has one (validated, mirror enabled,
 * rejected); until then the carrier only asks for the GPS mirror or not.
 */
function validationStatus(current: unknown, mirror: boolean): string {
  const status = str(current).toLowerCase();
  if (["validated", "mirror_enabled", "rejected"].includes(status)) return status;
  return mirror ? "mirror_requested" : "not_requested";
}

/**
 * The commercial policy an offer was prepared under: Rateware's accepted models
 * (null = all) and the lock. Two lanes with the same key resolve an offer the same way.
 */
export function commercialPolicyKey(lane: BookLane): string {
  return JSON.stringify({ locked: isLockedBrokerage(lane), accepted: acceptedCommercialModels(lane) });
}

/** The offer ready to send. Throws, in the carrier's words, when the event would not take its model. */
export function offerPayload(form: OfferForm, lane: BookLane): BidInput {
  if (!/^[A-Z]{3}$/.test(form.currency)) throw new Error(q("form.chooseCurrency"));
  if (isLockedBrokerage(lane) && (form.commercial_model !== "xbf_buy_sell" || form.pct.trim())) {
    throw new Error(q("error.locked"));
  }
  const chosen = form.commercial_model;
  const accepted = acceptedModelKeys(lane);
  if (chosen && !accepted.includes(chosen)) {
    throw new Error(q("error.modelNotAccepted", accepted.map((key) => modelCopy(key).label).join(", ")));
  }
  return { ...offerDraft(form, lane), bid_currency: form.currency };
}

/**
 * The offer as the form stands, without judging it. The panel reads it on every
 * render to preview the score, and a render may still hold another lane's form,
 * so it never throws; only offerPayload decides what may be sent.
 */
export function offerDraft(form: OfferForm, lane: BookLane): BidInput {
  const locked = isLockedBrokerage(lane);
  const chosen = form.commercial_model;
  const spec = chosen ? modelSpec(chosen) : null;
  const pct = parsePct(form.pct);
  const num = (v: string) => parseAmount(v);
  const instant = (v: string) => (v ? new Date(v).toISOString() : null);
  return {
    bid_rate: parseRate(form.bid_rate) ?? 0,
    currency: form.currency,
    weekly_capacity: num(form.weekly_capacity),
    transit_days: num(form.transit_days),
    valid_through: form.valid_through || null,
    // Not chosen sends null: the server uses the event's only model or leaves it for MARKSMAN to define.
    commercial_model: chosen || null,
    // Blank sends null and the server applies the model's default.
    ...(!locked ? {
      marksman_margin_pct: spec?.pctField === "marksman_margin_pct" ? pct : null,
      carrier_share_pct: spec?.pctField === "carrier_share_pct" ? pct : null,
    } : {}),
    notes: form.notes.trim(),
    equipment_available: form.equipment_available === "yes" ? true : form.equipment_available === "no" ? false : null,
    current_unit_location: form.current_unit_location.trim(),
    deadhead_distance: num(form.deadhead_distance),
    deadhead_unit: form.deadhead_unit,
    unit_details: form.unit_details.trim(),
    eta_pickup: instant(form.eta_pickup),
    eta_delivery: instant(form.eta_delivery),
    mirror_account_enabled: form.mirror_account_enabled,
    availability_validation_status: validationStatus(lane.availability_validation_status, form.mirror_account_enabled),
    // MARKSMAN's own notes on the validation; the form never shows them but must not erase them.
    availability_validation_notes: str(lane.availability_validation_notes),
    best_alternative_offered: form.best_alternative_offered,
    alternative_equipment: form.best_alternative_offered ? form.alternative_equipment.trim() : "",
    alternative_units: form.best_alternative_offered ? num(form.alternative_units) : null,
    alternative_notes: form.best_alternative_offered ? form.alternative_notes.trim() : "",
    best_final: form.best_final,
  };
}

/** Prices ONE lane. `laneToken` must be that lane's own invitation token. */
export async function submitBid(laneToken: string, bid: BidInput) {
  // `language` only chooses the language of the "bidding is closed" message.
  return await callRfxBidApi("submit_bid", { token: laneToken, language: getLang(), ...bid });
}

/** Withdraws this lane's quote. Identified by the lane's token, not a bid id. */
export async function withdrawBid(laneToken: string) {
  return await callRfxBidApi("withdraw_bid", { token: laneToken });
}

/** An explicit "no participo" is worth as much as a quote for planning. */
export async function declineInvitation(laneToken: string, reason = "") {
  return await callRfxBidApi("decline_invitation", { token: laneToken, reason });
}

export async function requestLaneAccess(token: string, laneId: string) {
  return await callRfxBidApi("request_lane_access", { token, lane_id: laneId });
}

/**
 * The six rubros the carrier confirms, per segment. These keys are the exact
 * `SEGMENT_CONFIRMATION_RUBRICS` the backend validates against, and they line
 * up one-to-one with the text columns on `rfx_lanes`.
 */
export const RUBRICS = [
  { key: "logistics_model", label: "Modelo Logístico" },
  { key: "operation_criteria", label: "Criterios de Operación" },
  { key: "business_rules", label: "Reglas de Negocio" },
  { key: "service_specifications", label: "Especificaciones de Servicio" },
  { key: "carrier_requirements", label: "Perfil de Transportista" },
  { key: "other_notes", label: "Otras Notas" },
] as const;

export type RubricKey = (typeof RUBRICS)[number]["key"];

/** The answers the backend accepts. Anything else is rejected outright. */
export const ANSWERS = [
  { key: "agree", label: "De acuerdo" },
  { key: "exception", label: "Con excepción" },
  { key: "disagree", label: "No puedo" },
  { key: "not_applicable", label: "No aplica" },
] as const;

export type AnswerKey = (typeof ANSWERS)[number]["key"] | "pending";

export interface Answer {
  answer: AnswerKey;
  comment: string;
}

/**
 * rateware's laneSegmentKey, verbatim. Confirmations are stored under this
 * key and both portals, and MARKSMAN's side, read them by it.
 */
export function segmentKeyOf(lane: BookLane): string {
  return (
    String(
      lane.rfx_segment_key ||
        [lane.operation, lane.service, lane.equipment, lane.trailer].filter(Boolean).join("-") ||
        "general",
    )
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "general"
  );
}

export function segmentNameOf(lane: BookLane): string {
  return String(
    lane.rfx_segment_name ||
      [lane.operation, lane.service, lane.equipment, lane.trailer].filter(Boolean).join(" / ") ||
      "Términos del evento",
  );
}

/** A rubro's text: the lane's own column, else the event's master package (rateware's laneChecklist). */
export function rubricText(lane: BookLane, key: RubricKey): string {
  const own = String(lane[key] ?? "").trim();
  if (own) return own;
  const segments = lane.event?.rfx_master_package?.segments;
  if (!Array.isArray(segments)) return "";
  const segmentKey = segmentKeyOf(lane);
  const segment =
    segments.find((s) => String(s.segment_key || "general") === segmentKey) ??
    segments.find((s) => Array.isArray(s.lane_ids) && (s.lane_ids as unknown[]).map(String).includes(lane.rfx_lane_id));
  if (!segment) return "";
  const checklist = Array.isArray(segment.checklist) ? (segment.checklist as Record<string, unknown>[]) : [];
  const configured = checklist.find((r) => r?.key === key);
  return String(configured?.detail || segment[key] || "").trim();
}

/** This event's segments, in lane order, with their lanes. */
export function segmentsOf(lanes: BookLane[]) {
  const map = new Map<string, { key: string; name: string; lanes: BookLane[] }>();
  for (const lane of lanes) {
    const key = segmentKeyOf(lane);
    const entry = map.get(key) ?? { key, name: segmentNameOf(lane), lanes: [] };
    entry.lanes.push(lane);
    map.set(key, entry);
  }
  return [...map.values()];
}

/**
 * The latest answer per (segment, rubro) among these lanes. Confirmations are
 * stored per lane invitation and the server lists them newest first.
 */
export function answersOf(existing: Record<string, unknown>[], lanes: BookLane[]): Map<string, Answer> {
  const ids = new Set(lanes.map((l) => String(l.invitation_id ?? "")).filter(Boolean));
  const map = new Map<string, Answer>();
  for (const row of existing) {
    if (!ids.has(String(row.rfx_lane_vendor_id ?? ""))) continue;
    const key = `${row.segment_key}::${row.rubric_key}`;
    if (!map.has(key)) map.set(key, { answer: String(row.answer || "pending") as AnswerKey, comment: String(row.comment || "") });
  }
  return map;
}

/** How far a segment's six rubros are answered. */
export function segmentProgress(segmentKey: string, answers: Map<string, Answer>) {
  let done = 0;
  let flagged = 0;
  for (const r of RUBRICS) {
    const a = answers.get(`${segmentKey}::${r.key}`)?.answer ?? "pending";
    if (a !== "pending") done += 1;
    if (a === "exception" || a === "disagree") flagged += 1;
  }
  return { done, total: RUBRICS.length, flagged };
}

/**
 * Confirms rubros on EVERY lane of the segment. Confirmations are stored per
 * lane invitation (rateware asks lane by lane); saving through one token would
 * leave the segment's other lanes unconfirmed on MARKSMAN's side. Upserts on
 * (invitation, segment, rubro), so repeating is safe.
 */
export async function confirmSegment(
  lanes: BookLane[],
  segmentKey: string,
  rows: { rubric_key: RubricKey; answer: AnswerKey; comment: string }[],
) {
  const tokens = [...new Set(lanes.map((l) => String(l.invitation_token || "")).filter(Boolean))];
  const confirmations = rows.map((r) => ({ segment_key: segmentKey, ...r }));
  for (let i = 0; i < tokens.length; i += 5) {
    await Promise.all(
      tokens.slice(i, i + 5).map((token) => callRfxBidApi("save_segment_confirmations", { token, confirmations })),
    );
  }
}

export async function listBidRoomChat(token: string) {
  return await callRfxBidApi("list_bid_room_chat", { token });
}

export async function postBidRoomChatMessage(token: string, message: Record<string, unknown>) {
  return await callRfxBidApi("post_bid_room_chat_message", { token, ...message });
}

/**
 * One lane's live board, as `get_invitation` returns it for the token's own
 * lane (rfx-bid-api liveBoardFromRows). Rank is by marketplace score (price,
 * capacity, transit, validation), not by price alone; `delta_*` is measured
 * against the LOWEST offer. What competitors reveal depends on the event's
 * bid_visibility_mode, which the server already applies: the exact distance
 * comes only on an open leaderboard, since own offer − distance = best price.
 */
export interface LiveBoardRow {
  rank: number;
  bidder: string;
  amount: number | null;
  amount_display?: string;
  currency?: string;
  bid_currency?: string | null;
  marketplace_score?: number | null;
  score_bucket?: string;
  is_current?: boolean;
}

export interface LiveBoard {
  updated_at?: string;
  visibility?: {
    mode?: "private" | "anonymous_rank" | "open_leaderboard";
    competitor_names_visible?: boolean;
    competitor_rates_visible?: boolean;
    competitor_rank_visible?: boolean;
    refresh_seconds?: number;
  };
  award_outcome?: { status?: "awarded" | "backup" | "not_awarded" | "pending"; role?: string | null };
  bid_count?: number;
  current_rank?: number | null;
  currency?: string;
  /** Common currency of all bids used for price comparison, certified before rows are hidden. */
  comparison_currency?: string | null;
  position_signal?: string;
  current_score?: number | null;
  current_score_bucket?: string | null;
  current_badges?: string[];
  leader_score?: number | null;
  guidance?: string;
  delta_to_leader?: number | null;
  delta_bucket?: "leading" | "within_250" | "within_500" | "above_500" | null;
  rows?: LiveBoardRow[];
}

/**
 * The board of ONE lane, read with that lane's own token. Note: the first read
 * of a lane stamps it as viewed on MARKSMAN's side, so callers only read lanes
 * the carrier already quoted.
 */
export async function getLaneBoard(laneToken: string) {
  const res = await callRfxBidApi<{ live_board?: LiveBoard }>("get_invitation", { token: laneToken });
  return res.live_board ?? null;
}

/**
 * What the marketplace score counts besides price (rfx-bid-api
 * liveBoardRowScore), in the order of what each is worth. Confirming the
 * segment terms is NOT among them: the server keeps it as advisory context.
 */
export type ScoreFactorKey = "capacity" | "equipment" | "transit" | "mirror" | "deadhead" | "eta";
export const SCORE_FACTORS: { key: ScoreFactorKey; label: string; hint: string; done: (lane: BookLane) => boolean }[] = [
  { key: "capacity", label: "Capacidad semanal", hint: "cuántas cargas sostienes de verdad", done: (l) => l.weekly_capacity != null },
  { key: "equipment", label: "Equipo disponible", hint: "decir que no resta; no decirlo casi no suma", done: (l) => l.equipment_available === true },
  { key: "transit", label: "Tránsito en días", hint: "menos días, más puntos", done: (l) => l.transit_days != null },
  {
    key: "mirror",
    label: "Cuenta espejo de GPS",
    hint: "valida tu unidad sin llamadas",
    done: (l) =>
      l.mirror_account_enabled === true ||
      ["mirror_requested", "mirror_enabled", "validated"].includes(String(l.availability_validation_status ?? "")),
  },
  { key: "deadhead", label: "Distancia en vacío", hint: "qué tan cerca está tu unidad", done: (l) => l.deadhead_distance != null },
  { key: "eta", label: "ETA de recolección", hint: "el cliente planea con esto", done: (l) => Boolean(l.eta_pickup) },
];

/** What `bid_support_reply` answers (rfx-bid-api, verified against main). */
export interface SupportReply {
  question?: string;
  answer?: string;
  /** The assistant thinks a person at MARKSMAN should take it. */
  needs_ticket?: boolean;
  confidence?: "low" | "medium" | "high";
  scope?: string;
  intent_label?: string;
  support_highlights?: { label?: string; value?: string }[];
  next_steps?: string[];
  ticket_suggestion?: string;
  suggested_prompts?: string[];
  /** Present only when the question was escalated. */
  ticket?: { id?: string; google_chat?: { status?: string } } | null;
  escalation_available?: boolean;
}

/**
 * The Bid Room assistant. Asking only returns an answer built from the event,
 * the invited lanes, the visible rules and the carrier's ranking; nothing
 * reaches MARKSMAN. With `createTicket` the same question becomes a support
 * ticket, which is also posted to the team's Google Chat and shows up in the
 * carrier's profile support log.
 */
export async function askBidSupport(
  token: string,
  question: string,
  { createTicket = false }: { createTicket?: boolean } = {},
) {
  return await callRfxBidApi<SupportReply>("bid_support_reply", {
    token,
    message: question,
    // The assistant answers in the language the carrier chose for the Bid Room.
    language: getLang(),
    create_ticket: createTicket,
  });
}

/**
 * Holding a valid link is not the same as the bid still being open: the backend
 * answers 409 with `bid_window_closed` once the deadline passes, the event
 * closes, the invitation is archived, or the lane was already awarded. That
 * deserves its own message, not a generic error.
 */
export function isWindowClosed(err: unknown): boolean {
  const e = err as ApiError & { status?: number };
  return e?.status === 409;
}

export function explainBidError(err: unknown): string {
  const message = (err as Error)?.message || String(err);
  if (isWindowClosed(err)) {
    return q("error.windowClosed", message);
  }
  return message;
}

/** A lane already priced is a revision; the first one is an initial quote. */
export function isRevision(lane: BookLane): boolean {
  return lane.bid_rate != null;
}
