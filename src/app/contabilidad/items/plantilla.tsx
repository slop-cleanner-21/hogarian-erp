"use client";

import { Download, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import type { CambioItem, Revision } from "@/lib/plantilla-items";
import { textoSugerencia } from "@/lib/sugerencia-detraccion";
import { cargarDetraccion, revisarArchivo } from "./actions";
import { ConfirmarCambios } from "./campos";

/** Descargar la plantilla de detracción de lo que se ve y cargarla llena: se revisa antes de guardar. */
export function Plantilla({ consulta, cuantos }: { consulta: string; cuantos: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [revision, setRevision] = useState<Revision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const revisar = (archivo: File) =>
    startTransition(async () => {
      const form = new FormData();
      form.set("archivo", archivo);
      const r = await revisarArchivo(form);
      setError(r.ok ? null : r.error);
      setRevision(r.ok ? r.revision : null);
    });

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        {cuantos > 0 ? (
          <a
            href={`/contabilidad/items/plantilla-excel?${consulta}`}
            download
            className="inline-flex h-12 items-center justify-center gap-2 rounded-control border border-line bg-surface px-3 font-semibold active:bg-sunken"
          >
            <Download size={18} className="shrink-0" /> Plantilla Excel
          </a>
        ) : (
          <span />
        )}
        <Button variant="secondary" className="px-3" disabled={pending} onClick={() => input.current?.click()}>
          <Upload size={18} /> {pending && !revision ? "Leyendo…" : "Cargar Excel"}
        </Button>
        <input
          ref={input}
          type="file"
          hidden
          aria-label="Plantilla llena"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            const archivo = e.target.files?.[0];
            // El mismo archivo corregido se puede volver a elegir.
            e.target.value = "";
            if (archivo) revisar(archivo);
          }}
        />
      </div>
      {error && (
        <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      )}
      {revision && <RevisionSheet revision={revision} onClose={() => setRevision(null)} />}
    </div>
  );
}

const items = (n: number) => (n === 1 ? "1 ítem" : `${n} ítems`);

function RevisionSheet({ revision, onClose }: { revision: Revision; onClose: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [cambios, setCambios] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const grupos = new Map<string, CambioItem[]>();
  for (const c of revision.cambios) {
    const k = textoSugerencia(c);
    grupos.set(k, [...(grupos.get(k) ?? []), c]);
  }

  const guardar = (confirmado?: string) =>
    startTransition(async () => {
      const r = await cargarDetraccion({ filas: revision.cambios.map(({ id, lleva, codigo, pct }) => ({ id, lleva, codigo, pct })), confirmado });
      if (!r.ok) {
        setCambios(r.confirmar ?? null);
        return setError(r.confirmar ? null : r.error);
      }
      onClose();
      router.refresh();
    });

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title="Cargar detracción"
        footer={
          revision.cambios.length > 0 ? (
            <div className="flex flex-col gap-2">
              {error && (
                <p role="alert" className="max-h-32 overflow-y-auto text-danger">
                  {error}
                </p>
              )}
              <Button size="lg" disabled={pending} onClick={() => guardar()}>
                {pending ? "Guardando…" : `Guardar en ${items(revision.cambios.length)}`}
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3 p-4">
          {revision.errores.length > 0 && (
            <>
              <p role="alert" className="font-semibold text-danger">
                No se cargó: corrige {revision.errores.length === 1 ? "1 fila" : `${revision.errores.length} errores`}
              </p>
              <Lista nombre="Errores" filas={revision.errores} />
            </>
          )}
          {revision.errores.length === 0 && revision.cambios.length === 0 && <p className="py-6 text-center text-ink-3">Sin cambios</p>}
          {revision.avisos.map((a) => (
            <p key={a} role="status" className="rounded-field bg-warn-bg px-3 py-2 font-semibold text-warn">
              {a}
            </p>
          ))}
          {[...grupos]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([grupo, lista]) => (
              <details key={grupo} className="rounded-field border border-line">
                <summary className="num flex min-h-12 cursor-pointer items-center justify-between gap-3 px-3 font-semibold">
                  <span>{grupo}</span>
                  <span className="text-ink-3">{items(lista.length)}</span>
                </summary>
                <ul className="border-t border-line px-3 py-2 text-[15px] leading-snug">
                  {lista.map((c) => (
                    <li key={c.id} className="py-1 [overflow-wrap:anywhere]">
                      {c.descripcion}
                      {c.antes && <span className="num block text-sm text-warn">Hoy: {c.antes}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          {revision.omitidas.length > 0 && (
            <>
              <p className="font-semibold text-warn">No se cargan: cambiaron después de descargar</p>
              <Lista nombre="No se cargan" filas={revision.omitidas} />
            </>
          )}
        </div>
      </Sheet>
      <ConfirmarCambios cambios={cambios} pending={pending} onYes={() => guardar(cambios!)} onNo={() => setCambios(null)} />
    </>
  );
}

function Lista({ nombre, filas }: { nombre: string; filas: string[] }) {
  return (
    <ul aria-label={nombre} className="flex flex-col gap-2 text-[15px] leading-snug">
      {filas.map((f) => (
        <li key={f} className="[overflow-wrap:anywhere]">
          {f}
        </li>
      ))}
    </ul>
  );
}
