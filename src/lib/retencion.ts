// Retención del impuesto a la renta de 4ta categoría (Ley del Impuesto a la Renta, art. 71): Hogarian la
// retiene de los recibos por honorarios de más de S/ 1,500, por el % del proveedor (8 % por ley). No se
// retiene si el proveedor tiene suspensión de retenciones (Formulario 1609) con su constancia en PDF: vale desde el
// día siguiente al de su emisión hasta el 31 de diciembre de ese mismo año. Contabilidad la aprueba: mientras no lo
// haga, se calcula sin retención y la base no deja pagar.

import { fecha, soles } from "./format";

export const RETENCION_4TA_MINIMO = 1500;
export const RETENCION_4TA_PCT = 8;
export const FALTA_PDF = "Falta la constancia de suspensión de 4ta categoría (PDF)";

export type EstadoConstancia = "POR_APROBAR" | "APROBADA" | "RECHAZADA" | "ANULADA";
/** La constancia que rige en un año: la última cargada (v_constancias_4ta). */
export type Constancia = { fecha: string; path: string; estado: EstadoConstancia; motivo: string | null };

export const ESTADO_CONSTANCIA: Record<EstadoConstancia, string> = {
  POR_APROBAR: "Por aprobar",
  APROBADA: "Aprobada",
  RECHAZADA: "Rechazada",
  ANULADA: "Anulada",
};

/** Lo que se necesita del proveedor: su %, sus constancias y la fecha de la ficha (puede estar sin PDF). */
export type Retenido4ta = { pct: number | null; constancias: Constancia[]; fichaFecha: string | null };

/** ¿La suspensión otorgada el `otorgada` (AAAA-MM-DD) cubre un recibo emitido el `fecha`? */
export function suspensionVigente(otorgada: string | null | undefined, fecha: string) {
  return !!otorgada && fecha > otorgada && fecha.slice(0, 4) === otorgada.slice(0, 4);
}

/** ¿La suspensión es de este año? (El día de su emisión aún no cubre recibos, pero ya no hay que pedirla.) */
export const suspensionDelAnio = (otorgada: string | null | undefined, hoy: string) => !!otorgada && otorgada.slice(0, 4) === hoy.slice(0, 4);

/** La constancia (no anulada) que deja sin retención un recibo de esa fecha. */
export const constanciaPara = (constancias: Constancia[], fecha: string) =>
  constancias.find((c) => c.estado !== "ANULADA" && suspensionVigente(c.fecha, fecha)) ?? null;

/** El aviso de un recibo que va sin retención por una suspensión que Contabilidad no ha aprobado. No impide pagarlo. */
export const avisoSinAprobar = (estado: string) =>
  estado === "RECHAZADA"
    ? "Suspensión de 4ta rechazada: el recibo va sin retención. Logística debe subir otra constancia o quitarla"
    : "Suspensión de 4ta por aprobar: el recibo va sin retención y Contabilidad aún no la aprueba";

/** El rótulo de la retención de un recibo por honorarios de esa fecha. */
export function etiquetaRetencion(fecha: string, proveedor: Pick<Retenido4ta, "pct" | "constancias">) {
  const c = constanciaPara(proveedor.constancias, fecha);
  if (!c) return `Retención 4ta (${proveedor.pct ?? RETENCION_4TA_PCT} %)`;
  if (c.estado === "APROBADA") return `Retención 4ta · suspendida ${c.fecha.slice(0, 4)}`;
  return `Retención 4ta · suspensión ${ESTADO_CONSTANCIA[c.estado].toLowerCase()}`;
}

/** Al registrar un recibo: si va sin retención por una suspensión que aún no está aprobada. */
export function esperaSuspension(total: number, fecha: string, constancias: Constancia[], hoy: string) {
  const c = total > RETENCION_4TA_MINIMO ? constanciaPara(constancias, fecha > hoy ? fecha : hoy) : null;
  return c && c.estado !== "APROBADA" ? avisoSinAprobar(c.estado) : null;
}

/**
 * Qué avisar de la suspensión en un recibo por honorarios de más de S/ 1,500 que aún no se paga; `null` si no hay nada
 * (monto menor o suspensión aprobada).
 */
export function avisoSuspension(total: number, proveedor: Pick<Retenido4ta, "constancias" | "fichaFecha">, hoy: string) {
  if (!(total > RETENCION_4TA_MINIMO)) return null;
  const c = proveedor.constancias.find((x) => x.estado !== "ANULADA" && suspensionDelAnio(x.fecha, hoy));
  if (c?.estado === "APROBADA") return null;
  if (c?.estado === "POR_APROBAR") return avisoSinAprobar(c.estado);
  if (c?.estado === "RECHAZADA") return `Suspensión de 4ta rechazada: ${c.motivo}`;
  if (suspensionDelAnio(proveedor.fichaFecha, hoy)) return `${FALTA_PDF}: se retiene en recibos de más de ${soles(RETENCION_4TA_MINIMO)}`;
  return "Sin suspensión de 4ta: pídele la constancia al proveedor";
}

/** Retención de un recibo por honorarios (la misma regla que la base: fn_retencion_4ta). */
export function retencion4ta(total: number, fecha: string, proveedor: Pick<Retenido4ta, "pct" | "constancias">) {
  if (!(total > RETENCION_4TA_MINIMO) || constanciaPara(proveedor.constancias, fecha)) return 0;
  return +((total * (proveedor.pct ?? RETENCION_4TA_PCT)) / 100).toFixed(2);
}

/** Un recibo cuya retención cambió y aún no se le avisó al proveedor (v_retencion_por_avisar). */
export type AvisoRetencion = {
  comprobanteId: number;
  recibo: string;
  anterior: number;
  nueva: number;
  neto: number;
  /** La constancia aprobada que la quitó. */
  constanciaFecha: string | null;
};

export const AVISAR_RETENCION = "Falta avisar al proveedor su nueva retención de 4ta";

/** El mensaje para el proveedor; nombra su recibo, no la orden. */
export function mensajeRetencion(a: AvisoRetencion, empresa: string, obra: string) {
  const motivo = a.nueva
    ? "no tienes una suspensión de retenciones vigente"
    : `tu suspensión de retenciones está aprobada${a.constanciaFecha ? ` (constancia del ${fecha(a.constanciaFecha)})` : ""}`;
  return `${empresa}: la retención de 4ta de tu recibo ${a.recibo}, obra ${obra}, cambia de ${soles(a.anterior)} a ${soles(a.nueva)}. Neto a pagar: ${soles(a.neto)}. Motivo: ${motivo}.`;
}

export type CausaAlerta = "SIN_SUSPENSION" | "FALTA_PDF" | "POR_APROBAR" | "RECHAZADA" | "AUN_NO_REGIA";

/** Por qué un recibo sin retención está en alerta (v_recibos_retencion). */
export function textoCausa(causa: CausaAlerta, constanciaFecha: string | null, motivo: string | null) {
  if (causa === "FALTA_PDF") return FALTA_PDF;
  if (causa === "POR_APROBAR") return "Suspensión por aprobar";
  if (causa === "RECHAZADA") return `Suspensión rechazada: ${motivo}`;
  if (causa === "AUN_NO_REGIA" && constanciaFecha) {
    const d = new Date(`${constanciaFecha}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return `La suspensión rige desde el ${fecha(d.toISOString().slice(0, 10))}`;
  }
  return "Sin suspensión de 4ta";
}

