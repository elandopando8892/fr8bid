export const proveedorCorreoRfx = import.meta.env?.VITE_FR8BID_OUTREACH_PROVIDER === "resend" ? "resend" : "gmail";
export const nombreProveedorCorreoRfx = proveedorCorreoRfx === "resend" ? "Resend" : "Gmail";
