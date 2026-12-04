import { crearPlantilla } from "@/lib/plantilla-items";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { cargarItems, filtrarItems } from "../datos";

/** La plantilla de detracción en Excel, con los ítems que se ven en la pantalla (sus mismos filtros). */
export async function GET(req: Request) {
  await requireSesion(["CONTABILIDAD"]);
  const { items, enUso } = await cargarItems(await createClient());
  const lista = filtrarItems(items, Object.fromEntries(new URL(req.url).searchParams));
  const dia = new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" });
  return new Response(new Uint8Array(crearPlantilla(lista, enUso)), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="detraccion-items-${dia}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
