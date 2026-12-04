import "server-only";
import { todas } from "@/lib/paginar";
import type { AvisoRetencion } from "@/lib/retencion";
import { createClient } from "@/lib/supabase/server";

/** Los recibos de una orden cuya retención de 4ta cambió y aún no se le avisó al proveedor. */
export async function avisosRetencionDe(obraId: number, numero: string): Promise<AvisoRetencion[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("v_retencion_por_avisar")
    .select("comprobante_id, serie, numero, anterior, nueva, neto, constancia_fecha")
    .eq("obra_id", obraId)
    .eq("numero_oc", numero)
    .order("comprobante_id");
  if (error) throw new Error(error.message);
  return data.map((f) => ({
    comprobanteId: f.comprobante_id!,
    recibo: `${f.serie}-${f.numero}`,
    anterior: Number(f.anterior),
    nueva: Number(f.nueva),
    neto: Number(f.neto),
    constanciaFecha: f.constancia_fecha,
  }));
}

/** Las órdenes con un aviso de retención pendiente («obra-número»). */
export async function ordenesPorAvisar() {
  const supabase = await createClient();
  const filas = await todas((a, b) =>
    supabase.from("v_retencion_por_avisar").select("obra_id, numero_oc").order("comprobante_id").order("numero_oc").range(a, b),
  );
  return new Set(filas.map((f) => `${f.obra_id}-${f.numero_oc}`));
}

/** Las órdenes que no se pueden pagar por su 4ta («obra-número»): suspensión sin aprobar o retención sin avisar. */
export async function ordenesDetenidas4ta() {
  const supabase = await createClient();
  const [espera, porAvisar] = await Promise.all([
    todas((a, b) => supabase.from("v_recibos_en_espera_4ta").select("obra_id, numero_oc, estado").order("comprobante_id").order("numero_oc").range(a, b)),
    ordenesPorAvisar(),
  ]);
  const suspension = new Map<string, string>();
  for (const f of espera) {
    const k = `${f.obra_id}-${f.numero_oc}`;
    // Con varios recibos, manda la rechazada.
    if (f.estado === "RECHAZADA" || !suspension.has(k)) suspension.set(k, f.estado!);
  }
  return { suspension, porAvisar };
}
