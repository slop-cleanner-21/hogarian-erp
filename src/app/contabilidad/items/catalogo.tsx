"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Faltan } from "@/components/ui/faltan";
import { Field } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { Sheet } from "@/components/ui/sheet";
import { porDefinir, textoDetraccion, type DetraccionItem } from "@/lib/detraccion";
import { cn } from "@/lib/format";
import { claveSugerencia, textoSugerencia } from "@/lib/sugerencia-detraccion";
import { definirDetraccion, ponerCuenta } from "./actions";
import { CamposDetraccion, ConfirmarCambios, datosDetraccion, detraccionSugerida, faltaDetraccion, type CodigosEnUso } from "./campos";
import { opcionesCuenta, type Cuenta } from "./pedidos";

export type FichaItem = {
  id: number;
  descripcion: string;
  unidad: string | null;
  rubro: string;
  cuenta: string | null;
  detraccion: DetraccionItem;
  /** Solo en los sin definir. */
  sugerida: DetraccionItem | null;
};

/** El catálogo de Contabilidad: se marcan uno o varios ítems y se les pone la detracción o la cuenta contable. */
export function Catalogo({
  items,
  filtrados,
  nombres,
  sugeridas,
  cuentas,
  enUso,
}: {
  items: FichaItem[];
  /** Todos los que pasan el filtro, también los que aún no se ven. */
  filtrados: number[];
  nombres: Record<number, string>;
  sugeridas: Record<number, DetraccionItem>;
  cuentas: Cuenta[];
  enUso: CodigosEnUso;
}) {
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [hoja, setHoja] = useState<"detraccion" | "cuenta" | null>(null);
  const marcar = (id: number) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const todos = filtrados.length > 0 && filtrados.every((id) => sel.has(id));

  return (
    <div className={cn("flex flex-col gap-3", sel.size > 0 && "pb-32")}>
      {filtrados.length > 0 && (
        <label className="flex min-h-12 cursor-pointer items-center gap-3 px-4 font-semibold">
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0 accent-primary"
            checked={todos}
            onChange={() =>
              setSel((prev) => {
                const next = new Set(prev);
                for (const id of filtrados) {
                  if (todos) next.delete(id);
                  else next.add(id);
                }
                return next;
              })
            }
          />
          <span>Marcar {filtrados.length === 1 ? "el ítem" : `los ${filtrados.length} ítems`}</span>
        </label>
      )}
      <ul aria-label="Catálogo" className="overflow-hidden rounded-panel border border-line bg-surface">
        {items.map((i) => (
          <li key={i.id} className="border-b border-line last:border-0">
            <label className="flex cursor-pointer items-start gap-3 px-4 py-3 active:bg-ink/8">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-primary" checked={sel.has(i.id)} onChange={() => marcar(i.id)} />
              <span className="min-w-0 flex-1">
                <span className="block leading-snug [overflow-wrap:anywhere]">{i.descripcion}</span>
                <span className="block text-sm text-ink-3">{[i.unidad, i.rubro !== "MATERIAL" && i.rubro].filter(Boolean).join(" · ")}</span>
                <span className={cn("num block text-sm", porDefinir(i.detraccion) ? "font-semibold text-warn" : "text-ink-2")}>
                  {textoDetraccion(i.detraccion)}
                </span>
                {i.sugerida && <span className="num block text-sm text-primary">Sugerido: {textoSugerencia(i.sugerida)}</span>}
                <span className="num block text-sm text-ink-3">{i.cuenta ? `Cuenta ${i.cuenta}` : "Sin cuenta"}</span>
              </span>
            </label>
          </li>
        ))}
        {items.length === 0 && <li className="px-4 py-10 text-center text-ink-3">Sin resultados</li>}
      </ul>
      {sel.size > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 border-t border-line bg-surface px-4 py-3">
          <div className="mx-auto flex max-w-2xl flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <p role="status" className="font-semibold">
                {sel.size} {sel.size === 1 ? "marcado" : "marcados"}
              </p>
              <button type="button" onClick={() => setSel(new Set())} className="min-h-10 px-2 font-semibold text-primary">
                Quitar marcas
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={() => setHoja("cuenta")}>
                Cuenta
              </Button>
              <Button onClick={() => setHoja("detraccion")}>Detracción</Button>
            </div>
          </div>
        </div>
      )}
      {hoja && (
        <PonerSheet
          que={hoja}
          ids={[...sel]}
          nombres={nombres}
          sugeridas={sugeridas}
          cuentas={cuentas}
          enUso={enUso}
          onClose={() => setHoja(null)}
          onListo={() => {
            setHoja(null);
            setSel(new Set());
          }}
        />
      )}
    </div>
  );
}

function PonerSheet({
  que,
  ids,
  nombres,
  sugeridas,
  cuentas,
  enUso,
  onClose,
  onListo,
}: {
  que: "detraccion" | "cuenta";
  ids: number[];
  nombres: Record<number, string>;
  sugeridas: Record<number, DetraccionItem>;
  cuentas: Cuenta[];
  enUso: CodigosEnUso;
  onClose: () => void;
  onListo: () => void;
}) {
  const router = useRouter();
  // La sugerencia, si es la misma para todo lo marcado.
  const [sugerida] = useState(() => (new Set(ids.map((id) => claveSugerencia(sugeridas[id] ?? null))).size === 1 ? (sugeridas[ids[0]] ?? null) : null));
  const [det, setDet] = useState(() => detraccionSugerida(sugerida));
  const [cuenta, setCuenta] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cambios, setCambios] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const faltan = que === "cuenta" ? [!cuenta && "cuenta contable"] : faltaDetraccion(det);

  const guardar = (confirmado?: string) =>
    startTransition(async () => {
      const r = que === "cuenta" ? await ponerCuenta({ ids, cuenta: cuenta! }) : await definirDetraccion({ ids, ...datosDetraccion(det), confirmado });
      if (!r.ok) {
        setCambios(r.confirmar ?? null);
        return setError(r.confirmar ? null : r.error);
      }
      onListo();
      router.refresh();
    });

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={que === "cuenta" ? "Cuenta contable" : "Detracción"}
        footer={
          <div className="flex flex-col gap-2">
            <Faltan items={faltan} />
            <Button size="lg" onClick={() => guardar()} disabled={pending || faltan.some(Boolean)}>
              Guardar en {ids.length === 1 ? "1 ítem" : `${ids.length} ítems`}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 p-4">
          <ul aria-label="Ítems marcados" className="max-h-32 shrink-0 overflow-y-auto rounded-field border border-line px-3 py-2 text-[15px] leading-snug">
            {ids.map((id) => (
              <li key={id}>{nombres[id]}</li>
            ))}
          </ul>
          {que === "cuenta" ? (
            <Field label="Cuenta contable">
              <SearchSelect label="Cuenta contable" value={cuenta} onChange={setCuenta} multilinea options={opcionesCuenta(cuentas)} />
            </Field>
          ) : (
            <>
              {sugerida && <p className="num font-semibold text-primary">Sugerido: {textoSugerencia(sugerida)}</p>}
              <CamposDetraccion valor={det} onChange={setDet} enUso={enUso} />
            </>
          )}
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
        </div>
      </Sheet>
      <ConfirmarCambios cambios={cambios} pending={pending} onYes={() => guardar(cambios!)} onNo={() => setCambios(null)} />
    </>
  );
}
