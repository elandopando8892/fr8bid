import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { callRfxBidApi } from "@/lib/api-client";
import { eventLanes, getInvitation, offerForm, offerPayload, offerProblems, type BookLane, type LiveBoard } from "@/features/bid-room/bidroom.service";
import { QuoteLanes } from "@/features/bid-room/QuoteLanes";
import { MyRanking } from "@/features/bid-room/MyRanking";

vi.mock("@/lib/api-client", async (original) => ({
  ...await original<typeof import("@/lib/api-client")>(), callRfxBidApi: vi.fn(),
}));

let root: Root, container: HTMLElement;
beforeEach(() => {
  const dom = parseHTML('<html><body><div id="root"></div></body></html>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.getElementById("root")!;
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.mocked(callRfxBidApi).mockReset();
});

const noop = () => {};
async function renderQuotes(lanes: BookLane[], picked: BookLane | null = null) {
  await act(async () => root.render(createElement(QuoteLanes, {
    token: "fixture-book", eventId: "event1", lanes, answers: new Map(), picked, extras: false,
    notice: null, shared: null, answered: new Map(), reloadFailed: false, onReload: noop,
    onAnswer: noop, onPick: noop, onDone: noop, onAsk: noop, onClose: noop, onShare: noop, onRetry: noop,
  })));
}

it.each([
  { competitor: "MXN", expectedOffer: "MX$1,750.49", expectedGap: "+MX$0.01" },
  { competitor: "CAD", expectedOffer: "CA$1,750.49", expectedGap: "—" },
])("al recargar, la lista y el ranking conservan centavos y moneda frente a una oferta en $competitor", async ({ competitor, expectedOffer, expectedGap }) => {
  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ carrier_book: { invited: [{
    lane: { id: "lane1", currency: "USD" }, rfx_event_id: "event1", invitation_token: "fixture-lane",
    bid_rate: 1750.50, currency: "MXN", bid_currency: "MXN", business_status: "quoted",
  }] } });
  const lanes = eventLanes((await getInvitation("fixture-book")).carrier_book, "event1");
  await renderQuotes(lanes);
  expect(container.querySelector(".c-offer")?.textContent).toBe("MX$1,750.50");
  expect(offerForm(lanes[0]).currency).toBe("MXN");

  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ live_board: {
    currency: "MXN", comparison_currency: competitor === "MXN" ? "MXN" : null, bid_count: 2, delta_to_leader: 0.01, rows: [
      { rank: 1, bidder: "Carrier B", amount: 1750.49, currency: competitor, bid_currency: competitor },
      { rank: 2, bidder: "Carrier A", amount: 1750.50, currency: "MXN", bid_currency: "MXN", is_current: true },
    ],
  } });
  await act(async () => root.render(createElement(MyRanking, { lanes, mode: "open_leaderboard", onComplete: noop })));
  const [mine, board] = container.querySelectorAll("table");
  expect(mine.querySelector("tbody td:nth-child(2)")?.textContent).toBe("MX$1,750.50");
  expect(container.querySelector(".croom-kpis > div:nth-child(3) strong")?.textContent).toBe(expectedGap);
  expect([...board.querySelectorAll("tbody td:nth-child(3)")].map(cell => cell.textContent))
    .toEqual([expectedOffer, "MX$1,750.50"]);
});

it.each([
  { label: "respuesta anterior con USD por defecto", savedBid: { currency: "USD" }, boardBid: {}, comparison: null },
  { label: "respuesta anterior con USD solo en la ruta", savedBid: {}, boardBid: {}, comparison: null },
  { label: "moneda explícitamente nula", savedBid: { currency: "USD", bid_currency: null }, boardBid: { bid_currency: null }, comparison: null },
  { label: "libro anterior sin moneda y tarifa más reciente del tablero en MXN", savedBid: {}, boardBid: { bid_currency: "MXN" }, comparison: "MXN" },
])("la oferta guardada sin moneda conserva sus centavos con $label", async ({ savedBid, boardBid, comparison }) => {
  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ carrier_book: { invited: [{
    lane: { id: "lane1", currency: "USD" }, rfx_event_id: "event1", invitation_token: "fixture",
    bid_rate: 1750.50, ...savedBid,
  }] } });
  const lanes = eventLanes((await getInvitation("fixture-book")).carrier_book, "event1");
  const [lane] = lanes;
  await renderQuotes(lanes, lane);
  expect(container.querySelector(".c-offer")?.textContent).toBe("1,750.50");
  const note = container.querySelector(".croom-panel .croom-note")?.textContent;
  expect(note).toContain("1,750.50");
  expect(note).not.toMatch(/USD|MXN|CAD|\$/);
  expect(container.querySelector(".w-currency option:checked")?.getAttribute("value")).toBe("");
  expect(container.querySelector("#croom-rate-preview")?.textContent).toMatch(/elige la moneda/i);
  const revision = offerForm(lane);
  expect(offerProblems(revision)).toContain("Elige la moneda de la oferta.");
  expect(() => offerPayload(revision, lane)).toThrow(/elige la moneda/i);
  expect(offerPayload({ ...revision, currency: "CAD" }, lane)).toMatchObject({ bid_rate: 1750.5, currency: "CAD", bid_currency: "CAD" });

  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ live_board: {
    currency: comparison ?? "USD", comparison_currency: comparison, rows: [
      { rank: 1, bidder: "B", amount: 1730.25, currency: "USD", bid_currency: comparison ?? "CAD" },
      { rank: 2, bidder: "A", amount: comparison ? 2000.50 : 1750.50, currency: "USD", is_current: true, ...boardBid },
      { rank: 3, bidder: "C", amount: 1760.75, currency: "USD" },
    ],
  } });
  await act(async () => root.render(createElement(MyRanking, { lanes, mode: "open_leaderboard", onComplete: noop })));
  const [mine, board] = container.querySelectorAll("table");
  expect(mine.querySelector("tbody td:nth-child(2)")?.textContent).toBe("1,750.50");
  expect([...board.querySelectorAll("tbody td:nth-child(3)")].map(cell => cell.textContent)).toEqual(
    comparison ? ["MX$1,730.25", "MX$2,000.50", "1,760.75"] : ["CA$1,730.25", "1,750.50", "1,760.75"]);
});

it.each([
  { bid_currency: "MXN", celda: "MX$17.125", recibo: "$17.125 MXN" },
  { bid_currency: null, celda: "17.125", recibo: "17.125" },
])("la oferta histórica y el recibo conservan 17.125 con moneda $bid_currency", async ({ bid_currency, celda, recibo }) => {
  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ carrier_book: { invited: [{
    lane: { id: "lane1", currency: "USD" }, rfx_event_id: "event1", invitation_token: "fixture",
    bid_rate: 17.125, currency: "USD", bid_currency, business_status: "quoted",
  }] } });
  const lanes = eventLanes((await getInvitation("fixture-book")).carrier_book, "event1");
  await renderQuotes(lanes, lanes[0]);
  expect(container.querySelector(".c-offer")?.textContent).toBe(celda);
  const nota = container.querySelector(".croom-panel .croom-note")?.textContent;
  expect(nota).toContain(recibo);
  if (!bid_currency) expect(nota).not.toMatch(/USD|MXN|CAD|\$/);
  expect(offerProblems(offerForm(lanes[0]))).not.toEqual([]);
});

it("una ruta sin oferta deja en blanco el importe y pide elegir la moneda", async () => {
  vi.mocked(callRfxBidApi).mockResolvedValueOnce({ carrier_book: { invited: [{
    lane: { id: "lane1", currency: "USD" }, rfx_event_id: "event1", invitation_token: "fixture",
    bid_rate: null,
  }] } });
  const lanes = eventLanes((await getInvitation("fixture-book")).carrier_book, "event1");
  await renderQuotes(lanes, lanes[0]);
  expect(container.querySelector(".c-offer")?.textContent).toBe("—");
  expect(offerForm(lanes[0]).currency).toBe("");
  expect(container.querySelector(".w-currency option:checked")?.getAttribute("value")).toBe("");
  await act(async () => root.render(createElement(MyRanking, { lanes, mode: "open_leaderboard", onComplete: noop })));
  expect(container.querySelector("tbody td:nth-child(2)")?.textContent).toBe("—");
  expect(callRfxBidApi).toHaveBeenCalledTimes(1);
});

const current = { rank: 2, bidder: "A", amount: 1750.50, bid_currency: "MXN", is_current: true };
const leader = { rank: 1, bidder: "B", amount: 1750.49, bid_currency: "MXN" };
const fullBoard: LiveBoard = {
  currency: "MXN", comparison_currency: "MXN", rows: [leader, current], bid_count: 2,
  delta_to_leader: 0.01, delta_bucket: "within_250",
};

const scenarios: { label: string; patch: Partial<LiveBoard>; laneCurrency?: string; comparable?: boolean }[] = [
  { label: "tablero anterior sin señal, aunque todas sus filas dicen MXN", patch: { comparison_currency: undefined } },
  { label: "divisa común desconocida", patch: { comparison_currency: null } },
  { label: "código mal formado", patch: { comparison_currency: "dólares" } },
  { label: "tablero vacío sin señal", patch: { rows: [], comparison_currency: null } },
  { label: "señal sin filas visibles", patch: { rows: [] }, comparable: true },
  { label: "señal sin listado o total divulgado", patch: { rows: undefined, bid_count: undefined }, comparable: true },
  { label: "señal con solo mi oferta", patch: { rows: [current] }, comparable: true },
  { label: "fila sin unidad pública, unidad común acreditada", patch: { rows: [{ ...leader, bid_currency: undefined }, current] }, comparable: true },
  { label: "moneda publicada contradice la señal", patch: { currency: "USD" } },
  { label: "una oferta visible contradice la señal", patch: { rows: [{ ...leader, bid_currency: "CAD" }, current] } },
  { label: "ruta contradice el tablero", patch: {}, laneCurrency: "USD" },
  { label: "única unidad publicada es la del agregado", patch: { rows: [], currency: undefined }, laneCurrency: "", comparable: true },
];

it.each(scenarios)("distancia exacta o banda con $label", async (scenario) => {
  const board = { ...fullBoard, ...scenario.patch };
  vi.mocked(callRfxBidApi).mockResolvedValue({ live_board: board });
  const lanes = [{ rfx_lane_id: "lane", invitation_token: "fixture", bid_rate: 1750.50,
    currency: scenario.laneCurrency ?? "MXN" }];
  for (const [mode, unit] of [["open_leaderboard", "+MX$0.01"], ["anonymous_rank", "< MX$250"], ["private", "—"]]) {
    await act(async () => root.render(createElement(MyRanking, { lanes, mode, onComplete: () => {} })));
    const expected = scenario.comparable ? unit : "—";
    expect(container.querySelector(".croom-kpis > div:nth-child(3) strong")?.textContent).toBe(expected);
    expect(container.querySelector("tbody td:nth-child(3)")?.textContent).toContain(expected);
    if (scenario.comparable) expect(container.querySelector("tbody td:nth-child(2)")?.textContent).toBe(scenario.laneCurrency === "" ? "1,750.50" : "MX$1,750.50");
  }
});

it.each([
  { mode: "anonymous_rank", expected: "< MX$250" },
  { mode: "private", expected: "—" },
] as const)("respeta la visibilidad $mode de la respuesta si la pestaña aún cree que es abierta", async ({ mode, expected }) => {
  vi.mocked(callRfxBidApi).mockResolvedValue({ live_board: {
    ...fullBoard, visibility: { mode, competitor_rates_visible: false },
  } });
  const lanes = [{ rfx_lane_id: "lane", invitation_token: "fixture", bid_rate: 1750.50, currency: "MXN" }];
  await act(async () => root.render(createElement(MyRanking, { lanes, mode: "open_leaderboard", onComplete: () => {} })));
  expect(container.querySelector(".croom-kpis > div:nth-child(3) strong")?.textContent).toBe(expected);
  expect(container.querySelectorAll("table")).toHaveLength(1);
});
