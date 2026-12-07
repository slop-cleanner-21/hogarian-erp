import type { Metadata } from "next";
import { FiltrosHoja } from "@/components/filtros-hoja";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { desdeFecha, filtro, limite } from "@/lib/filtros";
import { fecha, matches, soles } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { textoCausa, type CausaAlerta } from "@/lib/retencion";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { TIPO_COMPROBANTE_LABEL, type TipoComprobante } from "@/lib/types";
import { ListaRegistro, type Documento, type OrdenRegistro, type Problema } from "./lista";

export const metadata: Metadata = { title: "Registro" };

const PESTANAS: { value: string; label: string; entra: (d: Documento) => boolean }[] = [
  { value: "todo", label: "Todo", entra: () => true },
  { value: "problemas", label: "Problemas", entra: (d) => d.problemas.some((p) => p.alerta) },
  { value: "falta", label: "Falta en Soluflex", entra: (d) => d.id != null && d.soluflex === false },
  { value: "soluflex", label: "En Soluflex", entra: (d) => d.soluflex === true },
];

const RUBROS: Record<string, string> = { MATERIAL: "Material", "MANO OBRA": "Mano de obra", SUBCONTRATO: "Subcontrato" };
const SIN_COMPROBANTE = "SIN";
const nombreTipo = (t: string) => (t === SIN_COMPROBANTE ? "Sin comprobante" : (TIPO_COMPROBANTE_LABEL[t as TipoComprobante] ?? t));

const GRUPOS = ["soluflex", "obra", "tipo", "rubro", "proveedor", "empresa", "mes"] as const;
type Grupo = (typeof GRUPOS)[number];

const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** El grupo «por Soluflex», con su orden delante: lo que subimos, lo que ya estaba, lo que falta y por qué. */
function claseSoluflex(d: Documento) {
  if (d.id == null) return "9|Sin comprobante";
  if (d.soluflex === null) return "8|Soluflex sin revisar";
  if (d.soluflex) {
    if (d.subidoEl) return `1 ${d.subidoEl}|Subido por nosotros el ${diaMes(d.subidoEl)}`;
    return d.porConfirmar ? "3|Ya estaba, por confirmar" : "2|Ya estaba en Soluflex";
  }
  if (!d.motivo) return "6|No está · Sin evaluar para subir";
  return d.motivo.startsWith("Falta subirlo") ? `4 ${d.motivo}|${d.motivo}` : `5 ${d.motivo}|No está · ${d.motivo}`;
}

const uno = <T,>(valores: T[], varios: string, vacio: string) => {
  const u = [...new Set(valores)];
  return u.length === 0 ? vacio : u.length === 1 ? String(u[0]) : varios;
};

/**
 * Todo lo hecho por el sistema, un documento por comprobante (y por cada orden que aún no tiene), con sus problemas
 * (lo morado: se resuelven con Logística fuera del sistema y aquí se anota cómo) y si ya está en Soluflex.
 */
export default async function RegistroPage({ searchParams }: PageProps<"/contabilidad/registro">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const pestana = PESTANAS.find((p) => p.value === sp.ver) ?? PESTANAS[0];
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const origen = sp.origen === "excel" || sp.origen === "todos" ? sp.origen : "sistema";
  const por = sp.por === "pago" || sp.por === "orden" ? sp.por : "comprobante";
  const rango = desdeFecha(filtro(sp, "fecha"));
  const fTipo = filtro(sp, "tipo");
  const fEmpresa = filtro(sp, "empresa");
  const fObra = filtro(sp, "obra");
  const fRubro = filtro(sp, "rubro");
  const fReq = filtro(sp, "requerimiento");
  const fProveedor = filtro(sp, "proveedor");
  const fPago = filtro(sp, "pago");
  const fNota = filtro(sp, "observacion");
  const fSoluflex = filtro(sp, "soluflex");
  // En las pestañas de Soluflex se separa solo: qué subimos y cuándo, o por qué falta.
  const agrupaDef = pestana.value === "falta" || pestana.value === "soluflex" ? "soluflex" : "nada";
  const agrupar = GRUPOS.find((g) => g === (typeof sp.agrupar === "string" ? sp.agrupar : agrupaDef)) ?? null;

  const supabase = await createClient();
  const [filas, recibos, alertas, { data: cortes }] = await Promise.all([
    todas((a, b) => {
      let consulta = supabase.from("v_registro_contable").select("*");
      if (origen !== "todos") consulta = consulta.eq("historico", origen === "excel");
      return consulta.order("clave").range(a, b);
    }),
    todas((a, b) =>
      supabase
        .from("v_recibos_retencion")
        .select("comprobante_id, alerta, causa, constancia_fecha, constancia_motivo, observacion")
        .or("alerta.eq.true,observacion.not.is.null")
        .order("comprobante_id")
        .range(a, b),
    ),
    todas((a, b) =>
      supabase.from("v_detraccion_alertas").select("id, comprobante_id, motivo, registrada, corresponde, observacion").order("id").range(a, b),
    ),
    supabase.from("soluflex_cortes").select("empresa_id, fecha"),
  ]);

  const problemas = new Map<number, Problema[]>();
  const agregar = (id: number, p: Problema) => problemas.set(id, [...(problemas.get(id) ?? []), p]);
  for (const r of recibos)
    agregar(r.comprobante_id!, {
      clave: "4ta",
      alerta: !!r.alerta,
      texto: r.alerta && r.causa ? textoCausa(r.causa as CausaAlerta, r.constancia_fecha, r.constancia_motivo) : "Retención de 4ta",
      observacion: r.observacion,
      alertaDetraccion: null,
    });
  for (const a of alertas)
    agregar(a.comprobante_id!, {
      clave: `det-${a.id}`,
      alerta: true,
      texto:
        a.motivo === "MEZCLADA"
          ? "Junta ítems con distinta detracción"
          : `Detracción registrada ${soles(Number(a.registrada))}, le corresponde ${soles(Number(a.corresponde))}`,
      observacion: a.observacion,
      alertaDetraccion: a.id!,
    });

  const corte = new Map((cortes ?? []).map((c) => [c.empresa_id, c.fecha]));
  const documentos: Documento[] = filas.map((f) => ({
    clave: f.clave!,
    id: f.comprobante_id,
    tipo: f.tipo ?? SIN_COMPROBANTE,
    tipoNombre: nombreTipo(f.tipo ?? SIN_COMPROBANTE),
    numero: f.serie ? `${f.serie}-${f.numero}` : null,
    empresaId: f.empresa_id!,
    empresa: f.empresa ?? "",
    proveedor: f.proveedor ?? "",
    ruc: f.ruc ?? "",
    emision: f.fecha_emision,
    fechaOrden: f.fecha_orden,
    fechaPago: f.fecha_pago,
    total: Number(f.total),
    retencion: Number(f.retencion),
    detraccion: Number(f.detraccion),
    pagado: !!f.pagado,
    historico: !!f.historico,
    ordenes: ((f.ordenes ?? []) as unknown as OrdenRegistro[]),
    // Sin haber mirado Soluflex en esa empresa no se sabe si está.
    soluflex: f.en_soluflex ? true : corte.has(f.empresa_id!) ? false : null,
    voucher: f.soluflex_voucher,
    periodo: f.soluflex_periodo,
    subidoEl: f.soluflex_subido_el,
    porConfirmar: !!f.soluflex_por_confirmar,
    motivo: f.soluflex_motivo,
    problemas: f.comprobante_id ? (problemas.get(f.comprobante_id) ?? []) : [],
  }));

  // El día que cuenta para el período: el del comprobante (sin él, el de la orden), el del pago o el de la orden.
  const dia = (d: Documento) => (por === "pago" ? d.fechaPago : por === "orden" ? d.fechaOrden : (d.emision ?? d.fechaOrden));
  const filtrados = documentos
    .filter((d) => !rango || ((dia(d) ?? "") >= rango[0] && (dia(d) ?? "") < rango[1]))
    .filter((d) => !fTipo || d.tipo === fTipo)
    .filter((d) => !fEmpresa || String(d.empresaId) === fEmpresa)
    .filter((d) => !fObra || d.ordenes.some((o) => String(o.obra_id) === fObra))
    .filter((d) => !fRubro || d.ordenes.some((o) => o.rubros.includes(fRubro)))
    .filter((d) => !fReq || d.ordenes.some((o) => o.requerimientos.some((r) => (r === "REGULAR") === (fReq === "regular"))))
    .filter((d) => !fProveedor || d.ruc === fProveedor)
    .filter((d) => !fPago || (d.id != null && d.pagado === (fPago === "pagado")))
    .filter((d) => !fNota || d.problemas.some((p) => p.alerta && !!p.observacion === (fNota === "con")))
    .filter(
      (d) =>
        !fSoluflex ||
        (fSoluflex === "antes"
          ? d.soluflex === true && !d.subidoEl
          : fSoluflex === "falta"
            ? d.id != null && d.soluflex === false
            : fSoluflex === "dudoso"
              ? d.porConfirmar
              : d.subidoEl === fSoluflex),
    )
    .filter((d) => !q || matches(`${d.proveedor} ${d.ruc} ${d.numero ?? ""} ${d.ordenes.map((o) => `${o.numero} ${o.obra}`).join(" ")}`, q));

  const grupoDe = (g: Grupo, d: Documento) =>
    g === "soluflex"
      ? claseSoluflex(d)
      : g === "obra"
      ? uno(d.ordenes.map((o) => o.obra), "Varias obras", "Sin obra")
      : g === "tipo"
        ? d.tipoNombre
        : g === "rubro"
          ? uno(d.ordenes.flatMap((o) => o.rubros.map((r) => RUBROS[r] ?? r)), "Varios rubros", "Sin rubro")
          : g === "proveedor"
            ? d.proveedor
            : g === "empresa"
              ? d.empresa
              : (dia(d)?.slice(0, 7) ?? "");
  const nombreMes = (m: string) =>
    m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString("es-PE", { month: "long", year: "numeric", timeZone: "UTC" }) : "Sin fecha";

  const lista = filtrados.filter(pestana.entra).sort((a, b) => (dia(b) ?? "").localeCompare(dia(a) ?? "") || a.clave.localeCompare(b.clave));
  const grupos = new Map<string, Documento[]>();
  for (const d of lista) {
    const k = agrupar ? grupoDe(agrupar, d) : "";
    grupos.set(k, [...(grupos.get(k) ?? []), d]);
  }
  const claves = [...grupos.keys()].sort((a, b) => (agrupar === "mes" ? b.localeCompare(a) : a.localeCompare(b, "es")));
  const max = limite(sp);
  // Se muestran los primeros `max` documentos; la cantidad y la suma de cada grupo son las de todo lo filtrado.
  const enPantalla = new Set(claves.flatMap((k) => grupos.get(k)!).slice(0, max));
  const bloques = claves.flatMap((k) => {
    const todos = grupos.get(k)!;
    const visibles = todos.filter((d) => enPantalla.has(d));
    const titulo = agrupar === "mes" ? nombreMes(k) : agrupar === "soluflex" ? k.split("|")[1] : k;
    return visibles.length ? [{ titulo, cuantos: todos.length, suma: todos.reduce((a, d) => a + d.total, 0), documentos: visibles }] : [];
  });

  const opciones = (pares: [string, string][]) =>
    [...new Map(pares)].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "es"));
  const empresas = opciones(documentos.map((d) => [String(d.empresaId), d.empresa]));
  const revisado = empresas.flatMap((e) => (corte.has(Number(e.value)) ? [`${e.label} ${fecha(corte.get(Number(e.value))!).slice(0, 5)}`] : []));

  return (
    <>
      <TopBar title="Registro" right={<UserMenu id={sesion.userId} nombre={sesion.nombre} rol={sesion.rol} />} />
      <main className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pb-20 pt-3">
        <Tabs
          param="ver"
          current={pestana.value}
          porFila={2}
          options={PESTANAS.map((p) => ({ value: p.value, label: p.label, cuenta: p.value === "todo" ? undefined : filtrados.filter(p.entra).length }))}
        />
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <SearchBox placeholder="Proveedor, RUC, N° u obra" />
          <FiltrosHoja
            secciones={[
              { tipo: "fecha", param: "fecha", titulo: "Período" },
              {
                tipo: "opciones",
                param: "por",
                titulo: "El período cuenta por la fecha",
                def: "comprobante",
                opciones: [
                  { value: "comprobante", label: "Del comprobante" },
                  { value: "pago", label: "Del pago" },
                  { value: "orden", label: "De la orden" },
                ],
              },
              {
                tipo: "opciones",
                param: "soluflex",
                titulo: "Soluflex",
                opciones: [
                  { value: "*", label: "Todo" },
                  { value: "antes", label: "Ya estaba" },
                  ...[...new Set(documentos.flatMap((d) => (d.subidoEl ? [d.subidoEl] : [])))]
                    .sort()
                    .map((f) => ({ value: f, label: `Subido el ${diaMes(f)}` })),
                  { value: "falta", label: "No está" },
                  { value: "dudoso", label: "Por confirmar" },
                ],
              },
              {
                tipo: "opciones",
                param: "tipo",
                titulo: "Comprobante",
                opciones: [
                  { value: "*", label: "Todos" },
                  ...["FACTURA", "RXH", "BOLETA", "RECIBO_SIMPLE", "OTRO", SIN_COMPROBANTE]
                    .filter((t) => documentos.some((d) => d.tipo === t))
                    .map((t) => ({ value: t, label: nombreTipo(t) })),
                ],
              },
              { tipo: "opciones", param: "empresa", titulo: "Empresa", opciones: [{ value: "*", label: "Todas" }, ...empresas] },
              {
                tipo: "lista",
                param: "obra",
                titulo: "Obra (presupuesto)",
                opciones: opciones(documentos.flatMap((d) => d.ordenes.map((o) => [String(o.obra_id), o.obra] as [string, string]))),
              },
              {
                tipo: "opciones",
                param: "rubro",
                titulo: "Rubro",
                opciones: [{ value: "*", label: "Todos" }, ...Object.entries(RUBROS).map(([value, label]) => ({ value, label }))],
              },
              {
                tipo: "opciones",
                param: "requerimiento",
                titulo: "Presupuesto",
                opciones: [
                  { value: "*", label: "Todo" },
                  { value: "regular", label: "Regular" },
                  { value: "adicional", label: "Adicional" },
                ],
              },
              { tipo: "lista", param: "proveedor", titulo: "Proveedor", opciones: opciones(documentos.map((d) => [d.ruc, d.proveedor])) },
              {
                tipo: "opciones",
                param: "pago",
                titulo: "Pago",
                opciones: [
                  { value: "*", label: "Todos" },
                  { value: "pagado", label: "Pagado" },
                  { value: "pendiente", label: "Por pagar" },
                ],
              },
              {
                tipo: "opciones",
                param: "observacion",
                titulo: "Problemas",
                opciones: [
                  { value: "*", label: "Todos" },
                  { value: "sin", label: "Sin observación" },
                  { value: "con", label: "Con observación" },
                ],
              },
              {
                tipo: "opciones",
                param: "origen",
                titulo: "Origen",
                def: "sistema",
                opciones: [
                  { value: "sistema", label: "Por el sistema" },
                  { value: "excel", label: "Del Excel" },
                  { value: "todos", label: "Todos" },
                ],
              },
              {
                tipo: "opciones",
                param: "agrupar",
                titulo: "Separar por",
                def: agrupaDef,
                opciones: [
                  { value: "nada", label: "Nada" },
                  { value: "soluflex", label: "Soluflex" },
                  { value: "obra", label: "Obra" },
                  { value: "tipo", label: "Comprobante" },
                  { value: "rubro", label: "Rubro" },
                  { value: "proveedor", label: "Proveedor" },
                  { value: "empresa", label: "Empresa" },
                  { value: "mes", label: "Mes" },
                ],
              },
            ]}
          />
        </div>
        <p className="num flex justify-between gap-3 px-1 text-[15px] text-ink-2" role="status" aria-label="Resumen">
          <span>
            {lista.length} {lista.length === 1 ? "documento" : "documentos"}
          </span>
          <span className="font-semibold">{soles(lista.reduce((a, d) => a + d.total, 0))}</span>
        </p>
        {revisado.length > 0 && <p className="num px-1 text-sm text-ink-3">Soluflex visto: {revisado.join(" · ")}</p>}
        <ListaRegistro bloques={bloques} />
        <VerMas visibles={Math.min(lista.length, max)} limite={max} />
      </main>
    </>
  );
}
