import type { Metadata } from "next";
import { FiltrosHoja } from "@/components/filtros-hoja";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { porDefinir } from "@/lib/detraccion";
import { limite } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { claveSugerencia, sugerirDetraccion, textoSugerencia } from "@/lib/sugerencia-detraccion";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { Catalogo } from "./catalogo";
import { cargarItems, filtrarItems } from "./datos";
import { ListaPedidos, type Pedido } from "./pedidos";
import { Plantilla } from "./plantilla";

export const metadata: Metadata = { title: "Ítems" };

const ROL_PIDE: Record<string, string> = { LOGISTICA: "Logística", GERENCIA: "Gerencia", ADMIN: "Admin" };

/** Contabilidad aprueba los ítems pedidos y define, para todas las obras, la detracción y la cuenta de cada uno. */
export default async function ItemsContabilidadPage({ searchParams }: PageProps<"/contabilidad/items">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = sp.estado === "definir" || sp.estado === "todos" ? sp.estado : "aprobar";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const supabase = await createClient();
  const [{ items, enUso }, { data: solicitudes, error }, cuentas] = await Promise.all([
    cargarItems(supabase),
    supabase.from("item_solicitudes").select("*").eq("estado", "POR_APROBAR").order("pedido_at").order("id"),
    // Los ítems van a una cuenta de clase 9.
    todas((a, b) => supabase.from("cuentas_contables").select("codigo, denominacion").like("codigo", "9%").order("codigo").range(a, b)),
  ]);
  if (error) throw new Error(error.message);
  const personas = [...new Set(solicitudes.map((s) => s.pedido_por).filter((u): u is string => !!u))];
  const { data: perfiles } = personas.length ? await supabase.from("perfiles").select("user_id, nombre").in("user_id", personas) : { data: [] };
  const nombreDe = new Map((perfiles ?? []).map((p) => [p.user_id, p.nombre]));

  const sinDefinir = items.filter((i) => porDefinir(i.detraccion));
  // Lo sugerido entre los que faltan, para marcarlos por grupo.
  const grupos = new Map(sinDefinir.map((i) => [claveSugerencia(i.sugerida), textoSugerencia(i.sugerida)]));

  const pedidos: Pedido[] = solicitudes
    .filter((s) => !q || matches(s.descripcion, q))
    .map((s) => ({
      id: s.id,
      descripcion: s.descripcion,
      unidad: s.unidad,
      rubro: s.rubro,
      tipo: s.tipo_material,
      tolerancia: Math.round(Number(s.tolerancia_pct) * 10000) / 100,
      pidio: [nombreDe.get(s.pedido_por ?? ""), ROL_PIDE[s.pedido_rol ?? ""]].filter(Boolean).join(" · "),
      fecha: s.pedido_at,
      sugerida: sugerirDetraccion(s, enUso),
    }));
  const lista = filtrarItems(items, sp);
  const max = limite(sp);

  return (
    <>
      <TopBar title="Ítems" right={<UserMenu id={sesion.userId} nombre={sesion.nombre} rol={sesion.rol} />} />
      <main className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pt-3">
        <Tabs
          param="estado"
          current={estado}
          options={[
            { value: "aprobar", label: "Por aprobar", cuenta: solicitudes.length },
            { value: "definir", label: "Sin definir", cuenta: sinDefinir.length },
            { value: "todos", label: "Todos" },
          ]}
        />
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <SearchBox placeholder="Descripción" />
          </div>
          {estado !== "aprobar" && (
            <FiltrosHoja
              secciones={[
                {
                  tipo: "lista",
                  param: "rubro",
                  titulo: "Rubro",
                  opciones: [...new Set(items.map((i) => i.rubro))].sort().map((r) => ({ value: r, label: r })),
                },
                {
                  tipo: "lista",
                  param: "sugerido",
                  titulo: "Sugerencia",
                  opciones: [...grupos].sort(([a], [b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label })),
                },
                {
                  tipo: "lista",
                  param: "cuenta",
                  titulo: "Cuenta contable",
                  opciones: [
                    { value: "sin", label: "Sin cuenta" },
                    { value: "con", label: "Con cuenta" },
                  ],
                },
              ]}
            />
          )}
        </div>
        {estado === "aprobar" ? (
          <ListaPedidos pedidos={pedidos} cuentas={cuentas} catalogo={items} enUso={enUso} />
        ) : (
          <>
            <Plantilla consulta={new URLSearchParams({ estado, ...Object.fromEntries(["q", "rubro", "cuenta", "sugerido"].flatMap((k) => (typeof sp[k] === "string" ? [[k, sp[k]]] : []))) }).toString()} cuantos={lista.length} />
            <Catalogo
              items={lista.slice(0, max)}
              filtrados={lista.map((i) => i.id)}
              nombres={Object.fromEntries(items.map((i) => [i.id, i.descripcion]))}
              sugeridas={Object.fromEntries(items.flatMap((i) => (i.sugerida ? [[i.id, i.sugerida]] : [])))}
              cuentas={cuentas}
              enUso={enUso}
            />
            <VerMas visibles={Math.min(lista.length, max)} limite={max} />
          </>
        )}
      </main>
    </>
  );
}
