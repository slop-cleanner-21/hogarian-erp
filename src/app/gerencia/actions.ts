"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import type { Result } from "@/app/logistica/actions";
import { enviarAvisosPendientes } from "@/lib/push";
import { createClient, requireSesion } from "@/lib/supabase/server";

const Pedido = z.object({
  /** Pedido rechazado que se corrige y se reenvía. */
  id: z.number().int().positive().nullable().default(null),
  descripcion: z.string().trim().min(3, "Ingresa la descripción").max(255),
  unidad: z.string().trim().min(1, "Ingresa la unidad").max(20),
  rubro: z.enum(["MATERIAL", "MANO OBRA", "SUBCONTRATO", "LOCACION", "PROYECTO", "FINALIZACION", "OTRO"]),
  tolerancia_pct: z.number().min(0).max(1),
  tipo_material: z.string().nullable(),
});

const pantallasDeItems = () => {
  revalidatePath("/gerencia/items");
  revalidatePath("/logistica/items");
  revalidatePath("/contabilidad/items");
};

/**
 * Gerencia o Logística piden un ítem nuevo (material o servicio): existe recién cuando Contabilidad lo aprueba, con su
 * cuenta y su detracción. La tolerancia de sobreprecio la pone solo Gerencia (la base deja en 0 la de Logística).
 */
export async function pedirItem(input: z.input<typeof Pedido>): Promise<Result> {
  const p = Pedido.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  await requireSesion(["GERENCIA", "LOGISTICA"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("pedir_item", {
    p_descripcion: p.data.descripcion,
    p_unidad: p.data.unidad,
    p_rubro: p.data.rubro,
    p_tolerancia: p.data.tolerancia_pct,
    p_tipo_material: p.data.tipo_material as string,
    p_id: p.data.id as number,
  });
  if (error) return { ok: false, error: error.message };
  after(enviarAvisosPendientes);
  pantallasDeItems();
  return { ok: true, data: undefined };
}

export async function descartarPedidoItem(id: number): Promise<Result> {
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "Pedido inválido" };
  await requireSesion(["GERENCIA", "LOGISTICA"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("descartar_item_solicitud", { p_id: id });
  if (error) return { ok: false, error: error.message };
  pantallasDeItems();
  return { ok: true, data: undefined };
}

const Obra = z.object({
  id: z.number().int().nullable(),
  nombre: z.string().trim().min(3, "Ingresa el nombre de la obra").max(120),
  empresaId: z.number().int().positive("Elige la empresa"),
  direccion: z.string().trim().max(300),
});

/** Gerencia crea o edita una obra (las nuevas nacen con el presupuesto en borrador). */
export async function guardarObra(input: z.input<typeof Obra>): Promise<Result<number>> {
  const p = Obra.safeParse(input);
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  await requireSesion(["GERENCIA"]);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("guardar_obra", {
    p_id: p.data.id as number,
    p_nombre: p.data.nombre,
    p_empresa_id: p.data.empresaId,
    p_direccion: p.data.direccion,
  });
  if (error) return { ok: false, error: error.message };
  after(enviarAvisosPendientes);
  revalidatePath("/gerencia/obras");
  return { ok: true, data: Number(data) };
}

/** Aprueba o rechaza una solicitud de Obras o de RRHH; se avisa a quien la pidió. */
export async function resolverSolicitud(id: number, aprobar: boolean, respuesta: string): Promise<Result> {
  await requireSesion(["GERENCIA"]);
  const supabase = await createClient();
  const { error } = await supabase.rpc("resolver_solicitud", { p_id: id, p_aprobar: aprobar, p_respuesta: respuesta });
  if (error) return { ok: false, error: error.message };
  after(enviarAvisosPendientes);
  revalidatePath("/gerencia/solicitudes");
  return { ok: true, data: undefined };
}
