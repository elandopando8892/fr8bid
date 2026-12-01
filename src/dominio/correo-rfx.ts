export function seleccionarProveedorCorreo(valor: string | undefined): "resend" | "gmail" {
  return valor === "resend" ? "resend" : "gmail";
}
export const proveedorCorreoRfx = seleccionarProveedorCorreo(import.meta.env?.VITE_FR8BID_OUTREACH_PROVIDER);
export const nombreProveedorCorreoRfx = proveedorCorreoRfx === "resend" ? "Resend" : "Gmail";
