import type { Metadata } from "next";
import { SearchBox, Tabs } from "@/components/list-controls";
import { TopBar, UserMenu } from "@/components/shell";
import { TODOS } from "@/lib/filtros";
import { matches } from "@/lib/format";
import { todas } from "@/lib/paginar";
import type { EstadoConstancia } from "@/lib/retencion";
import { urlPublica } from "@/lib/supabase/config";
import { createClient, requireSesion } from "@/lib/supabase/server";
import { ListaConstancias, type FichaConstancia } from "./lista";

export const metadata: Metadata = { title: "Suspensiones" };

const ESTADOS = [
  { value: "POR_APROBAR", label: "Por aprobar" },
  { value: "APROBADA", label: "Aprobadas" },
  { value: "RECHAZADA", label: "Rechazadas" },
  { value: TODOS, label: "Todas" },
];

/**
 * Las constancias de suspensión de 4ta: Contabilidad abre el PDF y aprueba o rechaza con su motivo. De cada año vale la
 * última cargada; las anteriores quedan en «Todas» como reemplazadas.
 */
export default async function SuspensionesPage({ searchParams }: PageProps<"/contabilidad/suspensiones">) {
  const sesion = await requireSesion(["CONTABILIDAD"]);
  const sp = await searchParams;
  const estado = typeof sp.estado === "string" ? sp.estado : "POR_APROBAR";
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const supabase = await createClient();
  const [constancias, espera] = await Promise.all([
    todas((a, b) =>
      supabase
        .from("constancias_4ta")
        .select("id, proveedor_id, fecha, path, numero_operacion, estado, motivo, created_at, resuelta_at, proveedor:proveedores(razon_social, ruc_o_cod)")
        .order("id", { ascending: false })
        .range(a, b),
    ),
    todas((a, b) =>
      supabase
        .from("v_recibos_en_espera_4ta")
        .select("constancia_id, comprobante_id, serie, numero, total, obra_id, numero_oc")
        .order("comprobante_id")
        .order("numero_oc")
        .range(a, b),
    ),
  ]);

  // Vienen de la más nueva a la más antigua: la primera de cada proveedor y año es la que vale.
  const vistas = new Set<string>();
  const todasLas = constancias.map((c) => {
    const clave = `${c.proveedor_id}-${c.fecha.slice(0, 4)}`;
    const vigente = !vistas.has(clave);
    vistas.add(clave);
    return { ...c, vigente };
  });
  const porAprobar = todasLas.filter((c) => c.vigente && c.estado === "POR_APROBAR").length;
  const filtradas = todasLas
    .filter((c) => estado === TODOS || (c.vigente && c.estado === estado))
    .filter((c) => !q || matches(`${c.proveedor?.razon_social} ${c.proveedor?.ruc_o_cod}`, q));
  // Las que esperan, primero la más antigua.
  if (estado === "POR_APROBAR") filtradas.reverse();

  const { data: firmadas } = filtradas.length
    ? await supabase.storage.from("documentos").createSignedUrls(
        filtradas.map((c) => c.path),
        3600,
      )
    : { data: [] };
  const url = new Map((firmadas ?? []).map((f) => [f.path, f.signedUrl ? urlPublica(f.signedUrl) : null]));
  const obraIds = [...new Set(espera.map((e) => e.obra_id!))];
  const obras = obraIds.length ? ((await supabase.from("obras").select("id, nombre").in("id", obraIds)).data ?? []) : [];
  const obra = new Map(obras.map((o) => [o.id, o.nombre]));

  const fichas: FichaConstancia[] = filtradas.map((c) => ({
    id: c.id,
    proveedor: c.proveedor?.razon_social ?? "",
    ruc: c.proveedor?.ruc_o_cod ?? "",
    fecha: c.fecha,
    numeroOperacion: c.numero_operacion,
    estado: c.estado as EstadoConstancia,
    reemplazada: !c.vigente,
    motivo: c.motivo,
    cargada: c.created_at,
    resuelta: c.resuelta_at,
    url: url.get(c.path) ?? null,
    esperan: c.vigente
      ? espera
          .filter((e) => e.constancia_id === c.id)
          .map((e) => ({
            obraId: e.obra_id!,
            numeroOc: e.numero_oc!,
            obra: obra.get(e.obra_id!) ?? "",
            recibo: `${e.serie}-${e.numero}`,
            total: Number(e.total),
          }))
      : [],
  }));

  return (
    <>
      <TopBar title="Suspensiones" right={<UserMenu id={sesion.userId} nombre={sesion.nombre} rol={sesion.rol} />} />
      <main className="mx-auto flex max-w-2xl flex-col gap-3 px-4 pt-3">
        <Tabs param="estado" current={estado} options={ESTADOS.map((e) => ({ ...e, cuenta: e.value === "POR_APROBAR" ? porAprobar : undefined }))} />
        <SearchBox placeholder="Proveedor o RUC" />
        <ListaConstancias constancias={fichas} />
      </main>
    </>
  );
}
