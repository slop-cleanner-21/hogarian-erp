"use server";

import { revalidatePath } from "next/cache";
import { createClient, requireSesion } from "@/lib/supabase/server";

/** Contabilidad anota qué se hizo con una factura ya pagada a la que le cambió la detracción. */
export async function revisarAlerta(id: number, observacion: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!Number.isInteger(id) || !observacion.trim()) return { ok: false, error: "Escribe la observación" };
  await requireSesion(["CONTABILIDAD"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("revisar_alerta_detraccion", { p_id: id, p_observacion: observacion.slice(0, 500) });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/contabilidad/por-revisar");
  return { ok: true };
}
