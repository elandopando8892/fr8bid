# Piloto interno de Resend para RFx

El piloto requiere que [Fr8Bid #133](https://github.com/elandopando8892/fr8bid/pull/133) y [Rateware #250](https://github.com/elandopando8892/rateware/pull/250) estén integrados y que el entorno designado tenga las funciones y la migración de Rateware correspondientes. Verificar que Fr8Bid seleccione Resend y que Rateware use sales@heymarksman.com en From y Reply-To.

1. Preparar dos eventos internos con referencias de RFx distintas, el mismo contacto interno y una invitación por evento. Usar una referencia de evento visible en cada asunto.
2. Desde la página del evento en Fr8Bid, solicitar aprobación para cada envío indicando el evento, el destinatario y la versión del borrador. Tras enviar, verificar que el buzón reciba un solo correo por invitación y que Rateware conserve su recibo.
3. Abrir cada liga desde el correo en una sesión privada y comprobar el evento y la invitación. Responder desde el mismo buzón interno conservando la referencia en el asunto.
4. Abrir el seguimiento de ambos eventos. Cada respuesta debe aparecer una vez en su evento y bajo el transportista y la invitación correctos. Registrar las referencias de evento y los recibos. Omitir tokens de acceso en la evidencia.
5. Antes de la primera tanda operativa, presentar los resultados y solicitar la aprobación de esa tanda.

Para pausar las nuevas solicitudes de correo RFx de la página del evento en Fr8Bid, la Cola, el MCP y «Buscar mis invitaciones» del Bid Room, configurar FR8BID_RFX_EMAIL_PAUSED=si en el servidor de Fr8Bid y aplicar la configuración al entorno. La pausa devuelve OUTREACH_EMAIL_PAUSED y permite seguir consultando la Cola. Un envío aceptado antes de la pausa puede seguir completándose. Conciliar esos intentos con su recibo en Rateware y con el proveedor antes de reanudar. Quitar la pausa solo después de esa conciliación. El interruptor cubre el proxy de Fr8Bid.
