"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { enviarAvisosPendientes } from "@/lib/push";
import { createClient, requireSesion } from "@/lib/supabase/server";

/** `confirmar`: las facturas que el cambio anularía o modificaría; se guarda recién al repetirlo con esa lista. */
type Resultado = { ok: true } | { ok: false; error: string; confirmar?: string };

// Las reglas están en la base (aprobar_item, definir_detraccion, poner_cuenta_items); aquí solo se valida la forma.
const Detraccion = {
  confirmado: z.string().max(100_000).optional(),
  lleva: z.boolean(),
  codigo: z.string().regex(/^\d{3}$/).nullable(),
  porcentaje: z.number().gt(0).lt(100).nullable(),
};
const Ids = z.array(z.number().int().positive()).min(1, "Selecciona los ítems").max(5000);
const Cuenta = z.string().trim().min(1, "Elige la cuenta contable").max(20);

async function db() {
  await requireSesion(["CONTABILIDAD"]);
  return createClient();
}

function listo(error: { message: string; code?: string; details?: string } | null): Resultado {
  if (error) return { ok: false, error: error.message, ...(error.code === "DT001" ? { confirmar: error.details } : {}) };
  after(enviarAvisosPendientes);
  revalidatePath("/contabilidad", "layout");
  revalidatePath("/gerencia/items");
  revalidatePath("/logistica", "layout");
  return { ok: true };
}

const Aprobacion = z.object({ id: z.number().int().positive(), cuenta: Cuenta, ...Detraccion });

/** Contabilidad aprueba un ítem pedido, con su cuenta y su detracción: recién ahí entra al catálogo. */
export async function aprobarItem(input: z.input<typeof Aprobacion>): Promise<Resultado> {
  const p = Aprobacion.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  const supabase = await db();
  const { error } = await supabase.rpc("aprobar_item", {
    p_id: p.data.id,
    p_cuenta: p.data.cuenta,
    p_lleva: p.data.lleva,
    p_codigo: p.data.codigo ?? undefined,
    p_porcentaje: p.data.porcentaje ?? undefined,
    p_confirmado: p.data.confirmado,
  });
  return listo(error);
}

export async function rechazarItem(id: number, motivo: string): Promise<Resultado> {
  if (!Number.isInteger(id) || !motivo.trim()) return { ok: false, error: "Escribe el motivo del rechazo" };
  const supabase = await db();
  const { error } = await supabase.rpc("rechazar_item", { p_id: id, p_motivo: motivo.slice(0, 500) });
  return listo(error);
}

const Definicion = z.object({ ids: Ids, ...Detraccion });

/** La misma detracción (o ninguna) para uno o varios ítems del catálogo. */
export async function definirDetraccion(input: z.input<typeof Definicion>): Promise<Resultado> {
  const p = Definicion.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  const supabase = await db();
  const { error } = await supabase.rpc("definir_detraccion", {
    p_item_ids: p.data.ids,
    p_lleva: p.data.lleva,
    p_codigo: p.data.codigo ?? undefined,
    p_porcentaje: p.data.porcentaje ?? undefined,
    p_confirmado: p.data.confirmado,
  });
  return listo(error);
}

const CuentaDeItems = z.object({ ids: Ids, cuenta: Cuenta });

export async function ponerCuenta(input: z.input<typeof CuentaDeItems>): Promise<Resultado> {
  const p = CuentaDeItems.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  const supabase = await db();
  const { error } = await supabase.rpc("poner_cuenta_items", { p_item_ids: p.data.ids, p_cuenta: p.data.cuenta });
  return listo(error);
}
