"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/field";
import { Sheet } from "@/components/ui/sheet";
import { cn, fecha, soles } from "@/lib/format";
import { textoCausa, type CausaAlerta } from "@/lib/retencion";
import { guardarObservacion } from "./actions";

export type FichaRetencion = {
  id: number;
  proveedor: string;
  ruc: string;
  recibo: string;
  emision: string;
  total: number;
  retencion: number;
  historico: boolean;
  pagado: boolean;
  fechaPago: string | null;
  alerta: boolean;
  causa: CausaAlerta | null;
  constanciaFecha: string | null;
  constanciaMotivo: string | null;
  porAvisar: boolean;
  observacion: string | null;
  ordenes: { obraId: number; obra: string; numero: string; tipo: string }[];
};

export function ListaRetenciones({ recibos }: { recibos: FichaRetencion[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editando, setEditando] = useState<FichaRetencion | null>(null);
  const [texto, setTexto] = useState("");
  const [error, setError] = useState<string | null>(null);

  const abrir = (r: FichaRetencion) => {
    setError(null);
    setTexto(r.observacion ?? "");
    setEditando(r);
  };
  const guardar = () =>
    startTransition(async () => {
      if (!editando) return;
      const res = await guardarObservacion({ comprobanteId: editando.id, texto });
      if (!res.ok) return setError(res.error);
      setEditando(null);
      router.refresh();
    });

  if (!recibos.length) return <p className="py-10 text-center text-ink-3">Sin recibos</p>;
  return (
    <>
      <ul className="flex flex-col gap-3">
        {recibos.map((r) => (
          <li
            key={r.id}
            data-alerta={r.alerta || undefined}
            className={cn("flex flex-col gap-2 rounded-panel p-4", r.alerta ? "border-l-4 border-morado-line bg-morado-bg" : "bg-surface")}
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <h2 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{r.proveedor}</h2>
                <span className="num shrink-0 font-semibold">{soles(r.total)}</span>
              </div>
              <p className="num flex flex-wrap gap-x-3 text-sm text-ink-3">
                <span>{r.recibo}</span>
                <span>{fecha(r.emision)}</span>
                <span>{r.ruc}</span>
              </p>
            </div>
            <p className="num flex flex-wrap justify-between gap-x-3 text-[15px]">
              <span>{r.retencion ? `Retención ${soles(r.retencion)}` : "Sin retención"}</span>
              <span className="text-ink-2">
                {r.pagado ? `Pagado${r.fechaPago ? ` el ${fecha(r.fechaPago)}` : ""}` : "Por pagar"}
                {r.historico && " · Histórico"}
              </span>
            </p>
            {r.alerta && r.causa && (
              <p className="font-semibold text-morado">
                {r.causa === "POR_APROBAR" || r.causa === "RECHAZADA" ? (
                  <Link prefetch={false} href={`/contabilidad/suspensiones?estado=${r.causa}&q=${encodeURIComponent(r.ruc)}`} className="underline">
                    {textoCausa(r.causa, r.constanciaFecha, r.constanciaMotivo)}
                  </Link>
                ) : (
                  textoCausa(r.causa, r.constanciaFecha, r.constanciaMotivo)
                )}
              </p>
            )}
            {r.porAvisar && <p className="font-semibold text-warn">Logística aún no avisó al proveedor</p>}
            {r.ordenes.length > 0 && (
              <ul>
                {r.ordenes.map((o) => (
                  <li key={`${o.obraId}-${o.numero}`}>
                    <Link
                      prefetch={false}
                      href={`/consulta/orden/${o.obraId}/${encodeURIComponent(o.numero)}`}
                      className="flex min-h-11 items-center gap-2 font-semibold text-primary active:bg-ink/8"
                    >
                      <span className="num shrink-0">
                        {o.tipo} {o.numero}
                      </span>
                      <span className="truncate font-normal text-ink-2">{o.obra}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {r.observacion && <p className="rounded-field bg-sunken px-3 py-2 text-[15px] [overflow-wrap:anywhere]">{r.observacion}</p>}
            {(r.pagado || r.alerta) && (
              <Button variant="secondary" onClick={() => abrir(r)}>
                {r.observacion ? "Cambiar observación" : "Agregar observación"}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Sheet
        open={!!editando}
        onClose={() => setEditando(null)}
        title="Observación"
        footer={
          <Button onClick={guardar} disabled={pending || (!texto.trim() && !editando?.observacion)} className="w-full">
            Guardar
          </Button>
        }
      >
        <div className="flex flex-col gap-3 p-4">
          <p className="num text-[15px] text-ink-2">
            {editando?.proveedor} · {editando?.recibo}
          </p>
          {error && (
            <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
              {error}
            </p>
          )}
          <Field label="Observación">
            <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={4} maxLength={500} className={cn(inputClass, "h-auto py-2")} />
          </Field>
        </div>
      </Sheet>
    </>
  );
}
