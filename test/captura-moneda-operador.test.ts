import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { parseHTML } from "linkedom";
import { ApplyBidDialog } from "@/features/rfx-admin/EventChatPage";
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

it("el chat presenta 17,50 como 17.50 y exige la moneda antes de guardar", async () => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  const guardar = vi.fn(async () => {});
  try {
    act(() => root.render(createElement(ApplyBidDialog, {
      thread: {
        id: "h1", thread_type: "carrier_private", title: "Oferta de prueba", rfx_lane_id: "r1", vendor_id: "v1",
        communication_status: "open", read_status: "read", needs_reply: false, assigned_to: null,
        internal_note: null, updated_at: null, messages: [],
      }, onClose: () => {}, onApply: guardar,
    })));
    const rate = container.querySelector("input")!;
    const currency = container.querySelector("select")!;
    const apply = container.querySelector("button.primary") as HTMLButtonElement;
    const escribir = (value: string) => act(() => { rate.value = value; Simulate.change(rate); });
    escribir("17,50");
    expect(apply.disabled).toBe(true);
    act(() => {
      Object.defineProperty(currency, "value", { configurable: true, value: "MXN" });
      Simulate.change(currency);
    });
    expect(container.querySelector("#chat-bid-preview")?.textContent).toMatch(/17[.,]50 MXN/);
    expect(apply.disabled).toBe(false);
    escribir("17.500");
    expect(apply.disabled).toBe(true);
    escribir("17,50 USD");
    expect(apply.disabled).toBe(true);
    escribir("17,50");
    await act(async () => { apply.click(); });
    expect(guardar).toHaveBeenCalledWith(expect.objectContaining({ bid_rate: 17.5, currency: "MXN", bid_currency: "MXN" }));
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
