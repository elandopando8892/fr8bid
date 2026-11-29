// Comparativo por ruta para Excel. La versión completa es para el equipo; la
// anónima es para el shipper: tarifa de venta final y modelo comercial, sin
// nombres de carrier, sin all-in del carrier (costo Marksman), sin porcentajes,
// notas ni historial.

import { modeloConFamilia, porcentajeModelo, tarifaVenta } from "./modelo.js";
import { conOferta, revisarCondiciones, versionVigente } from "./recorrido.js";
import type { Detalle, Participacion, Ruta } from "./tipos.js";
import type { Celda, Hoja } from "./xlsx.js";

const letra = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(65 + Math.floor(i / 26) - 1)}${String.fromCharCode(65 + (i % 26))}`);

// Una oferta «sin elegir» no tiene tarifa de venta todavía: va al final.
function ordenadas(ruta: Ruta, porVenta: boolean): Participacion[] {
  const clave = (p: Participacion) => (porVenta ? tarifaVenta(versionVigente(p)!)?.venta ?? Number.POSITIVE_INFINITY : versionVigente(p)!.tarifaAllIn);
  // Montos en monedas distintas no se comparan: primero la moneda de la ruta, luego las demás.
  const grupo = (p: Participacion) => (versionVigente(p)!.moneda === ruta.moneda ? "" : versionVigente(p)!.moneda);
  return [...conOferta(ruta)].sort((a, b) => grupo(a).localeCompare(grupo(b)) || clave(a) - clave(b) || versionVigente(a)!.tarifaAllIn - versionVigente(b)!.tarifaAllIn);
}

// El shipper nunca ve el costo del carrier: sin modelo no hay venta que mostrar.
const POR_DEFINIR = "Por definir (falta el modelo comercial)";

function cumplimiento(ruta: Ruta, p: Participacion): string {
  if (ruta.condiciones.length) {
    const r = revisarCondiciones(ruta, p);
    // «No aplica» todavía no es un rechazo: falta confirmarlo con el carrier.
    const rechazo = r.bloquean.filter((c) => !r.noAplica.includes(c));
    const partes = [rechazo.length ? `No cumple: ${rechazo.join(", ")}` : "", r.noAplica.length ? `Por confirmar: ${r.noAplica.join(", ")}` : ""].filter(Boolean);
    return partes.length ? partes.join(". ") : `${r.cumplidas} de ${r.total}`;
  }
  const rubros = Object.values(p.rubros);
  if (rubros.includes("no_puedo")) return "No puede cumplir un rubro";
  return `${rubros.filter((x) => x === "de_acuerdo").length} de ${rubros.length}`;
}

export function hojaComparativo(d: Detalle, anonimo: boolean): Hoja {
  const encabezado: Celda[] = anonimo
    ? ["Ruta", "Origen", "Destino", "Equipo", "Volumen semanal", "Opción", "Tarifa de venta", "Moneda", "Modelo comercial", "Capacidad semanal", "Tránsito (días)", "Vigente hasta", "Cumplimiento"]
    : ["Ruta", "Origen", "Destino", "Equipo", "Volumen semanal", "Objetivo", "Lugar", "Carrier", "All-in", "Moneda", "Modelo comercial", "% del modelo", "Tarifa de venta", "Ingreso Marksman", "Capacidad semanal", "Tránsito (días)", "Vigente hasta", "Versión", "Oferta final", "Cumplimiento", "Decisión"];
  const filas: Celda[][] = [encabezado];
  for (const ruta of d.rutas) {
    const base: Celda[] = [ruta.numero, ruta.origen, ruta.destino, ruta.equipo, ruta.volumenSemanal];
    const ofertas = ordenadas(ruta, anonimo);
    if (!ofertas.length) filas.push([...base, ...(anonimo ? ["Sin ofertas"] : [ruta.objetivo, null, "Sin ofertas"])]);
    // El lugar se cuenta dentro de cada moneda: USD y MXN no se comparan entre sí.
    const monedas = new Set(ofertas.map((p) => versionVigente(p)!.moneda));
    const vistas: Record<string, number> = {};
    ofertas.forEach((p, i) => {
      const v = versionVigente(p)!;
      vistas[v.moneda] = (vistas[v.moneda] ?? 0) + 1;
      const lugar: Celda = monedas.size > 1 ? `${vistas[v.moneda]} en ${v.moneda}` : vistas[v.moneda];
      const venta = tarifaVenta(v);
      if (anonimo) {
        filas.push([...base, `Opción ${letra(i)}`, venta ? venta.venta : POR_DEFINIR, v.moneda, modeloConFamilia(v.modeloComercial), v.capacidadSemanal, v.transitoDias, v.vigenteHasta, cumplimiento(ruta, p)]);
        return;
      }
      filas.push([
        ...base,
        ruta.objetivo,
        lugar,
        p.carrier,
        v.tarifaAllIn,
        v.moneda,
        `${modeloConFamilia(v.modeloComercial)}${v.modeloDelEvento ? " (modelo del evento)" : ""}`,
        venta ? porcentajeModelo(v).valor ?? `${venta.pct} (por defecto)` : null,
        venta ? venta.venta : POR_DEFINIR,
        venta ? venta.ingreso : null,
        v.capacidadSemanal,
        v.transitoDias,
        v.vigenteHasta,
        v.numero,
        v.esFinal ? "Sí" : "No",
        cumplimiento(ruta, p),
        p.rol ?? (ruta.desiertaMotivo ? "Ruta desierta" : null)
      ]);
    });
  }
  return { nombre: anonimo ? "Comparativo" : "Comparativo interno", filas };
}

export function nombreArchivo(d: Detalle, anonimo: boolean): string {
  const folio = d.evento.folio.replace(/[^\w-]+/g, "_");
  return `${folio}-comparativo${anonimo ? "-shipper" : "-interno"}.xlsx`;
}
