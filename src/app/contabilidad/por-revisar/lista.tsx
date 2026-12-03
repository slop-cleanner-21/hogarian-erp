"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/confirm";
import { Field, inputClass } from "@/components/ui/field";
import { cn, fecha, soles } from "@/lib/format";
import { revisarAlerta } from "./actions";

export type Alerta = {
  id: number;
  proveedor: string;
  ruc: string;
  factura: string;
  emision: string;
  total: number;
  registrada: number;
  corresponde: number;
  mezclada: boolean;
  observacion: string | null;
  revisada: string | null;
  ordenes: { obraId: number; obra: string; numero: string; tipo: string }[];
};

export function ListaAlertas({ alertas }: { alertas: Alerta[] }) {
  const router = useRouter();
  const [activa, setActiva] = useState<Alerta | null>(null);
  const [texto, setTexto] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const cerrar = () => {
    setActiva(null);
    setTexto("");
  };
  const guardar = () =>
    startTransition(async () => {
      if (!activa) return;
      const r = await revisarAlerta(activa.id, texto);
      setError(r.ok ? null : r.error);
      cerrar();
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      )}
      {alertas.length === 0 && <p className="py-10 text-center text-ink-3">Nada por revisar</p>}
      <ul className="flex flex-col gap-3">
        {alertas.map((a) => (
          <li key={a.id} className="flex flex-col gap-3 rounded-panel bg-surface p-4">
            <div>
              <h2 className="font-semibold [overflow-wrap:anywhere]">{a.proveedor}</h2>
              <p className="num text-sm text-ink-3">{a.ruc}</p>
            </div>
            <dl className="num grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[15px]">
              <dt className="text-ink-3">Factura {a.factura}</dt>
              <dd className="text-right">{fecha(a.emision)}</dd>
              <dt className="text-ink-3">Total</dt>
              <dd className="text-right">{soles(a.total)}</dd>
              <dt className="text-ink-3">Detracción registrada</dt>
              <dd className="text-right">{soles(a.registrada)}</dd>
              <dt className="text-ink-3">Le correspondería</dt>
              <dd className="text-right font-semibold">{soles(a.corresponde)}</dd>
            </dl>
            {a.mezclada && <p className="font-semibold text-warn">Junta ítems con distinta detracción</p>}
            <ul>
              {a.ordenes.map((o) => (
                <li key={`${o.obraId}-${o.numero}`} className="border-b border-line last:border-0">
                  <Link
                    prefetch={false}
                    href={`/consulta/orden/${o.obraId}/${encodeURIComponent(o.numero)}`}
                    className="flex min-h-12 items-center justify-between gap-3 py-2 active:bg-ink/8"
                  >
                    <span className="num shrink-0 font-semibold text-primary">
                      {o.tipo} {o.numero}
                    </span>
                    <span className="min-w-0 truncate text-sm text-ink-3">{o.obra}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {a.revisada ? (
              <p className="[overflow-wrap:anywhere]">
                <span className="text-sm text-ink-3">Revisada {fecha(a.revisada)}: </span>
                {a.observacion}
              </p>
            ) : (
              <Button disabled={pending} onClick={() => setActiva(a)}>
                Marcar revisada
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Confirm open={!!activa} title="¿Marcar revisada?" onYes={guardar} onNo={cerrar} pending={pending} disabled={!texto.trim()}>
        <p className="num">
          {activa?.proveedor} · {activa?.factura}
        </p>
        <Field label="Observación">
          <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={3} maxLength={500} className={cn(inputClass, "h-auto py-2")} />
        </Field>
      </Confirm>
    </div>
  );
}
