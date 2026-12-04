import { AVISAR_RETENCION, motivoSinPago } from "./retencion";

/** Por qué una orden en Tesorería no se debe pagar (la base también lo impide): en pocas palabras y completo. */
export type Motivo = { corto: string; largo: string };

export function motivosNoPagar(faltaGuia: boolean, suspension: string | null, retencionSinAvisar: boolean): Motivo[] {
  return [
    faltaGuia && { corto: "falta la guía", largo: "Falta la guía de remisión: Logística debe registrarla antes del pago" },
    suspension && { corto: `suspensión de 4ta ${suspension === "RECHAZADA" ? "rechazada" : "por aprobar"}`, largo: motivoSinPago(suspension) },
    retencionSinAvisar && { corto: "retención nueva sin avisar", largo: `${AVISAR_RETENCION}: lo hace Logística` },
  ].filter((m): m is Motivo => !!m);
}

export const textoNoPagar = (motivos: Motivo[]) => `No pagar: ${motivos.map((m) => m.corto).join(" · ")}`;
