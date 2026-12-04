import type { Metadata } from "next";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { limite } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { ListaAlertas, type Alerta } from "./lista";
import { ListaMezcladas, type Mezclada } from "./mezcladas";

export const metadata: Metadata = { title: "Por revisar" };

type Orden = { obra_id: number; obra: string; numero: string; tipo: string };

/** Facturas ya pagadas (en todo o en parte) a las que un cambio de detracción afecta (no se tocan, se revisan) y las órdenes que
 *  juntan ítems con distinta detracción. */
export default async function PorRevisarPage({ searchParams }: PageProps<"/contabilidad/por-revisar">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = sp.estado === "revisadas" || sp.estado === "mezcladas" ? sp.estado : "pendientes";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const supabase = await createClient();
  const [filas, mezclas] = await Promise.all([
    todas((a, b) =>
      supabase.from("v_detraccion_alertas").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }).range(a, b),
    ),
    // Primero las que pueden llevar detracción; entre ellas, las hechas en la app y las que faltan pagar.
    todas((a, b) => supabase.from("v_ordenes_mezcladas").select("*").order("solo_recibo").order("historico").order("abierta", { ascending: false }).order("obra_id").order("numero").range(a, b)),
  ]);
  const alertas: Alerta[] = filas.map((f) => ({
    id: f.id!,
    proveedor: f.proveedor ?? "",
    ruc: f.ruc ?? "",
    factura: `${f.serie}-${f.numero}`,
    emision: f.fecha_emision!,
    total: Number(f.total),
    registrada: Number(f.registrada),
    corresponde: Number(f.corresponde),
    mezclada: f.motivo === "MEZCLADA",
    observacion: f.observacion,
    revisada: f.revisada_at,
    ordenes: ((f.ordenes ?? []) as Orden[]).map((o) => ({ obraId: o.obra_id, obra: o.obra, numero: o.numero, tipo: o.tipo })),
  }));
  const filtradas = alertas.filter((a) => !q || matches(`${a.proveedor} ${a.ruc} ${a.factura} ${a.ordenes.map((o) => `${o.numero} ${o.obra}`).join(" ")}`, q));
  const pendientes = filtradas.filter((a) => !a.revisada);
  const lista = estado === "pendientes" ? pendientes : filtradas.filter((a) => a.revisada);
  const mezcladas = (mezclas as unknown as Mezclada[]).filter(
    (o) => !q || matches(`${o.proveedor} ${o.ruc} ${o.numero} ${o.obra} ${o.comprobantes.map((c) => `${c.serie}-${c.numero}`).join(" ")} ${o.grupos.flatMap((g) => g.items).join(" ")}`, q),
  );
  const max = limite(sp);
  const cuantas = estado === "mezcladas" ? mezcladas.length : lista.length;

  return (
    <>
      <TopBar title="Por revisar" right={<UserMenu id={sesion.userId} nombre={sesion.nombre} rol={sesion.rol} />} />
      <main className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pt-3">
        <Tabs
          param="estado"
          current={estado}
          options={[
            { value: "pendientes", label: "Pendientes", cuenta: pendientes.length },
            { value: "revisadas", label: "Revisadas" },
            { value: "mezcladas", label: "Mezcladas", cuenta: mezcladas.length },
          ]}
        />
        <SearchBox placeholder="Proveedor, RUC o N°" />
        {estado === "mezcladas" ? <ListaMezcladas ordenes={mezcladas.slice(0, max)} /> : <ListaAlertas alertas={lista.slice(0, max)} />}
        <VerMas visibles={Math.min(cuantas, max)} limite={max} />
      </main>
    </>
  );
}
