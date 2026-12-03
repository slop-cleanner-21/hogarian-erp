"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { enviarAvisosPendientes } from "@/lib/push";
import { createClient, requireSesion } from "@/lib/supabase/server";

// La regla está en la base (resolver_suspension_4ta); aquí solo se valida la forma.
const Resolucion = z.object({
  id: z.number().int().positive(),
  aprobar: z.boolean(),
  motivo: z.string().trim().max(500).nullable(),
});

/** Contabilidad aprueba la constancia de suspensión de 4ta o la rechaza con su motivo. */
export async function resolverSuspension(input: z.input<typeof Resolucion>): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = Resolucion.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  if (!p.data.aprobar && !p.data.motivo) return { ok: false, error: "Indica por qué se rechaza" };
  await requireSesion(["CONTABILIDAD"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("resolver_suspension_4ta", {
    p_id: p.data.id,
    p_aprobar: p.data.aprobar,
    p_motivo: p.data.motivo ?? undefined,
  });
  if (error) return { ok: false, error: error.message };
  after(enviarAvisosPendientes);
  revalidatePath("/contabilidad/suspensiones");
  return { ok: true };
}
