/** Reglas puras compartidas por la bandeja web y el MCP. */
export type RfxProjectType = "spot" | "contract" | "program" | "dedicated" | "capacity_addition" | "new_provider" | "benchmark" | "backup";
export interface RfxProject {
  spot_quote?: { id: string; folio: string } | null;
  id: string;
  title: string;
  customer_id: string | null;
  customer_name: string | null;
  customer_contact_name: string | null;
  customer_contact_email: string | null;
  opportunity_type: RfxProjectType | string;
  status: string;
  rfi_status: string;
  lane_count: number;
  bid_room_event_id: string | null;
  bid_room_rfx_id: string | null;
  bid_room_status: string | null;
  due_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

const INTAKE_STATUSES = new Set(["rfi_sent", "rfi_in_progress", "rfi_submitted", "demand_review"]);
export const isIntake = (project: RfxProject) => project.status !== "archived" &&
  (INTAKE_STATUSES.has(project.status) || Boolean(project.rfi_status && project.rfi_status !== "not started"));
export const responded = (project: RfxProject) => project.rfi_status === "submitted" || project.status === "rfi_submitted";

const QUOTE_MARK = /QuoteDesk (Q-\d+) · ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
export function quoteFromNotes(notes: string | null | undefined): { folio: string; id: string } | null {
  const match = String(notes ?? "").match(QUOTE_MARK);
  return match ? { folio: match[1], id: match[2] } : null;
}
export const projectQuote = (project: RfxProject) => project.spot_quote ?? quoteFromNotes(project.notes);
export const awaitsTeam = (project: RfxProject) => isIntake(project) && responded(project) && !project.bid_room_event_id && !projectQuote(project);
