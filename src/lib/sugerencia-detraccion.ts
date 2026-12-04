import { CODIGOS_SPOT, type DetraccionItem } from "./detraccion";

// Una detracción sugerida para un ítem sin definir, por su descripción y su rubro. No define nada: la acepta Contabilidad.
// Lo que no deja claro si es una venta o un servicio (o cuál) queda sin sugerencia.

type Regla = [patron: RegExp, codigo: string | false | null];

/** La primera que calza decide: un código, false (no lleva) o null (sin sugerencia). */
const DE_CUALQUIER_RUBRO: Regla[] = [
  [/RETENCION/, null],
  [/GUARDERIA/, null],
  [/GUARDIAN|VIGILANCIA|LIMPIEZA/, "022"],
  [/FIRMA DE ELECTRICO|MAXIMA DEMANDA/, "022"],
  [/^ALQUILER/, "019"],
  [/^TRASLADO DE PERSONAL/, "026"],
  [/MOVILIZACION/, null],
  // Descargar y además colocar es obra; solo mover la carga, no.
  [/^DESESTIBA.*COLOCACION/, "030"],
  [/^(ACARREO|ESTIBA|DESESTIBA|DESCARGA|CUADRILLA PARA (LA )?(DESCARGA|TRASLADO))/, "021"],
  [/^(FLETE|FELETE|TRANSPORTE|TRASLADO)/, "027"],
  [/DEMOLICION/, "030"],
  [/ELIMINACION|(?<!FIBRA DE )VIDRIO|BARANDA|ESCALERA (DE )?GATO|REJAS|PRE.?LOSA|VIGUETA|PORTON|PROTECTOR|REUBICACION|FABRICACION/, null],
  [/INCL?\.? COLOC|MAMPARA|MURETE|SUBIDA DE|CERCO METALICO|SUB ?CONTRATO BARANDA|TANQUE ELEVADO.*\+|SERVICIO/, null],
];

const DE_MATERIAL: Regla[] = [
  [/AGUA PUESTA|MATERIAL DE PRESTAMO/, null],
  [/^(ARENA|GRAVA|GRAVILLA|PIEDRA|HORMIGON|AFIRMADO|CONFITILLO)\b/, "009"],
  [/^(PIES? DERECHOS?|PALOS? DE MADERA|TRIPLAY|LISTON|TABLAS?|MADERA)\b/, "008"],
  [/^(YESO|CAL)\b/, "039"],
  [/./, false],
];

const DE_OBRA = /HABILITACION|ACERO|ENCOFRADO|VACIADO|TARRAJEO|PINTADO|PINTURA|INSTALACION|COLOCACION|EXCAVACION|PICADO|CONSTRUCCION|DERRAMES|CERRAMIENTO|CONEXION|POZO A TIERRA/;

const DE_RUBRO: Record<string, Regla[]> = {
  MATERIAL: DE_MATERIAL,
  "MANO OBRA": [[/./, "030"]],
  SUBCONTRATO: [[DE_OBRA, "030"]],
};

const sinTildes = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase().replace(/\s+/g, " ").trim();

/** El % de cada código: el que ya tiene en la app (es uno solo) o el vigente de SUNAT. */
export const pctDeCodigo = (codigo: string, enUso: Record<string, { pct: number }> = {}) =>
  enUso[codigo]?.pct ?? CODIGOS_SPOT.find((c) => c.codigo === codigo)?.pct ?? null;

export function sugerirDetraccion(item: { descripcion: string; rubro: string }, enUso: Record<string, { pct: number }> = {}): DetraccionItem | null {
  const texto = sinTildes(item.descripcion);
  const regla = [...DE_CUALQUIER_RUBRO, ...(DE_RUBRO[item.rubro] ?? [])].find(([patron]) => patron.test(texto));
  const codigo = regla?.[1];
  if (codigo === undefined || codigo === null) return null;
  if (codigo === false) return { lleva: false, codigo: null, pct: null };
  return { lleva: true, codigo, pct: pctDeCodigo(codigo, enUso) };
}

/** Para filtrar por lo sugerido: el código, «no» (no lleva) o «ninguna». */
export const claveSugerencia = (s: DetraccionItem | null) => (!s ? "ninguna" : s.lleva ? s.codigo! : "no");

export const textoSugerencia = (s: DetraccionItem | null) => (!s ? "Sin sugerencia" : s.lleva ? `${s.codigo} · ${s.pct} %` : "Sin detracción");
