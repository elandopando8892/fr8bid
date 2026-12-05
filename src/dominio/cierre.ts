// Cerrar a ofertas mueve due_date a ayer (así la liga responde 409), y con eso
// se perdía el plazo original. Fr8Bid lo deja en las notas del evento, que
// update_rfx_event acepta, con una marca que se vuelve a leer al cargar.

const MARCA = /\[Fr8Bid\] Cerrado a ofertas el (\d{4}-\d{2}-\d{2}) · plazo original (\d{4}-\d{2}-\d{2}|sin plazo)/;

// Día anterior a `hoy` (AAAA-MM-DD). rfx-bid-api cierra la liga al terminar el
// día de due_date (23:59, hora de México), así que due_date = ayer la cierra ya.
export function diaAnterior(hoy: string): string {
  const d = new Date(`${hoy}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Una fecha AAAA-MM-DD que existe (una nota editada a mano puede traer 2026-99-99).
const fechaReal = (dia: string) => {
  const d = new Date(`${dia}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dia;
};

export function leerCierre(notas: unknown): { el: string; plazoOriginal: string | null } | null {
  const m = MARCA.exec(String(notas ?? ""));
  if (!m || !fechaReal(m[1]) || (m[2] !== "sin plazo" && !fechaReal(m[2]))) return null;
  return { el: m[1], plazoOriginal: m[2] === "sin plazo" ? null : m[2] };
}

// La marca solo vale si describe el cierre actual: cerrar dejó due_date en el día
// anterior a «el». Si el evento se reabrió (plazo nuevo) o la marca es de un cierre
// anterior, no se muestra una fecha vieja: no se dice ninguna.
export function cierreVigente(notas: unknown, dueDate: unknown): { el: string; plazoOriginal: string | null } | null {
  const c = leerCierre(notas);
  if (!c || typeof dueDate !== "string") return null;
  return dueDate.slice(0, 10) === diaAnterior(c.el) ? c : null;
}

// Notas con la marca del cierre. Si la marca que ya hay describe este mismo cierre
// (doble clic o reintento: el plazo leído ya es el día anterior a su «el»), se
// conserva, porque el plazo leído ya no es el original. Si es de un cierre anterior
// (se reabrió con plazo nuevo y se vuelve a cerrar), se reemplaza por la de ahora.
export function notasConCierre(notas: string | null | undefined, el: string, plazoOriginal: string | null): string {
  const previas = String(notas ?? "").trim();
  if (cierreVigente(previas, plazoOriginal)) return previas;
  const marca = `[Fr8Bid] Cerrado a ofertas el ${el} · plazo original ${plazoOriginal ?? "sin plazo"}`;
  if (MARCA.test(previas)) return previas.replace(MARCA, marca);
  return previas ? `${previas}\n${marca}` : marca;
}
