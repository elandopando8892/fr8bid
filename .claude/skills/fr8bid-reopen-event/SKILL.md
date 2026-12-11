---
name: fr8bid-reopen-event
description: Reabre con un plazo nuevo un RFx cerrado a ofertas en Fr8Bid. Úsala para reabrir una licitación, volver a habilitar cotizaciones o ampliar el cierre de un evento vencido. Los eventos abiertos o en borrador siguen el flujo de extensión de plazo.
---

# Reabrir una licitación RFx

1. Usa **Fr8Bid MCP** con la sesión OAuth del usuario. Resuelve el folio o nombre con `eventos`. Si hay más de una coincidencia, pide el folio. Para un evento abierto o en borrador, usa el procedimiento **fr8bid-extender-plazo**.
2. Resuelve la fecha relativa en `America/Mexico_City` y muestra la fecha absoluta (AAAA-MM-DD). El plazo cierra al final de ese día. Si «el viernes» o «una semana más» admite varias fechas, aclara el día exacto. Pide un motivo si la solicitud no lo proporciona.
3. Llama `preparar_reapertura_evento` con `event_id`, `nueva_fecha` y `motivo`. Muestra folio, estado, plazo anterior y nuevo, rutas, ofertas y participaciones conservadas, dependencias, motivo, responsable y vencimiento de la confirmación. Si la vista quedó bloqueada, explica los motivos y enlaza `mesa_url` para revisión administrativa. Una adjudicación, un aviso, una entrega o un proceso operativo ligado requieren revisión antes de reabrir.
4. Con el pedido del propietario, deja la acción en «Por aprobar» con `solicitar_aprobacion` (la misma herramienta `preparar_*`, sus argumentos y el motivo) y da la liga https://fr8bid.heymarksman.com/por-aprobar: Jose la aprueba ahí, fila por fila. El MCP ya no confirma (`confirmar` responde `APROBACION_EN_FR8BID`) aunque haya un «sí». Si cambió la fecha, el evento o la versión, la solicitud vence y se vuelve a pedir.
5. Al aprobarla en Fr8Bid, la bandeja informa el recibo; si queda incierto, consulta `eventos` y comparte la liga de Fr8Bid para conciliar. Las invitaciones, recordatorios y demás comunicaciones son solicitudes aparte.

Si `preparar_reapertura_evento` no aparece o Rateware devuelve `ACCION_NO_DESPLEGADA`, indica que el flujo no está disponible en esa conexión. Mantén el evento intacto. No uses `preparar_cambio_evento` para simular una reapertura de un evento cerrado.
