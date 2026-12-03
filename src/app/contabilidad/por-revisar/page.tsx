import type { Metadata } from "next";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { limite } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { ListaAlertas, type Alerta } from "./lista";

export const metadata: Metadata = { title: "Por revisar" };

type Orden = { obra_id: number; obra: string; numero: string; tipo: string };

/** Facturas ya pagadas (en todo o en parte) a las que un cambio de detracción afecta: no se tocan, se revisan. */
export default async function PorRevisarPage({ searchParams }: PageProps<"/contabilidad/por-revisar">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = sp.estado === "revisadas" ? "revisadas" : "pendientes";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const supabase = await createClient();
  const filas = await todas((a, b) =>
    supabase.from("v_detraccion_alertas").select("*").order("created_at", { ascending: false }).order("id", { ascending: false }).range(a, b),
  );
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
  const max = limite(sp);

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
          ]}
        />
        <SearchBox placeholder="Proveedor, RUC o N°" />
        <ListaAlertas alertas={lista.slice(0, max)} />
        <VerMas visibles={Math.min(lista.length, max)} limite={max} />
      </main>
    </>
  );
}
