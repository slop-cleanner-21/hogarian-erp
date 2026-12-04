import { detraccionDe, porDefinir } from "@/lib/detraccion";
import { filtro } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import { claveSugerencia, sugerirDetraccion } from "@/lib/sugerencia-detraccion";
import type { createClient } from "@/lib/supabase/server";
import type { CodigosEnUso } from "./campos";
import type { FichaItem } from "./catalogo";

// El catálogo como lo ven la pantalla y la plantilla de Excel.

export async function cargarItems(supabase: Awaited<ReturnType<typeof createClient>>) {
  const filas = await todas((a, b) =>
    supabase
      .from("items")
      .select("id, descripcion, unidad, rubro, cuenta_contable, lleva_detraccion, detraccion_codigo, detraccion_pct")
      .order("descripcion")
      .order("id")
      .range(a, b),
  );
  const enUso: CodigosEnUso = {};
  for (const f of filas) {
    if (f.detraccion_codigo) enUso[f.detraccion_codigo] = { pct: Number(f.detraccion_pct), items: (enUso[f.detraccion_codigo]?.items ?? 0) + 1 };
  }
  const items: FichaItem[] = filas.map((i) => {
    const detraccion = detraccionDe(i);
    return {
      id: i.id,
      descripcion: i.descripcion,
      unidad: i.unidad,
      rubro: i.rubro,
      cuenta: i.cuenta_contable,
      detraccion,
      sugerida: porDefinir(detraccion) ? sugerirDetraccion(i, enUso) : null,
    };
  });
  return { items, enUso };
}

/** Los filtros de «Sin definir» y «Todos», los de la URL. */
export function filtrarItems(items: FichaItem[], sp: Record<string, string | string[] | undefined>) {
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const rubro = filtro(sp, "rubro");
  const cuenta = filtro(sp, "cuenta");
  const sugerido = filtro(sp, "sugerido");
  return items
    .filter((i) => sp.estado !== "definir" || porDefinir(i.detraccion))
    .filter((i) => !rubro || i.rubro === rubro)
    .filter((i) => !cuenta || (cuenta === "sin") === !i.cuenta)
    .filter((i) => !sugerido || (porDefinir(i.detraccion) && claveSugerencia(i.sugerida) === sugerido))
    .filter((i) => !q || matches(i.descripcion, q));
}
