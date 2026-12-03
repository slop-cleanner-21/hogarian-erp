"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useOptimistic, useState, useTransition } from "react";
import { Lista, Pila } from "@/components/lista";
import { Button } from "@/components/ui/button";
import { Field, Input, NumberInput } from "@/components/ui/field";
import { SearchSelect, SearchSheet } from "@/components/ui/search-select";
import { Sheet } from "@/components/ui/sheet";
import { SIN_TIPO } from "@/lib/filtros";
import { cn } from "@/lib/format";
import { parecidos } from "@/lib/parecidos";
import type { Item, Rubro } from "@/lib/types";

/** Ítem del catálogo completo o pedido sin aprobar (para avisar de parecidos al pedir uno). */
export type ItemCatalogo = { id: number; descripcion: string; unidad: string | null; rubro: Rubro; porAprobar?: boolean };

/** Ítem pedido a Contabilidad: aún no está en el catálogo. */
export type PedidoItem = {
  id: number;
  descripcion: string;
  unidad: string;
  rubro: Rubro;
  tolerancia_pct: number;
  tipo_material: string | null;
  estado: string;
  motivo_rechazo: string | null;
  pedido_por: string | null;
};
import { descartarPedidoItem, pedirItem } from "@/app/gerencia/actions";
import { detraccionDe, textoDetraccion } from "@/lib/detraccion";
import { actualizarSinContrato, actualizarTipoMaterial } from "../actions";
import { NuevoTipoSheet } from "../nuevo-tipo";
import { Faltan } from "@/components/ui/faltan";

const RUBROS_SERVICIO: Rubro[] = ["MANO OBRA", "SUBCONTRATO", "LOCACION", "PROYECTO", "FINALIZACION", "OTRO"];
type Clase = "mat" | "serv";
const ETIQUETA_TIPO: Record<Clase, string> = { mat: "Tipo de material", serv: "Especialidad" };
const NUEVO_TIPO: Record<Clase, string> = { mat: "Nuevo tipo de material", serv: "Nueva especialidad" };

const opcionesTipo = (tipos: string[]) => [
  ...tipos.map((t) => ({ value: t, label: t })),
  { value: SIN_TIPO, label: "Sin tipo" },
];

export function ItemsList({
  items,
  unidades,
  tipos,
  clase,
  rubroDefault,
  tipoDefault,
  pedir = null,
  clasificar: puedeClasificar = false,
}: {
  items: Item[];
  unidades: string[];
  tipos: string[];
  clase: Clase;
  rubroDefault: Rubro;
  tipoDefault: string | null;
  /** Pedir ítems nuevos y ver los pedidos sin resolver. */
  pedir?: { catalogo: ItemCatalogo[]; pedidos: PedidoItem[]; /** Solo Gerencia pone la tolerancia (Logística: 0). */ tolerancia: boolean; userId: string; admin: boolean } | null;
  /** Logística: cambia el tipo de material (o la especialidad) de un ítem. */
  clasificar?: boolean;
}) {
  const router = useRouter();
  const [nuevo, setNuevo] = useState(false);
  // Pedido rechazado que se está corrigiendo.
  const [corregir, setCorregir] = useState<PedidoItem | null>(null);
  const pedidos = (pedir?.pedidos ?? []).filter((p) => (p.rubro === "MATERIAL") === (clase === "mat"));
  const descartar = (id: number) =>
    startTransition(async () => {
      const res = await descartarPedidoItem(id);
      setError(res.ok ? null : res.error);
      router.refresh();
    });
  const [activo, setActivo] = useState<Item | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const [tiposOpt, setTipoOpt] = useOptimistic(
    new Map<number, string | null>(),
    (prev, [id, t]: [number, string | null]) => new Map(prev).set(id, t),
  );
  const tipoDe = (i: Item) => (tiposOpt.has(i.id) ? tiposOpt.get(i.id)! : i.tipo_material);
  const [sinOpt, setSinOpt] = useOptimistic(
    new Map<number, boolean>(),
    (prev, [id, v]: [number, boolean]) => new Map(prev).set(id, v),
  );
  const sinContrato = (i: Item) => (sinOpt.has(i.id) ? sinOpt.get(i.id)! : i.sin_contrato);
  // Logística: columna «Sin contrato» de los servicios.
  const conContrato = clase === "serv" && puedeClasificar;
  const marcarSinContrato = (item: Item, v: boolean) =>
    startTransition(async () => {
      setSinOpt([item.id, v]);
      const res = await actualizarSinContrato(item.id, v);
      setError(res.ok ? null : res.error);
    });
  // Tipo nuevo pedido desde la hoja de un ítem: al crearse, se le asigna.
  const [nuevoTipo, setNuevoTipo] = useState<{ item: Item; texto: string } | null>(null);

  const clasificar = (v: string, item = activo!) => {
    const tipo = v === SIN_TIPO ? null : v;
    startTransition(async () => {
      setTipoOpt([item.id, tipo]);
      const res = await actualizarTipoMaterial(item.id, tipo);
      setError(res.ok ? null : res.error);
    });
  };

  return (
    <>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {pedidos.length > 0 && (
        <section aria-label="Pedidos a Contabilidad" className="overflow-hidden rounded-panel border border-line bg-surface">
          <h2 className="border-b border-line px-4 py-2 text-sm font-semibold text-ink-2">Pedidos a Contabilidad</h2>
          <ul>
            {pedidos.map((p) => {
              const mio = pedir!.admin || p.pedido_por === pedir!.userId;
              const rechazado = p.estado === "RECHAZADA";
              return (
                <li key={p.id} className="flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-0">
                  <div className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1 leading-snug">{p.descripcion}</span>
                    <span className="shrink-0 text-sm text-ink-3">{p.unidad}</span>
                  </div>
                  <p className={cn("text-sm font-semibold", rechazado ? "text-danger" : "text-warn")}>
                    {rechazado ? `Rechazado: ${p.motivo_rechazo}` : "Por aprobar"}
                  </p>
                  {mio && (
                    <div className="flex gap-2">
                      {rechazado && (
                        <Button variant="secondary" onClick={() => setCorregir(p)}>
                          Corregir
                        </Button>
                      )}
                      <Button variant="secondary" onClick={() => descartar(p.id)}>
                        Descartar
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <Lista
        columnas={conContrato ? "grid-cols-[1fr_auto_3.5rem]" : undefined}
        encabezado={[
          <Pila key="i">{["Descripción", clase === "mat" ? "Tipo de material" : "Rubro y especialidad"]}</Pila>,
          "Unidad",
          ...(conContrato ? [<div key="c" className="text-center">Sin contrato</div>] : []),
        ]}
      >
        {items.map((i) => (
          <li key={i.id} className="flex items-center border-b border-line last:border-0">
            <button
              type="button"
              disabled={!puedeClasificar}
              onClick={() => setActivo(i)}
              className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left active:bg-ink/8 disabled:active:bg-transparent"
            >
              <div className="min-w-0 flex-1">
                <div className="leading-snug">{i.descripcion}</div>
                {clase === "serv" ? (
                  <div className="flex gap-3 text-sm text-ink-3">
                    <span>{i.rubro}</span>
                    {tipoDe(i) && <span>{tipoDe(i)}</span>}
                  </div>
                ) : (
                  tipoDe(i) && <div className="text-sm text-ink-3">{tipoDe(i)}</div>
                )}
                {i.cuenta_contable && <div className="num text-sm text-ink-3">Cuenta {i.cuenta_contable}</div>}
                {i.lleva_detraccion && <div className="num text-sm text-ink-3">{textoDetraccion(detraccionDe(i))}</div>}
              </div>
              <span className="shrink-0 text-sm text-ink-3">{i.unidad}</span>
            </button>
            {clase === "serv" &&
              (puedeClasificar ? (
                <label className="flex w-[4.5rem] shrink-0 cursor-pointer items-center justify-center self-stretch pr-4">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-primary"
                    checked={sinContrato(i)}
                    onChange={(e) => marcarSinContrato(i, e.target.checked)}
                    aria-label={`${i.descripcion}: sin contrato`}
                  />
                </label>
              ) : (
                sinContrato(i) && <span className="shrink-0 pr-4 text-sm text-ink-3">Sin contrato</span>
              ))}
          </li>
        ))}
        {items.length === 0 && <li className="px-4 py-10 text-center text-ink-3">Sin resultados</li>}
      </Lista>
      {pedir && (
        <Button
          aria-label={clase === "mat" ? "Nuevo material" : "Nuevo servicio"}
          onClick={() => setNuevo(true)}
          className="fixed bottom-20 right-4 z-30 h-14 px-5 text-[17px] shadow-[0_8px_20px_-6px_rgb(0_0_0/0.45)]"
        >
          <Plus size={22} /> Nuevo
        </Button>
      )}
      {activo && (
        <SearchSheet
          open
          onClose={() => setActivo(null)}
          title={activo.descripcion}
          value={tipoDe(activo) ?? SIN_TIPO}
          onChange={(v) => clasificar(v)}
          options={opcionesTipo(tipos)}
          crear={{ label: NUEVO_TIPO[clase], onCrear: (texto) => setNuevoTipo({ item: activo, texto }) }}
        />
      )}
      {nuevoTipo && (
        <NuevoTipoSheet
          titulo={NUEVO_TIPO[clase]}
          inicial={nuevoTipo.texto}
          onCreado={(codigo) => clasificar(codigo, nuevoTipo.item)}
          onClose={() => setNuevoTipo(null)}
        />
      )}
      {(nuevo || corregir) && pedir && (
        <NuevoItemSheet
          key={corregir?.id ?? "nuevo"}
          pedido={corregir}
          catalogo={[...pedir.catalogo, ...pedir.pedidos.filter((p) => p.estado === "POR_APROBAR").map((p) => ({ ...p, id: -p.id, porAprobar: true }))]}
          conTolerancia={pedir.tolerancia}
          unidades={unidades}
          tipos={tipos}
          clase={clase}
          rubroDefault={rubroDefault}
          tipoDefault={tipoDefault}
          onClose={() => {
            setNuevo(false);
            setCorregir(null);
          }}
        />
      )}
    </>
  );
}

function NuevoItemSheet({
  pedido,
  catalogo,
  conTolerancia,
  unidades,
  tipos,
  clase,
  rubroDefault,
  tipoDefault,
  onClose,
}: {
  pedido: PedidoItem | null;
  catalogo: ItemCatalogo[];
  conTolerancia: boolean;
  unidades: string[];
  tipos: string[];
  clase: Clase;
  rubroDefault: Rubro;
  tipoDefault: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [descripcion, setDescripcion] = useState(pedido?.descripcion ?? "");
  const [unidad, setUnidad] = useState<string | null>(pedido?.unidad ?? null);
  const [rubro, setRubro] = useState<Rubro>(pedido?.rubro ?? rubroDefault);
  const [tipo, setTipo] = useState<string>((pedido ? pedido.tipo_material : tipoDefault) ?? SIN_TIPO);
  const [tolerancia, setTolerancia] = useState(pedido ? String(Math.round(Number(pedido.tolerancia_pct) * 10000) / 100) : "5");
  // Ítems con nombre parecido (para no duplicar); con uno igual no se guarda.
  const similares = useMemo(() => parecidos(descripcion, catalogo), [descripcion, catalogo]);
  const igual = similares.find((p) => p.igual);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const guardar = () =>
    startTransition(async () => {
      const res = await pedirItem({
        id: pedido?.id ?? null,
        descripcion,
        unidad: unidad ?? "",
        rubro,
        tolerancia_pct: conTolerancia ? Number(tolerancia) / 100 : 0,
        tipo_material: tipo === SIN_TIPO ? null : tipo,
      });
      if (!res.ok) return setError(res.error);
      onClose();
      router.refresh();
    });

  return (
    <Sheet
      open
      onClose={onClose}
      title={pedido ? "Corregir pedido" : clase === "mat" ? "Nuevo material" : "Nuevo servicio"}
      footer={
        <div className="flex flex-col gap-2">
          <Faltan items={[!descripcion.trim() && "descripción", !unidad && "unidad", !!igual && "otro nombre: ya existe"]} />
          <Button size="lg" onClick={guardar} disabled={pending || !descripcion.trim() || !unidad || !!igual}>
            Pedir a Contabilidad
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        <Field label="Descripción">
          <Input value={descripcion} onChange={(e) => setDescripcion(e.target.value)} autoComplete="off" />
        </Field>
        {similares.length > 0 && (
          <section aria-label="Ítems parecidos" className={cn("-mt-2 rounded-field border px-3 py-2", igual ? "border-danger bg-danger-bg" : "border-line")}>
            <p className={cn("text-[14px] font-semibold", igual ? "text-danger" : "text-ink-2")}>
              {igual ? "Ya existe con ese nombre" : "Ya existen parecidos"}
            </p>
            <ul className="mt-1 flex flex-col gap-1">
              {similares.map(({ item, igual: mismo }) => (
                <li key={item.id} className="flex items-baseline gap-2 text-[15px] leading-snug">
                  <span className={cn("min-w-0 flex-1", mismo && "font-semibold")}>{item.descripcion}</span>
                  <span className="shrink-0 text-[13px] text-ink-3">
                    {item.unidad}
                    {item.rubro !== "MATERIAL" && ` · ${item.rubro}`}
                    {item.porAprobar && " · por aprobar"}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className={cn("grid gap-3", conTolerancia && "grid-cols-2")}>
          <Field label="Unidad">
            <SearchSelect label="Unidad" value={unidad} onChange={setUnidad} options={unidades.map((u) => ({ value: u, label: u }))} />
          </Field>
          {conTolerancia && (
            <Field label="Tolerancia %">
              <NumberInput value={tolerancia} onChange={(e) => setTolerancia(e.target.value)} />
            </Field>
          )}
        </div>
        {clase === "serv" && (
          <Field label="Rubro">
            <SearchSelect
              label="Rubro"
              value={rubro}
              onChange={(v) => setRubro(v as Rubro)}
              options={RUBROS_SERVICIO.map((r) => ({ value: r, label: r }))}
            />
          </Field>
        )}
        <Field label={ETIQUETA_TIPO[clase]}>
          <SearchSelect
            label={ETIQUETA_TIPO[clase]}
            value={tipo}
            onChange={setTipo}
            options={opcionesTipo(tipos)}
          />
        </Field>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Sheet>
  );
}
