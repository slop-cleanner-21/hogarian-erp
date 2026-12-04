import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { CODIGOS_SPOT, porDefinir, textoDetraccion, type DetraccionItem } from "./detraccion";
import { celdaXml, desescapar, leerHoja, textosCompartidos } from "./excel-libro";
import { pctDeCodigo } from "./sugerencia-detraccion";

// La plantilla de Excel con la que Contabilidad define la detracción de muchos ítems: se descarga con lo que está definido y lo
// sugerido, se corrige y se vuelve a cargar. Una fila en blanco no cambia nada.

export type ItemPlantilla = { id: number; descripcion: string; unidad: string | null; rubro: string; detraccion: DetraccionItem; sugerida: DetraccionItem | null };
type EnUso = Record<string, { pct: number; items: number }>;

const HOJA = "Ítems";
const CODIGOS = "Códigos";
const CABECERA = ["ID", "Descripción", "Rubro", "Unidad", "Al descargar", "Origen", "¿Lleva detracción? (SI / NO)", "Código", "% (vacío: el del código)"];
const COLUMNAS = "ABCDEFGHI";
const ANCHOS = [8, 70, 14, 8, 30, 15, 27, 46, 24];

const etiqueta = (codigo: string) => `${codigo} · ${CODIGOS_SPOT.find((c) => c.codigo === codigo)?.nombre ?? ""}`;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

// 0 normal · 1 cabecera · 2 para llenar (texto: «009» no se vuelve 9)
const ESTILOS = `${XML}<styleSheet ${NS}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>
<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="3"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="49" fillId="3" applyNumberFormat="1" applyFill="1"/></cellXfs></styleSheet>`;

function hoja(filas: (string | number | null)[][], anchos: number[], estilo: (columna: number) => string | undefined, extra = "") {
  const cols = anchos.map((a, i) => `<col min="${i + 1}" max="${i + 1}" width="${a}" customWidth="1"/>`).join("");
  const datos = filas
    .map((f, n) => `<row r="${n + 1}">${f.map((v, c) => celdaXml(`${COLUMNAS[c]}${n + 1}`, n === 0 ? "1" : estilo(c), v)).join("")}</row>`)
    .join("");
  return `${XML}<worksheet ${NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${datos}</sheetData>${extra}</worksheet>`;
}

export function crearPlantilla(items: ItemPlantilla[], enUso: EnUso) {
  const filas = items.map((i) => {
    const definido = !porDefinir(i.detraccion);
    const d = definido ? i.detraccion : i.sugerida;
    return [
      i.id,
      i.descripcion,
      i.rubro,
      i.unidad,
      textoDetraccion(i.detraccion),
      definido ? "Definido" : d ? "Sugerido" : "Sin sugerencia",
      d ? (d.lleva ? "SI" : "NO") : null,
      d?.codigo ? etiqueta(d.codigo) : null,
      // En blanco: el del código. Solo lo definido con otro % lo lleva escrito.
      d?.codigo && d.pct !== pctDeCodigo(d.codigo, enUso) ? d.pct : null,
    ];
  });
  const ultima = Math.max(filas.length + 1, 2);
  const validaciones = `<autoFilter ref="A1:I${ultima}"/><dataValidations count="2"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="G2:G${ultima}"><formula1>"SI,NO"</formula1></dataValidation><dataValidation type="list" allowBlank="1" sqref="H2:H${ultima}"><formula1>'${CODIGOS}'!$A$2:$A$${CODIGOS_SPOT.length + 1}</formula1></dataValidation></dataValidations>`;
  const codigos = [["Código", "%"], ...CODIGOS_SPOT.map((c) => [etiqueta(c.codigo), pctDeCodigo(c.codigo, enUso)])];
  const hojas = [HOJA, CODIGOS];
  const archivos: Record<string, string> = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook ${NS}><sheets>${hojas.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${HOJA}'!$A$1:$I$${ultima}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": ESTILOS,
    "xl/worksheets/sheet1.xml": hoja([CABECERA, ...filas], ANCHOS, (c) => (c >= 6 ? "2" : undefined), validaciones),
    "xl/worksheets/sheet2.xml": hoja(codigos, [60, 8], () => undefined),
  };
  return zipSync(Object.fromEntries(Object.entries(archivos).map(([n, t]) => [n, strToU8(t)])));
}

export type FilaLeida = { fila: number; id: string; descripcion: string; alDescargar: string; lleva: string; codigo: string; pct: string };

const NO_ES = "No es la plantilla de ítems. Descárgala de nuevo y llénala (.xlsx)";

/** Las filas de la hoja «Ítems» de la plantilla, como las haya guardado Excel. */
export function leerPlantilla(bytes: Uint8Array): FilaLeida[] {
  let zip: Record<string, Uint8Array>;
  try {
    // Una plantilla llena pesa unos cientos de KB: nada de archivos que al abrirse ocupen la memoria.
    zip = unzipSync(bytes, { filter: (f) => f.originalSize < 20_000_000 && /^xl\/(workbook|sharedStrings|_rels|worksheets)/.test(f.name) });
  } catch {
    throw new Error(NO_ES);
  }
  const texto = (ruta: string) => (zip[ruta] ? strFromU8(zip[ruta]) : "");
  const hojas = [...texto("xl/workbook.xml").matchAll(/<sheet\b([^>]*?)\/?>/g)].map((m) => m[1]);
  const rid = /\br:id="([^"]*)"/.exec(hojas.find((a) => desescapar(/\bname="([^"]*)"/.exec(a)?.[1] ?? "") === HOJA) ?? "")?.[1];
  const rel = [...texto("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b([^>]*?)\/?>/g)].map((m) => m[1]).find((a) => /\bId="([^"]*)"/.exec(a)?.[1] === rid);
  const destino = /\bTarget="([^"]*)"/.exec(rel ?? "")?.[1];
  const xml = destino ? texto(destino.startsWith("/") ? destino.slice(1) : `xl/${destino}`) : "";
  const filas = leerHoja(xml, COLUMNAS, textosCompartidos(texto("xl/sharedStrings.xml")));
  const cabecera = filas.get(1);
  if (!cabecera || CABECERA.some((t, i) => (cabecera[COLUMNAS[i]] ?? "").trim() !== t)) throw new Error(NO_ES);
  return [...filas]
    .filter(([n]) => n > 1)
    .map(([n, f]) => ({
      fila: n,
      id: (f.A ?? "").trim(),
      descripcion: f.B ?? "",
      alDescargar: (f.E ?? "").trim(),
      lleva: (f.G ?? "").trim(),
      codigo: (f.H ?? "").trim(),
      pct: (f.I ?? "").trim(),
    }))
    .filter((f) => [f.id, f.descripcion, f.lleva, f.codigo, f.pct].some(Boolean));
}

export type CambioItem = { id: number; lleva: boolean; codigo: string | null; pct: number | null; descripcion: string; antes: string | null };

export type Revision = {
  /** Una fila mala rechaza el archivo entero. */
  errores: string[];
  cambios: CambioItem[];
  /** Cambiaron en la app después de descargar la plantilla: no se pisan. */
  omitidas: string[];
  avisos: string[];
};

const limpio = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();

/** «4», «4 %», «4,5» o la celda con formato de porcentaje (0.04). */
function numeroPct(s: string) {
  const n = Number(s.replace("%", "").replace(",", ".").trim());
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
  return Math.round((n < 1 && !s.includes("%") ? n * 100 : n) * 100) / 100;
}

/** Compara lo leído con el catálogo de ahora y dice qué cambiaría. No escribe nada. */
export function revisarPlantilla(filas: FilaLeida[], items: ItemPlantilla[], enUso: EnUso): Revision {
  const porId = new Map(items.map((i) => [String(i.id), i]));
  const errores: string[] = [];
  const vistos = new Set<string>();
  const llenas: { f: FilaLeida; item: ItemPlantilla; lleva: boolean; codigo: string | null; pct: number | null }[] = [];
  const dados = new Map<string, Map<number, number>>(); // código → % escrito → primera fila

  for (const f of filas) {
    const mal = (que: string) => errores.push(`Fila ${f.fila}: ${que}`);
    const item = porId.get(f.id.replace(/\.0+$/, ""));
    if (!item) {
      mal(f.id ? `no hay un ítem con el ID ${f.id}` : "falta el ID");
      continue;
    }
    if (limpio(item.descripcion) !== limpio(f.descripcion)) {
      mal(`el ID ${item.id} es «${item.descripcion}», no «${f.descripcion}»`);
      continue;
    }
    if (vistos.has(f.id)) {
      mal(`«${item.descripcion}» está dos veces`);
      continue;
    }
    vistos.add(f.id);
    const si = limpio(f.lleva).replace("Í", "I");
    if (!si) {
      // Sin SI ni NO no se toca: tampoco se adivina.
      if (f.codigo || f.pct) mal(`falta SI o NO en «${item.descripcion}»`);
      continue;
    }
    if (si !== "SI" && si !== "NO") {
      mal(`«${f.lleva}» no es SI ni NO`);
      continue;
    }
    if (si === "NO") {
      llenas.push({ f, item, lleva: false, codigo: null, pct: null });
      continue;
    }
    // «9», «009» o «009 · Arena y piedra»: Excel convierte 009 en 9.
    const numero = /^(\d{1,3})(\.0+)?(?!\d)/.exec(f.codigo)?.[1]?.padStart(3, "0");
    if (!numero || !CODIGOS_SPOT.some((c) => c.codigo === numero)) {
      mal(f.codigo ? `el código «${f.codigo}» no existe` : `falta el código de «${item.descripcion}»`);
      continue;
    }
    const pct = f.pct ? numeroPct(f.pct) : null;
    if (f.pct && pct === null) {
      mal(`el porcentaje «${f.pct}» no vale`);
      continue;
    }
    if (pct !== null) {
      const deCodigo = dados.get(numero) ?? new Map<number, number>();
      if (!deCodigo.has(pct)) deCodigo.set(pct, f.fila);
      dados.set(numero, deCodigo);
    }
    llenas.push({ f, item, lleva: true, codigo: numero, pct });
  }
  for (const [codigo, deCodigo] of dados) {
    if (deCodigo.size > 1) errores.push(`El código ${codigo} va con dos porcentajes (${[...deCodigo].map(([p, n]) => `${p} % en la fila ${n}`).join(", ")}): es uno solo`);
  }

  const cambios: CambioItem[] = [];
  const omitidas: string[] = [];
  const sinPct = new Set<string>();
  for (const l of llenas) {
    const { item } = l;
    const pct = l.codigo ? ([...(dados.get(l.codigo)?.keys() ?? [])][0] ?? pctDeCodigo(l.codigo, enUso)) : null;
    if (l.codigo && pct === null) {
      sinPct.add(l.codigo);
      continue;
    }
    const d = item.detraccion;
    if (d.lleva === l.lleva && (!l.lleva || (d.codigo === l.codigo && d.pct === pct))) continue;
    if (l.f.alDescargar !== textoDetraccion(d)) {
      omitidas.push(`${item.descripcion}: hoy ${textoDetraccion(d)}`);
      continue;
    }
    cambios.push({ id: item.id, lleva: l.lleva, codigo: l.codigo, pct, descripcion: item.descripcion, antes: porDefinir(d) ? null : textoDetraccion(d) });
  }
  for (const c of sinPct) errores.push(`Falta el porcentaje del código ${c}`);

  const avisos: string[] = [];
  for (const [codigo, pct] of new Map(cambios.filter((c) => c.codigo).map((c) => [c.codigo!, c.pct!]))) {
    const usado = enUso[codigo];
    const sunat = CODIGOS_SPOT.find((c) => c.codigo === codigo)?.pct;
    if (usado && usado.pct !== pct) avisos.push(`El código ${codigo} pasa de ${usado.pct} % a ${pct} % en todos los ítems que lo tienen (hoy ${usado.items})`);
    if (sunat !== undefined && sunat !== pct) avisos.push(`El código ${codigo} queda en ${pct} %; SUNAT indica ${sunat} %`);
  }
  return { errores, cambios: errores.length ? [] : cambios, omitidas: errores.length ? [] : omitidas, avisos: errores.length ? [] : avisos };
}
