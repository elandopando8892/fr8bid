# Pruebas de navegador traídas de Bidware

Son las pruebas de `bidware/tests` (navegador, laboratorios y fixtures) corriendo contra
Fr8Bid. Sirven para comprobar que lo que hacía Bidware sigue funcionando dentro de Fr8Bid
antes de congelar Bidware. No tocan producción: todo es sintético.

## Cómo correrlas

1. Arranca Fr8Bid con datos de prueba:
   `VITE_FR8BID_MODO=rateware VITE_RATEWARE_SUPABASE_URL=https://bidware-fixture.supabase.co VITE_RATEWARE_SUPABASE_ANON_KEY=fixture-anon npx vite --port 3300`
2. Para los laboratorios con «antes y después», ten copias de Bidware junto a `fr8bid`
   (o pon su ruta en `BIDWARE_BASELINE`):
   - `../bidware-base`: Bidware en 2c36972.
   - `../bidware-base-conciliacion`: Bidware en `9880850^` (conciliación de lote a mano).
3. `test/bidware-navegador/correr.sh [archivos]`. Las bitácoras quedan en `.test-output/navegador/`.

`adaptador.cjs` se carga antes de cada prueba: pasa cada llamada `/api/funcion?fn=X` por
`src/servidor/paso.ts` (el mismo filtro que producción) y luego se la entrega al fixture de la
prueba como si fuera la función de Supabase. `FR8BID_TRAZA=1` muestra las llamadas y
`FR8BID_FOTO=nombre` toma una captura cuando falla un paso.

En diciembre (4-dic-2026) se retiraron 23 pruebas que fallaban igual en `main` por selectores y piezas que ya no existen (Operate/Close, roles retirados, exportaciones quitadas). Ninguna corre en CI; `npm run test:bidware` no las usa.

## Pruebas propias de Fr8Bid

- `cotizacion-rapida.browser.cjs` (25-nov): el Bid Room en un teléfono, con la hoja por ruta, «Enviar y seguir»,
  datos copiados a las demás rutas, envíos seguidos con recarga lenta, envío que falla y una confirmación sobre la
  hoja.
- `cotizacion-rapida-escritorio.browser.cjs` (25-nov): en escritorio, la última ruta no se envía dos veces mientras
  llega la recarga, «No participo» se ve como tal y una recarga fallida se explica y se reintenta.

- `listas-largas.browser.cjs` (25-nov): el Directorio con la búsqueda antes de las etapas, 25 por página, «Seleccionar
  los N» y «También en» otras etapas; Listas agrupadas por familia, sin la nota de bitácora repetida, en escritorio y
  teléfono. `FR8BID_FOTOS=<carpeta>` guarda las capturas.

- `perfiles-leen-documentos.browser.cjs` (26-nov): perfil del carrier, perfil del shipper y solicitud con «Sube tus
  documentos»: lo leído se revisa, un dato guardado distinto empieza sin marcar, lo confirmado se guarda con el botón de
  siempre y la solicitud agrega las rutas leídas. `/api/documentos` se responde en la prueba (sin IA). Con
  `FR8BID_ANTES=1` solo toma las capturas de cada página al abrir, para correrla contra `main`.
- `avisos-con-accion.browser.cjs` (26-nov, prioridad 9): Solicitudes de shippers con «N días sin respuesta» y
  «Recordarle» (abre el borrador en Gmail o copia el texto si no hay correo; no envía nada), el vacío sin botones
  duplicados y el error con «Reintentar». `FR8BID_FOTOS` y `FR8BID_ANTES=1` como en la anterior.

Córrelas antes de abrir un PR que toque `src/bidware/features/bid-room/`:
`test/bidware-navegador/correr.sh test/bidware-navegador/cotizacion-rapida*.browser.cjs`.

## Cambios respecto a Bidware

- Rutas: `src/…` pasa a `src/bidware/…`, y `/rfx/<id>` pasa a `/rfx/<id>/detalle` (en Fr8Bid
  `/rfx/<id>` abre la página del evento).
- Textos: se usan los textos que Fr8Bid ya cambió en PRs aprobados (#23–31).
- `s15-mobile-tables`: las acciones de la fila están en el menú «Más ▾», así que se cuentan
  solo los controles visibles, y en 390 px la tabla puede caber sin desplazarse.

## Lo que no pasa, y por qué

- Ya fallaban en el propio Bidware: queue-delivery-labels,
  queue-identity, queue-refresh, rate-review-acceptance, rfx-catalog-conflict, sprint1-recorrido.
- `batch-flow.browser`: espera un botón «Conciliar lote» que Bidware quitó en 9880850 (la
  conciliación pasó a ser automática). La prueba quedó vieja en Bidware; la versión actual es
  `batch-reconciliation.browser`, que sí pasa.
- `draft-preparation.browser`: el paso «changing RFx while pending» da el mismo resultado con el
  código de Bidware que con el de Fr8Bid (las otras 15 comprobaciones pasan).
- `cierre-guardas`: cerrar y entregar se hace en la página del evento (`EN_LA_MESA`).
