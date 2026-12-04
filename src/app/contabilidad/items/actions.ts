"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { leerPlantilla, revisarPlantilla, type Revision } from "@/lib/plantilla-items";
import { enviarAvisosPendientes } from "@/lib/push";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { cargarItems } from "./datos";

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

/** Lee la plantilla cargada y dice qué cambiaría; no guarda nada. */
export async function revisarArchivo(form: FormData): Promise<{ ok: true; revision: Revision } | { ok: false; error: string }> {
  const supabase = await db();
  const archivo = form.get("archivo");
  if (!(archivo instanceof File) || archivo.size === 0) return { ok: false, error: "Elige el archivo" };
  if (archivo.size > 2_000_000) return { ok: false, error: "El archivo pesa demasiado para ser la plantilla" };
  try {
    const filas = leerPlantilla(new Uint8Array(await archivo.arrayBuffer()));
    const { items, enUso } = await cargarItems(supabase);
    return { ok: true, revision: revisarPlantilla(filas, items, enUso) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "No se pudo leer el archivo" };
  }
}

const Lote = z.object({
  filas: z
    .array(z.object({ id: z.number().int().positive(), lleva: Detraccion.lleva, codigo: Detraccion.codigo, pct: Detraccion.porcentaje }))
    .min(1, "No hay cambios")
    .max(5000),
  confirmado: Detraccion.confirmado,
});

/** Cada ítem con su detracción, todos a la vez o ninguno. */
export async function cargarDetraccion(input: z.input<typeof Lote>): Promise<Resultado> {
  const p = Lote.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  const supabase = await db();
  const { error } = await supabase.rpc("definir_detraccion_lote", { p_filas: p.data.filas, p_confirmado: p.data.confirmado });
  return listo(error);
}
