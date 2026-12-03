import type { Metadata } from "next";
import { FiltrosHoja } from "@/components/filtros-hoja";
import { SearchBox, Tabs, VerMas } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { detraccionDe, porDefinir } from "@/lib/detraccion";
import { filtro, limite } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { createClient, requireSesion } from "@/lib/supabase/server";
import type { CodigosEnUso } from "./campos";
import { Catalogo, type FichaItem } from "./catalogo";
import { ListaPedidos, type Pedido } from "./pedidos";

export const metadata: Metadata = { title: "Ítems" };

const ROL_PIDE: Record<string, string> = { LOGISTICA: "Logística", GERENCIA: "Gerencia", ADMIN: "Admin" };

/** Contabilidad aprueba los ítems pedidos y define, para todas las obras, la detracción y la cuenta de cada uno. */
export default async function ItemsContabilidadPage({ searchParams }: PageProps<"/contabilidad/items">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = sp.estado === "definir" || sp.estado === "todos" ? sp.estado : "aprobar";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const rubro = filtro(sp, "rubro");
  const cuenta = filtro(sp, "cuenta");
  const supabase = await createClient();
  const [filas, { data: solicitudes, error }, cuentas] = await Promise.all([
    todas((a, b) =>
      supabase
        .from("items")
        .select("id, descripcion, unidad, rubro, cuenta_contable, lleva_detraccion, detraccion_codigo, detraccion_pct")
        .order("descripcion")
        .order("id")
        .range(a, b),
    ),
    supabase.from("item_solicitudes").select("*").eq("estado", "POR_APROBAR").order("pedido_at").order("id"),
    // Los ítems van a una cuenta de clase 9.
    todas((a, b) => supabase.from("cuentas_contables").select("codigo, denominacion").like("codigo", "9%").order("codigo").range(a, b)),
  ]);
  if (error) throw new Error(error.message);
  const personas = [...new Set(solicitudes.map((s) => s.pedido_por).filter((u): u is string => !!u))];
  const { data: perfiles } = personas.length ? await supabase.from("perfiles").select("user_id, nombre").in("user_id", personas) : { data: [] };
  const nombreDe = new Map((perfiles ?? []).map((p) => [p.user_id, p.nombre]));

  const items: FichaItem[] = filas.map((i) => ({
    id: i.id,
    descripcion: i.descripcion,
    unidad: i.unidad,
    rubro: i.rubro,
    cuenta: i.cuenta_contable,
    detraccion: detraccionDe(i),
  }));
  const enUso: CodigosEnUso = {};
  for (const i of items) {
    const { codigo, pct } = i.detraccion;
    if (codigo) enUso[codigo] = { pct: pct!, items: (enUso[codigo]?.items ?? 0) + 1 };
  }
  const sinDefinir = items.filter((i) => porDefinir(i.detraccion));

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
    }));
  const lista = (estado === "definir" ? sinDefinir : items)
    .filter((i) => !rubro || i.rubro === rubro)
    .filter((i) => !cuenta || (cuenta === "sin") === !i.cuenta)
    .filter((i) => !q || matches(i.descripcion, q));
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
            <Catalogo
              items={lista.slice(0, max)}
              filtrados={lista.map((i) => i.id)}
              nombres={Object.fromEntries(items.map((i) => [i.id, i.descripcion]))}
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
