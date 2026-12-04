"use client";

import { FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/confirm";
import { Field, inputClass } from "@/components/ui/field";
import { EnlaceArchivo } from "@/components/visor";
import { cn, fecha, soles } from "@/lib/format";
import { ESTADO_CONSTANCIA, type EstadoConstancia } from "@/lib/retencion";
import { resolverSuspension } from "./actions";

export type FichaConstancia = {
  id: number;
  proveedor: string;
  ruc: string;
  fecha: string;
  numeroOperacion: string | null;
  estado: EstadoConstancia;
  /** Logística cargó otra del mismo año: ya no vale. */
  reemplazada: boolean;
  motivo: string | null;
  cargada: string;
  resuelta: string | null;
  url: string | null;
  /** Los recibos por pagar que dependen de esta constancia. */
  esperan: { obraId: number; numeroOc: string; obra: string; recibo: string; total: number }[];
};

export function ListaConstancias({ constancias }: { constancias: FichaConstancia[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirmar, setConfirmar] = useState<{ c: FichaConstancia; aprobar: boolean } | null>(null);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const cerrar = () => {
    setConfirmar(null);
    setMotivo("");
  };
  const resolver = () =>
    startTransition(async () => {
      if (!confirmar) return;
      setError(null);
      const r = await resolverSuspension({ id: confirmar.c.id, aprobar: confirmar.aprobar, motivo: confirmar.aprobar ? null : motivo });
      if (!r.ok) setError(r.error);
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
      {constancias.length === 0 && <p className="py-10 text-center text-ink-3">Sin constancias</p>}
      <ul className="flex flex-col gap-3">
        {constancias.map((c) => (
          <li key={c.id} className="flex flex-col gap-3 rounded-panel bg-surface p-4">
            <div>
              <div className="flex items-start justify-between gap-3">
                <h2 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{c.proveedor}</h2>
                <span
                  className={cn(
                    "shrink-0 text-[15px] font-semibold",
                    c.reemplazada || c.estado === "ANULADA"
                      ? "text-ink-3"
                      : c.estado === "APROBADA"
                        ? "text-ok"
                        : c.estado === "RECHAZADA"
                          ? "text-danger"
                          : "text-warn",
                  )}
                >
                  {c.reemplazada ? "Reemplazada" : ESTADO_CONSTANCIA[c.estado]}
                </span>
              </div>
              <p className="num text-sm text-ink-3">{c.ruc}</p>
            </div>
            <dl className="num grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px]">
              <dt className="text-ink-3">Constancia</dt>
              <dd>
                {fecha(c.fecha)}, vale hasta el 31/12/{c.fecha.slice(0, 4)}
              </dd>
              {c.numeroOperacion && (
                <>
                  <dt className="text-ink-3">N° de operación</dt>
                  <dd>{c.numeroOperacion}</dd>
                </>
              )}
              <dt className="text-ink-3">Cargada</dt>
              <dd>{fecha(c.cargada)}</dd>
              {c.motivo && (
                <>
                  <dt className="text-ink-3">Motivo</dt>
                  <dd className="[overflow-wrap:anywhere]">{c.motivo}</dd>
                </>
              )}
            </dl>
            {c.url && (
              <EnlaceArchivo
                href={c.url}
                nombre="constancia.pdf"
                className="flex min-h-12 items-center gap-2 rounded-field border border-line px-3 font-semibold text-primary active:bg-ink/8"
              >
                <FileText size={18} className="shrink-0" /> Ver constancia (PDF)
              </EnlaceArchivo>
            )}
            {c.esperan.length > 0 && (
              <section aria-label="Pagos pendientes">
                <h3 className="text-[15px] font-medium text-ink-2">Pagos pendientes</h3>
                <ul>
                  {c.esperan.map((e) => (
                    <li key={`${e.obraId}-${e.numeroOc}-${e.recibo}`} className="border-b border-line last:border-0">
                      <Link
                        prefetch={false}
                        href={`/consulta/orden/${e.obraId}/${encodeURIComponent(e.numeroOc)}`}
                        className="flex min-h-12 items-center justify-between gap-3 py-2 active:bg-ink/8"
                      >
                        <span className="min-w-0">
                          <span className="num block">
                            OS {e.numeroOc} · {e.recibo}
                          </span>
                          <span className="block truncate text-sm text-ink-3">{e.obra}</span>
                        </span>
                        <span className="num shrink-0">{soles(e.total)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {c.estado === "POR_APROBAR" && !c.reemplazada && (
              <div className="grid grid-cols-2 gap-3">
                <Button variant="secondary" disabled={pending} onClick={() => setConfirmar({ c, aprobar: false })}>
                  Rechazar
                </Button>
                <Button disabled={pending} onClick={() => setConfirmar({ c, aprobar: true })}>
                  Aprobar
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Confirm
        open={!!confirmar}
        title={confirmar?.aprobar ? "¿Aprobar la suspensión?" : "¿Rechazar la suspensión?"}
        onYes={resolver}
        onNo={cerrar}
        pending={pending}
        danger={!confirmar?.aprobar}
        disabled={!confirmar?.aprobar && motivo.trim().length < 5}
      >
        <p>{confirmar?.c.proveedor}</p>
        {confirmar && !confirmar.aprobar && (
          <Field label="Motivo (al menos 5 letras)">
            <textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={3} maxLength={500} className={cn(inputClass, "h-auto py-2")} />
          </Field>
        )}
      </Confirm>
    </div>
  );
}
