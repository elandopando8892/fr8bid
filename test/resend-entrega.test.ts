import { expect, it } from "vitest";
import { aviso } from "../src/cliente/mapear.js";

it.each([
  ["delivered", "failed", "fallido"], ["bounced", "delivered", "rebotado"],
])("marca para revisar la entrega contradictoria %s/%s", (status, delivery_status, estado) => {
  expect(aviso({ status, delivery_status, provider: "resend", provider_message_id: "receipt" }))
    .toMatchObject({ estado, entregaConfirmada: false, entregaContradictoria: true, reciboProveedor: "receipt" });
});

it("muestra el recibo cuando el proveedor y su referencia solo figuran en send_result", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DeliveryDiagnosis } = await import("../src/bidware/features/outreach/DeliveryDiagnosis");
  const message = { id: "msg", channel: "email", status: "sent", send_result: {provider: "resend", provider_message_id: "receipt-42"} } as const;
  const html = renderToStaticMarkup(createElement(DeliveryDiagnosis, { message }));
  expect(html).toContain("Identificador del recibo de Resend");
  expect(html).toContain("receipt-42");
  expect(html).not.toContain("Gmail");
});
