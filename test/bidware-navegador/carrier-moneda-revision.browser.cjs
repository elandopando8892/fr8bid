// Chromium on the public Bid Room. Every API call goes to the in-memory fixture.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3300";
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ locale: "es-MX", serviceWorkers: "block" });
    const event = { id: "fixture-event", name: "Cotización de prueba", status: "open", bid_visibility_mode: "private" };
    const route = { id: "fixture-route", lane_number: 1, origin: "Origen de prueba", destination: "Destino de prueba", equipment: "Dry Van", currency: "USD" };
    const lane = { lane: route, rfx_lane_id: route.id, rfx_event_id: event.id, invitation_id: "fixture-invitation",
      invitation_token: "fixture-currency", event, due_state: { status: "open" }, business_status: "invited", currency: "USD" };
    const writes = [], unexpected = [], pageErrors = [];
    await context.route("**/*", async (req) => {
      const url = new URL(req.request().url());
      if (url.origin === origin && !url.pathname.startsWith("/api/")) return req.continue();
      if ((url.origin === origin && url.pathname === "/api/funcion") || url.hostname === "bidware-fixture.supabase.co") {
        const body = req.request().postDataJSON() || {};
        if (body.action === "get_invitation") return req.fulfill({ json: {
          invitation: { rfx_event_id: event.id, rfx_events: event, rfx_lanes: route },
          carrier_book: { carrier: { vendor_name: "Carrier sintético" }, invited: [lane], open_not_invited: [] },
          segment_confirmations: [],
        } });
        if (body.action === "submit_bid") {
          assert.equal(body.token, lane.invitation_token);
          writes.push({ rate: body.bid_rate, currency: body.currency, declaration: body.bid_currency });
          Object.assign(lane, { bid_rate: body.bid_rate, bid_currency: body.bid_currency ?? null, currency: body.currency,
            commercial_model: body.commercial_model, business_status: "quoted" });
          return req.fulfill({ json: { saved: true } });
        }
        unexpected.push(body.action);
        return req.fulfill({ status: 501, json: { error: "Unsupported fixture action" } });
      }
      unexpected.push(url.origin);
      return req.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.message));
    const panel = page.locator(".croom-panel");
    const amount = panel.getByLabel("Tarifa all-in *");
    const currency = panel.locator(".w-currency select");
    const offer = page.locator("td.c-offer");
    async function openOffer() {
      await page.goto(origin + "/bid/" + lane.invitation_token, { waitUntil: "networkidle" });
      if (!await amount.isVisible()) await page.getByRole("row").filter({ hasText: route.origin }).click();
      await amount.waitFor();
    }
    async function submit(label) {
      const model = panel.getByLabel("Modelo comercial");
      if (await model.isVisible()) await model.selectOption("xbf_buy_sell");
      await Promise.all([
        page.waitForResponse(r => r.request().method() === "POST" && r.request().postDataJSON()?.action === "submit_bid"),
        panel.getByRole("button", { name: label, exact: true }).click(),
      ]);
      await page.waitForLoadState("networkidle");
    }

    await openOffer();
    assert.equal(await currency.inputValue(), "");
    await amount.fill("1750.50");
    await panel.getByRole("button", { name: "Enviar oferta", exact: true }).click();
    await panel.locator(".croom-problems").filter({ hasText: /Elige la moneda/ }).waitFor();
    assert.equal(writes.length, 0);
    await currency.selectOption("MXN");
    await submit("Enviar oferta");
    assert.deepEqual(writes, [{ rate: 1750.5, currency: "MXN", declaration: "MXN" }]);
    await openOffer();
    assert.equal(await currency.inputValue(), "MXN");
    assert.match(await offer.innerText(), /1,750\.50/);
    assert.match(await panel.locator(".croom-note").first().innerText(), /1,750\.50 MXN/);

    // The historical response has a rate and a display default, without an attested bid currency.
    Object.assign(lane, { bid_currency: null, currency: "USD" });
    await openOffer();
    assert.equal(await currency.inputValue(), "");
    assert.equal((await offer.innerText()).trim(), "1,750.50");
    const saved = await panel.locator(".croom-note").first().innerText();
    assert.match(saved, /1,750\.50/);
    assert.doesNotMatch(saved, /USD|MXN|CAD|\$/);
    await panel.getByRole("button", { name: "Actualizar oferta", exact: true }).click();
    await panel.locator(".croom-problems").filter({ hasText: /Elige la moneda/ }).waitFor();
    assert.equal(writes.length, 1);

    await currency.selectOption("CAD");
    await amount.fill("1800.75");
    await submit("Actualizar oferta");
    assert.deepEqual(writes[1], { rate: 1800.75, currency: "CAD", declaration: "CAD" });
    await openOffer();
    assert.equal(await currency.inputValue(), "CAD");
    assert.match(await panel.locator(".croom-note").first().innerText(), /1,800\.75 CAD/);
    assert.equal(writes.length, 2);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({ passed: true, scenarios: ["nueva MXN", "revisión sin moneda bloqueada", "revisión CAD recargada"], fixtureWrites: writes, unexpectedRequests: unexpected, pageErrors }));
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
