import { afterEach, expect, it, vi } from "vitest";
import { callRatewareApi } from "@/lib/api-client";
import { applyBidFromChat } from "@/features/rfx-admin/chat.service";
import { captureManualBid } from "@/features/rfx-admin/rfx.service";

vi.mock("@/lib/api-client", () => ({ callRatewareApi: vi.fn(async () => ({ row: {} })) }));
afterEach(() => { vi.clearAllMocks(); });

it.each([false, true])("chat y captura manual transmiten solo la declaración del operador (declarada %s)", async declara => {
  const bid = {
    bid_rate: 1150.25, currency: "CAD", weekly_capacity: null, transit_days: null, notes: "Dato sintético",
    ...(declara ? { bid_currency: "CAD" } : {}),
  };
  await applyBidFromChat({ threadId: "h1", laneId: "r1", vendorId: "v1", ...bid });
  await captureManualBid("p1", { ...bid, valid_through: null, manual_source_channel: "phone", source_note: null });
  const [[chatAction, chat], [manualAction, manual]] = vi.mocked(callRatewareApi).mock.calls;
  expect(chatAction).toBe("apply_bid_update_from_chat");
  expect(manualAction).toBe("update_rfx_bid");
  for (const payload of [chat!, manual!.patch as Record<string, unknown>]) {
    expect(payload.currency).toBe("CAD");
    if (declara) expect(payload.bid_currency).toBe("CAD");
    else expect(payload).not.toHaveProperty("bid_currency");
  }
});
