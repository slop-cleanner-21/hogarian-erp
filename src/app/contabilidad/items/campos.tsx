"use client";

import { Confirm } from "@/components/ui/confirm";
import { Field, NumberInput } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { CODIGOS_SPOT, type DetraccionItem } from "@/lib/detraccion";
import { cn } from "@/lib/format";
import { pctDeCodigo } from "@/lib/sugerencia-detraccion";

export type Detraccion = { lleva: boolean | null; codigo: string | null; pct: string };

/** Códigos ya puestos a algún ítem: su % y a cuántos (el % de un código es uno solo). */
export type CodigosEnUso = Record<string, { pct: number; items: number }>;

export const DETRACCION_VACIA: Detraccion = { lleva: null, codigo: null, pct: "" };

/** Los campos ya llenos con lo sugerido: se guarda solo si Contabilidad lo acepta. */
export const detraccionSugerida = (s: DetraccionItem | null | undefined): Detraccion =>
  s ? { lleva: s.lleva, codigo: s.codigo, pct: s.pct == null ? "" : String(s.pct) } : DETRACCION_VACIA;

export const faltaDetraccion = (d: Detraccion) => [
  d.lleva === null && "si lleva detracción",
  d.lleva === true && !d.codigo && "código",
  d.lleva === true && !(Number(d.pct) > 0 && Number(d.pct) < 100) && "porcentaje",
];

export const datosDetraccion = (d: Detraccion) => ({
  lleva: d.lleva === true,
  codigo: d.lleva ? d.codigo : null,
  porcentaje: d.lleva ? Number(d.pct) : null,
});

/** Lo que el cambio anularía o modificaría, una factura por línea (lo dice la base): se guarda solo al confirmarlo. */
export function ConfirmarCambios({ cambios, onYes, onNo, pending }: { cambios: string | null; onYes: () => void; onNo: () => void; pending: boolean }) {
  return (
    <Confirm open={cambios !== null} title="¿Guardar el cambio?" onYes={onYes} onNo={onNo} pending={pending} danger>
      <ul aria-label="Facturas que cambian" className="flex max-h-64 flex-col gap-2 overflow-y-auto text-[15px] leading-snug">
        {cambios?.split("\n").map((c) => (
          <li key={c} className="[overflow-wrap:anywhere]">
            {c}
          </li>
        ))}
      </ul>
    </Confirm>
  );
}

export function CamposDetraccion({ valor, onChange, enUso }: { valor: Detraccion; onChange: (d: Detraccion) => void; enUso: CodigosEnUso }) {
  const usado = valor.codigo ? enUso[valor.codigo] : undefined;
  return (
    <>
      <fieldset>
        <legend className="mb-1.5 text-[15px] font-medium text-ink-2">Detracción</legend>
        <div className="grid grid-cols-2 gap-2">
          {[
            { v: true, t: "Lleva" },
            { v: false, t: "No lleva" },
          ].map(({ v, t }) => (
            <button
              key={t}
              type="button"
              aria-pressed={valor.lleva === v}
              onClick={() => onChange({ ...valor, lleva: v })}
              className={cn("min-h-12 rounded-field border font-semibold", valor.lleva === v ? "border-primary bg-primary text-primary-ink" : "border-line active:bg-ink/8")}
            >
              {t}
            </button>
          ))}
        </div>
      </fieldset>
      {valor.lleva && (
        <>
          <Field label="Código">
            <SearchSelect
              label="Código"
              value={valor.codigo}
              multilinea
              onChange={(codigo) => onChange({ ...valor, codigo, pct: String(pctDeCodigo(codigo, enUso) ?? "") })}
              options={CODIGOS_SPOT.map((c) => ({
                value: c.codigo,
                label: `${c.codigo} · ${c.nombre}`,
                marca: enUso[c.codigo] ? `${enUso[c.codigo].pct} %` : undefined,
              }))}
            />
          </Field>
          <Field label="Porcentaje">
            <NumberInput aria-label="Porcentaje" value={valor.pct} onChange={(e) => onChange({ ...valor, pct: e.target.value })} />
          </Field>
          {usado && valor.pct !== "" && Number(valor.pct) !== usado.pct && (
            <p role="status" className="rounded-field bg-warn-bg px-3 py-2 font-semibold text-warn">
              Cambia el % de {usado.items === 1 ? "el ítem" : `los ${usado.items} ítems`} con el código {valor.codigo} (hoy {usado.pct} %)
            </p>
          )}
        </>
      )}
    </>
  );
}
