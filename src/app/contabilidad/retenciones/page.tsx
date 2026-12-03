import type { Metadata } from "next";
import { FiltrosHoja } from "@/components/filtros-hoja";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { desdeFecha, filtro, limite, TODOS } from "@/lib/filtros";
import { matches, soles } from "@/lib/format";
import { todas } from "@/lib/paginar";
import type { CausaAlerta } from "@/lib/retencion";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { ListaRetenciones, type FichaRetencion } from "./lista";

export const metadata: Metadata = { title: "Retenciones" };

const ESTADOS: { value: string; label: string; entra: (r: FichaRetencion) => boolean }[] = [
  // Los históricos ya pagados no estorban: están en su pestaña.
  { value: TODOS, label: "Todos", entra: (r) => !(r.historico && r.pagado) },
  { value: "ALERTA", label: "En alerta", entra: (r) => r.alerta },
  { value: "POR_PAGAR", label: "Por pagar", entra: (r) => !r.pagado },
  { value: "PAGADOS", label: "Pagados", entra: (r) => r.pagado && !r.historico },
  { value: "HISTORICOS", label: "Históricos", entra: (r) => r.pagado && r.historico },
];

type Orden = { obra_id: number; obra: string; numero: string; tipo: string };

/**
 * Los recibos por honorarios y su retención de 4ta. En alerta, los de más de S/ 1,500 que van sin ella sin una suspensión
 * aprobada que cubra el día del pago (v_recibos_retencion).
 */
export default async function RetencionesPage({ searchParams }: PageProps<"/contabilidad/retenciones">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = ESTADOS.find((e) => e.value === sp.estado) ?? ESTADOS[0];
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const obra = filtro(sp, "obra");
  const proveedor = filtro(sp, "proveedor");
  const rango = desdeFecha(filtro(sp, "fecha"));
  const supabase = await createClient();
  const filas = await todas((a, b) =>
    supabase.from("v_recibos_retencion").select("*").order("fecha_emision", { ascending: false }).order("comprobante_id", { ascending: false }).range(a, b),
  );
  const recibos: FichaRetencion[] = filas.map((f) => ({
    id: f.comprobante_id!,
    proveedor: f.proveedor ?? "",
    ruc: f.ruc ?? "",
    recibo: `${f.serie}-${f.numero}`,
    emision: f.fecha_emision!,
    total: Number(f.total),
    retencion: Number(f.retencion),
    historico: !!f.historico,
    pagado: !!f.pagado,
    fechaPago: f.fecha_pago,
    alerta: !!f.alerta,
    causa: f.causa as CausaAlerta | null,
    constanciaFecha: f.constancia_fecha,
    constanciaMotivo: f.constancia_motivo,
    porAvisar: !!f.por_avisar,
    observacion: f.observacion,
    ordenes: ((f.ordenes ?? []) as Orden[]).map((o) => ({ obraId: o.obra_id, obra: o.obra, numero: o.numero, tipo: o.tipo })),
  }));

  const opciones = (pares: [string, string][]) =>
    [...new Map(pares)].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, "es"));
  const obras = opciones(recibos.flatMap((r) => r.ordenes.map((o) => [String(o.obraId), o.obra] as [string, string])));
  const proveedores = opciones(recibos.map((r) => [r.ruc, r.proveedor]));

  const filtrados = recibos
    .filter((r) => !obra || r.ordenes.some((o) => String(o.obraId) === obra))
    .filter((r) => !proveedor || r.ruc === proveedor)
    .filter((r) => !rango || (r.emision >= rango[0] && r.emision < rango[1]))
    .filter((r) => !q || matches(`${r.proveedor} ${r.ruc} ${r.recibo} ${r.ordenes.map((o) => o.numero).join(" ")}`, q));
  const lista = filtrados.filter(estado.entra);
  const max = limite(sp);
  const retenido = lista.reduce((a, r) => a + r.retencion, 0);

  return (
    <>
      <TopBar title="Retenciones" right={<UserMenu id={sesion.userId} nombre={sesion.nombre} rol={sesion.rol} />} />
      <main className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pt-3">
        <Tabs
          param="estado"
          current={estado.value}
          porFila={3}
          options={ESTADOS.map((e) => ({ value: e.value, label: e.label, cuenta: e.value === "ALERTA" ? filtrados.filter(e.entra).length : undefined }))}
        />
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <SearchBox placeholder="Proveedor, RUC o N°" />
          <FiltrosHoja
            secciones={[
              { tipo: "lista", param: "obra", titulo: "Obra", opciones: obras },
              { tipo: "lista", param: "proveedor", titulo: "Proveedor", opciones: proveedores },
              { tipo: "fecha", param: "fecha", titulo: "Fecha del recibo" },
            ]}
          />
        </div>
        <p className="num flex justify-between gap-3 px-1 text-[15px] text-ink-2" role="status" aria-label="Resumen">
          <span>
            {lista.length} {lista.length === 1 ? "recibo" : "recibos"}
          </span>
          <span>Retenido {soles(retenido)}</span>
        </p>
        <ListaRetenciones recibos={lista.slice(0, max)} />
        <VerMas visibles={Math.min(lista.length, max)} limite={max} />
      </main>
    </>
  );
}
