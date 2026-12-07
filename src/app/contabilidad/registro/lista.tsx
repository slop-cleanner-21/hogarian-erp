"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/field";
import { Sheet } from "@/components/ui/sheet";
import { cn, fecha, soles } from "@/lib/format";
import { ESTADO_LABEL, type EstadoOC } from "@/lib/types";
import { revisarAlerta } from "../por-revisar/actions";
import { guardarObservacion } from "../retenciones/actions";

export type OrdenRegistro = {
  obra_id: number;
  obra: string;
  numero: string;
  tipo: string;
  estado: EstadoOC;
  rubros: string[];
  requerimientos: string[];
};

export type Problema = {
  clave: string;
  /** En morado: posible problema. Sin alerta es solo una observación que quedó. */
  alerta: boolean;
  texto: string;
  observacion: string | null;
  /** La alerta de detracción (si no, es la retención de 4ta del recibo). */
  alertaDetraccion: number | null;
};

export type Documento = {
  clave: string;
  id: number | null;
  tipo: string;
  tipoNombre: string;
  numero: string | null;
  empresaId: number;
  empresa: string;
  proveedor: string;
  ruc: string;
  emision: string | null;
  fechaOrden: string | null;
  fechaPago: string | null;
  total: number;
  retencion: number;
  detraccion: number;
  pagado: boolean;
  historico: boolean;
  ordenes: OrdenRegistro[];
  /** null: no se sabe (esa empresa no se ha mirado en Soluflex). */
  soluflex: boolean | null;
  voucher: string | null;
  periodo: string | null;
  /** El día que se subió desde el ERP; sin él, ya estaba en Soluflex. */
  subidoEl: string | null;
  porConfirmar: boolean;
  /** Por qué no está. */
  motivo: string | null;
  problemas: Problema[];
};

type Bloque = { titulo: string; cuantos: number; suma: number; documentos: Documento[] };
type Editando = { documento: Documento; problema: Problema };

const estadoSoluflex = (d: Documento) =>
  !d.soluflex
    ? "No está en Soluflex"
    : d.subidoEl
      ? `Subido desde el ERP ${d.subidoEl.slice(8, 10)}/${d.subidoEl.slice(5, 7)}`
      : d.porConfirmar
        ? "Ya estaba, por confirmar"
        : "Ya estaba en Soluflex";

export function ListaRegistro({ bloques }: { bloques: Bloque[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editando, setEditando] = useState<Editando | null>(null);
  const [texto, setTexto] = useState("");
  const [error, setError] = useState<string | null>(null);

  const abrir = (documento: Documento, problema: Problema) => {
    setError(null);
    setTexto(problema.observacion ?? "");
    setEditando({ documento, problema });
  };
  const guardar = () =>
    startTransition(async () => {
      if (!editando) return;
      const { documento, problema } = editando;
      const r = problema.alertaDetraccion
        ? await revisarAlerta(problema.alertaDetraccion, texto)
        : await guardarObservacion({ comprobanteId: documento.id!, texto });
      if (!r.ok) return setError(r.error);
      setEditando(null);
      router.refresh();
    });
  // La observación de una detracción no se puede dejar vacía; la de la 4ta, vacía, se quita.
  const vacia = !texto.trim() && (!!editando?.problema.alertaDetraccion || !editando?.problema.observacion);

  if (!bloques.length) return <p className="py-10 text-center text-ink-3">Sin documentos</p>;
  return (
    <>
      {bloques.map((b) => (
        <section key={b.titulo} aria-label={b.titulo || "Documentos"} className="flex flex-col gap-2">
          {b.titulo && (
            <h2 className="flex items-baseline justify-between gap-3 px-1 pt-1">
              <span className="min-w-0 text-[16px] font-semibold first-letter:uppercase [overflow-wrap:anywhere]">
                {b.titulo} <span className="num font-normal text-ink-3">{b.cuantos}</span>
              </span>
              <span className="num shrink-0 text-[15px] text-ink-2">{soles(b.suma)}</span>
            </h2>
          )}
          <ul className="flex flex-col gap-2">
            {b.documentos.map((d) => {
              const morado = d.problemas.some((p) => p.alerta);
              return (
                <li
                  key={d.clave}
                  data-alerta={morado || undefined}
                  className={cn("flex flex-col gap-1.5 rounded-panel p-4", morado ? "border-l-4 border-morado-line bg-morado-bg" : "bg-surface")}
                >
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="min-w-0 font-semibold leading-snug [overflow-wrap:anywhere]">{d.proveedor}</h3>
                    <span className="num shrink-0 font-semibold">{soles(d.total)}</span>
                  </div>
                  <p className="num flex flex-wrap justify-between gap-x-3 text-sm text-ink-2">
                    <span>
                      {d.numero ? `${d.tipoNombre} ${d.numero} · ${fecha(d.emision!)}` : `${d.tipoNombre} · ${d.ordenes[0] ? ESTADO_LABEL[d.ordenes[0].estado] : ""}`}
                    </span>
                    <span className="text-ink-3">{d.empresa}</span>
                  </p>
                  {d.ordenes.map((o) => (
                    <Link
                      key={`${o.obra_id}-${o.numero}`}
                      prefetch={false}
                      href={`/consulta/orden/${o.obra_id}/${encodeURIComponent(o.numero)}`}
                      className="flex min-h-11 items-center gap-2 font-semibold text-primary active:bg-ink/8"
                    >
                      <span className="num shrink-0">
                        {o.tipo} {o.numero}
                      </span>
                      <span className="truncate font-normal text-ink-2">{o.obra}</span>
                    </Link>
                  ))}
                  {d.id != null && (
                    <div className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-ink-2">
                      <p className="flex flex-wrap gap-x-3">
                        <span>{d.pagado ? `Pagado${d.fechaPago ? ` el ${fecha(d.fechaPago)}` : ""}` : "Por pagar"}</span>
                        {d.retencion > 0 && <span>Retención {soles(d.retencion)}</span>}
                        {d.detraccion > 0 && <span>Detracción {soles(d.detraccion)}</span>}
                        {d.historico && <span>Histórico</span>}
                      </p>
                      {d.soluflex === null ? (
                        <p className="text-ink-3">Soluflex sin revisar</p>
                      ) : (
                        <p className={cn("rounded-full px-2.5 py-0.5 font-semibold", d.soluflex && !d.porConfirmar ? "bg-ok-bg text-ok" : "bg-warn-bg text-warn")}>
                          {estadoSoluflex(d)}
                        </p>
                      )}
                    </div>
                  )}
                  {d.id != null && d.soluflex !== null && (
                    <p className="num text-sm text-ink-2 [overflow-wrap:anywhere]">
                      {d.soluflex
                        ? [d.voucher && `Voucher ${d.voucher}`, d.periodo?.split("-").reverse().join("/")].filter(Boolean).join(" · ")
                        : (d.motivo ?? "Sin evaluar para subir")}
                    </p>
                  )}
                  {d.problemas.map((p) => (
                    <div key={p.clave} className="flex flex-col gap-2">
                      {p.alerta && <p className="num font-semibold text-morado">{p.texto}</p>}
                      {p.observacion && <p className="rounded-field bg-sunken px-3 py-2 text-[15px] [overflow-wrap:anywhere]">{p.observacion}</p>}
                      {p.alerta && (
                        <Button variant="secondary" onClick={() => abrir(d, p)}>
                          {p.observacion ? "Cambiar observación" : "Anotar cómo se resolvió"}
                        </Button>
                      )}
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <Sheet
        open={!!editando}
        onClose={() => setEditando(null)}
        title="Cómo se resolvió"
        footer={
          <Button onClick={guardar} disabled={pending || vacia} className="w-full">
            Guardar
          </Button>
        }
      >
        <div className="flex flex-col gap-3 p-4">
          <p className="num text-[15px] text-ink-2">
            {editando?.documento.proveedor} · {editando?.documento.numero}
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
