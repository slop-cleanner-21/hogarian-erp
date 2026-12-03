import { todas } from "./paginar";
import { createClient } from "./supabase/server";

/** «obra-número» de las órdenes con una factura cuya detracción cambió y Logística debe revisar (son pocas). */
export async function ordenesPorRevisar(): Promise<Set<string>> {
  const supabase = await createClient();
  const pendientes = await todas((a, b) => supabase.from("detraccion_revisiones").select("comprobante_id").order("comprobante_id").range(a, b));
  if (!pendientes.length) return new Set();
  const lineas = await todas((a, b) =>
    supabase
      .from("oc_items")
      .select("obra_id, numero_oc")
      .in("comprobante_id", pendientes.map((p) => p.comprobante_id))
      .order("id")
      .range(a, b),
  );
  return new Set(lineas.map((l) => `${l.obra_id}-${l.numero_oc}`));
}
