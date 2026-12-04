import { soles } from "./format";

// La detracción (SPOT) la define Contabilidad en el ítem (migración prod1_items_detraccion). La base la calcula y la exige;
// aquí solo se muestra y se avisa antes de enviar.

/** Códigos de bienes y servicios sujetos a detracción (tabla 5.4 del instructivo de SUNAT), con su % vigente en la orientación de
 *  SUNAT. El % que rige lo pone Contabilidad. */
export const CODIGOS_SPOT: { codigo: string; nombre: string; pct?: number }[] = [
  { codigo: "004", nombre: "Recursos hidrobiológicos", pct: 4 },
  { codigo: "005", nombre: "Maíz amarillo duro", pct: 4 },
  { codigo: "008", nombre: "Madera", pct: 4 },
  { codigo: "009", nombre: "Arena y piedra", pct: 10 },
  { codigo: "010", nombre: "Residuos, subproductos, desechos y desperdicios", pct: 15 },
  { codigo: "012", nombre: "Intermediación laboral y tercerización", pct: 12 },
  { codigo: "014", nombre: "Carnes y despojos comestibles", pct: 4 },
  { codigo: "017", nombre: "Harina, polvo y pellets de pescado", pct: 4 },
  { codigo: "019", nombre: "Arrendamiento de bienes", pct: 10 },
  { codigo: "020", nombre: "Mantenimiento y reparación de bienes muebles", pct: 12 },
  { codigo: "021", nombre: "Movimiento de carga", pct: 10 },
  { codigo: "022", nombre: "Otros servicios empresariales", pct: 12 },
  { codigo: "024", nombre: "Comisión mercantil", pct: 10 },
  { codigo: "025", nombre: "Fabricación de bienes por encargo", pct: 10 },
  { codigo: "026", nombre: "Servicio de transporte de personas", pct: 10 },
  { codigo: "027", nombre: "Servicio de transporte de bienes por vía terrestre", pct: 4 },
  { codigo: "030", nombre: "Contratos de construcción", pct: 4 },
  { codigo: "031", nombre: "Oro gravado con el IGV", pct: 10 },
  { codigo: "034", nombre: "Minerales metálicos no auríferos", pct: 10 },
  { codigo: "035", nombre: "Bienes exonerados del IGV", pct: 1.5 },
  { codigo: "036", nombre: "Oro y demás minerales metálicos exonerados del IGV", pct: 1.5 },
  { codigo: "037", nombre: "Demás servicios gravados con el IGV", pct: 12 },
  { codigo: "039", nombre: "Minerales no metálicos", pct: 10 },
  { codigo: "040", nombre: "Bien inmueble gravado con el IGV" },
];

/** Lo que el ítem tiene definido. `lleva` null: sin definir. */
export type DetraccionItem = { lleva: boolean | null; codigo: string | null; pct: number | null };

export const SIN_DEFINIR: DetraccionItem = { lleva: null, codigo: null, pct: null };

export const detraccionDe = (i: { lleva_detraccion: boolean | null; detraccion_codigo: string | null; detraccion_pct: number | null }): DetraccionItem => ({
  lleva: i.lleva_detraccion,
  codigo: i.detraccion_codigo,
  pct: i.detraccion_pct == null ? null : Number(i.detraccion_pct),
});

/** Lo que no se mezcla al crear una orden (la misma regla que fn_detraccion_clave). */
export const claveDetraccion = (d: DetraccionItem = SIN_DEFINIR) => (d.lleva ? (d.codigo ?? `sin código ${d.pct}`) : "");

export function textoDetraccion(d: DetraccionItem = SIN_DEFINIR) {
  if (d.lleva) return `Detracción ${d.codigo ?? "sin código"} · ${d.pct} %`;
  return d.lleva === false ? "Sin detracción" : "Detracción sin definir";
}

/** Falta que Contabilidad la defina o complete su código. */
export const porDefinir = (d: DetraccionItem) => d.lleva === null || (d.lleva && !d.codigo);

/** Transporte de bienes por vía terrestre: SUNAT lo detrae desde más de S/ 400. */
const TRANSPORTE = { codigo: "027", minimo: 400 };

/** Detracción de una factura, al sol (de .50 para arriba sube): la misma cuenta que fn_detraccion_sugerida. */
export function detraccionSugerida(total: number, lineas: { parcial: number; pct: number; codigo: string | null }[], minimo: number) {
  const suma = lineas.reduce((a, l) => a + l.parcial, 0);
  // Una factura solo de transporte usa su mínimo.
  const desde = lineas.every((l) => l.codigo === TRANSPORTE.codigo) ? Math.min(TRANSPORTE.minimo, minimo) : minimo;
  if (!(total > desde) || !(suma > 0)) return 0;
  const bruta = (total * lineas.reduce((a, l) => a + l.parcial * l.pct, 0)) / 100 / suma;
  // El margen absorbe el error de los decimales binarios (127.4999999… es 127.50).
  return Math.floor(bruta + 0.5 + 1e-7);
}

/** Facturas cuya detracción cambió y Logística debe revisar. */
export const REVISAR_DETRACCION = "Cambió la detracción: revísala y avisa al proveedor";

export type RevisionDetraccion = { comprobanteId: number; factura: string; total: number; retencion: number; anterior: number; nueva: number };

/** Nombra la factura, no el N° de la orden, que es de control interno. */
export const mensajeDetraccion = (r: RevisionDetraccion, detraccion: number, empresa: string, obra: string) =>
  `Hola, le saluda ${empresa}. La detracción de su factura ${r.factura} (obra ${obra}) cambió: antes ${soles(r.anterior)}, ahora ${soles(detraccion)}. ` +
  `Total ${soles(r.total)}; se le pagará ${soles(r.total - r.retencion - detraccion)} y la detracción va a su cuenta del Banco de la Nación.`;
