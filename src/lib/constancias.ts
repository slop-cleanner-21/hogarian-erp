import "server-only";
import { todas } from "@/lib/paginar";
import type { Constancia, EstadoConstancia } from "@/lib/retencion";
import { createClient } from "@/lib/supabase/server";

/** Las constancias de suspensión de 4ta de cada proveedor (la última de cada año). Sin `ids`, las de todos. */
export async function constanciasDe(ids?: number[]) {
  const mapa = new Map<number, Constancia[]>();
  if (ids && !ids.length) return mapa;
  const supabase = await createClient();
  const filas = await todas((a, b) => {
    const q = supabase.from("v_constancias_4ta").select("proveedor_id, fecha, path, estado, motivo");
    return (ids ? q.in("proveedor_id", ids) : q).order("id").range(a, b);
  });
  for (const f of filas) {
    const lista = mapa.get(f.proveedor_id!) ?? [];
    lista.push({ fecha: f.fecha!, path: f.path!, estado: f.estado as EstadoConstancia, motivo: f.motivo });
    mapa.set(f.proveedor_id!, lista);
  }
  return mapa;
}
