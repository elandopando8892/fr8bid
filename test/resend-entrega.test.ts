import { expect, it } from "vitest";
import { aviso } from "../src/cliente/mapear.js";

it.each([
  ["delivered", "failed", "fallido"], ["bounced", "delivered", "rebotado"],
])("marca para revisión las señales contradictorias %s/%s", (status, delivery_status, estado) => {
  expect(aviso({ status, delivery_status, provider: "resend", provider_message_id: "receipt" }))
    .toMatchObject({ estado, entregaConfirmada: false, entregaContradictoria: true, reciboProveedor: "receipt" });
});
