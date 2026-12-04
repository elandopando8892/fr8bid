// Cerrar a ofertas mueve due_date a ayer (así la liga responde 409), y con eso
// se perdía el plazo original. Fr8Bid lo deja en las notas del evento, que
// update_rfx_event acepta, con una marca que se vuelve a leer al cargar.

const MARCA = /\[Fr8Bid\] Cerrado a ofertas el (\d{4}-\d{2}-\d{2}) · plazo original (\d{4}-\d{2}-\d{2}|sin plazo)/;

export function leerCierre(notas: unknown): { el: string; plazoOriginal: string | null } | null {
  const m = MARCA.exec(String(notas ?? ""));
  if (!m) return null;
  return { el: m[1], plazoOriginal: m[2] === "sin plazo" ? null : m[2] };
}

// Notas con la marca de cierre. Volver a cerrar uno que sigue cerrado no pisa la
// marca (ese es el plazo original). Si se reabrió con un plazo nuevo y se vuelve a
// cerrar, la marca se reemplaza: cuenta el último cierre y el plazo que tenía.
export function notasConCierre(notas: string | null | undefined, el: string, plazoOriginal: string | null, sigueCerrado = false): string {
  const previas = String(notas ?? "").trim();
  if (sigueCerrado && leerCierre(previas)) return previas;
  const marca = `[Fr8Bid] Cerrado a ofertas el ${el} · plazo original ${plazoOriginal ? String(plazoOriginal).slice(0, 10) : "sin plazo"}`;
  const nota = notaInterna(previas);
  return nota ? `${nota}\n${marca}` : marca;
}

// La línea de la marca de cierre tal como está guardada (o null).
export function marcaCierre(notas: unknown): string | null {
  return String(notas ?? "").split("\n").find((l) => MARCA.test(l))?.trim() ?? null;
}

// La nota que escribe el equipo, sin la marca de cierre (que no se edita a mano).
export function notaInterna(notas: unknown): string {
  return String(notas ?? "").split("\n").filter((l) => !MARCA.test(l)).join("\n").trim();
}

// Notas nuevas: el texto del equipo y, al final, la marca de cierre que ya hubiera.
export function notasConNota(notas: unknown, texto: string): string | null {
  const marca = marcaCierre(notas);
  const limpio = texto.trim();
  const todo = [limpio, marca].filter(Boolean).join("\n");
  return todo || null;
}

export const MAX_NOTA = 2000;

// La marca de cierre la escribe Fr8Bid; el equipo no la teclea en su nota.
export function traeMarca(texto: unknown): boolean {
  return MARCA.test(String(texto ?? ""));
}
