// R4 · E1: la demo de la vista local calcula sus fechas desde hoy.
import { expect, it } from "vitest";
import { FECHAS_FIJAS, fechasDesde, sembrarDemoAmplia } from "../src/simulado/semilla";

it("las fechas salen de hoy: prueba cerrada ayer, vigencias y plazos por delante", () => {
  const f = fechasDesde("2026-12-05");
  expect(f.plazoPrueba).toBe("2026-12-04");
  expect(f.plazoVidrio > "2026-12-05" && f.plazoAcero > "2026-12-05" && f.vigB > "2026-12-05" && f.vigencia > "2026-12-05").toBe(true);
  expect(f.correo1 < "2026-12-05T23:59:59Z").toBe(true);
});
it("las fechas fijas de las pruebas no cambian", () => {
  expect(FECHAS_FIJAS.plazoPrueba).toBe("2026-10-31");
  expect(fechasDesde("2026-10-25").plazoVidrio).toBe("2026-11-20");
});
it("la demo amplia con el reloj real: Aceros y Vidrio abiertos, la de prueba cerrada, sin fechas vencidas", async () => {
  const { sim } = await sembrarDemoAmplia();
  const hoy = sim.hoy();
  const por = (c: string) => sim.events.find((e) => e.customer === c)!;
  expect(por("Aceros del Norte").due_date > hoy).toBe(true);
  expect(por("Vidrio Industrial").due_date > hoy).toBe(true);
  expect(por("Shipper de Prueba").due_date < hoy).toBe(true);
  expect(por("Aceros del Norte").status).toBe("open");
});
