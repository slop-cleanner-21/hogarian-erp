"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient, requireSesion } from "@/lib/supabase/server";

// La regla está en la base (observar_retencion); aquí solo se valida la forma.
const Observacion = z.object({ comprobanteId: z.number().int().positive(), texto: z.string().trim().max(500) });

/** Contabilidad anota (o quita, si queda vacía) la observación de un recibo pagado o en alerta. */
export async function guardarObservacion(input: z.input<typeof Observacion>): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = Observacion.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  await requireSesion(["CONTABILIDAD"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("observar_retencion", { p_comprobante_id: p.data.comprobanteId, p_observacion: p.data.texto });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/contabilidad/retenciones");
  return { ok: true };
}
