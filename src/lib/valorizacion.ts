import { todas } from "./paginar";
import { createClient } from "./supabase/server";

/** «obra-número» → N° de valorización, de las OS que lo tienen (son pocas: se traen aparte de las vistas de las listas). */
export async function valorizaciones(): Promise<Map<string, number>> {
  const supabase = await createClient();
  const filas = await todas((a, b) =>
    supabase.from("ordenes_compra").select("obra_id, numero, valorizacion_numero").not("valorizacion_numero", "is", null).order("obra_id").order("numero").range(a, b),
  );
  return new Map(filas.map((f) => [`${f.obra_id}-${f.numero}`, f.valorizacion_numero!]));
}
