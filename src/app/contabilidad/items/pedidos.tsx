"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/confirm";
import { Faltan } from "@/components/ui/faltan";
import { Field, inputClass } from "@/components/ui/field";
import { SearchSelect } from "@/components/ui/search-select";
import { Sheet } from "@/components/ui/sheet";
import type { DetraccionItem } from "@/lib/detraccion";
import { cn, fecha } from "@/lib/format";
import { parecidos } from "@/lib/parecidos";
import { textoSugerencia } from "@/lib/sugerencia-detraccion";
import { aprobarItem, rechazarItem } from "./actions";
import { CamposDetraccion, ConfirmarCambios, datosDetraccion, detraccionSugerida, faltaDetraccion, type CodigosEnUso } from "./campos";

export type Pedido = {
  id: number;
  descripcion: string;
  unidad: string;
  rubro: string;
  tipo: string | null;
  /** Tolerancia de sobreprecio que puso Gerencia, en %. */
  tolerancia: number;
  pidio: string;
  fecha: string;
  sugerida: DetraccionItem | null;
};

export type Cuenta = { codigo: string; denominacion: string };

export const opcionesCuenta = (cuentas: Cuenta[]) => cuentas.map((c) => ({ value: c.codigo, label: `${c.codigo} · ${c.denominacion}` }));

type DelCatalogo = { id: number; descripcion: string; unidad: string | null };

export function ListaPedidos({ pedidos, cuentas, catalogo, enUso }: { pedidos: Pedido[]; cuentas: Cuenta[]; catalogo: DelCatalogo[]; enUso: CodigosEnUso }) {
  const router = useRouter();
  const [aprobar, setAprobar] = useState<Pedido | null>(null);
  const [rechazar, setRechazar] = useState<Pedido | null>(null);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const cerrarRechazo = () => {
    setRechazar(null);
    setMotivo("");
  };
  const confirmarRechazo = () =>
    startTransition(async () => {
      if (!rechazar) return;
      const r = await rechazarItem(rechazar.id, motivo);
      setError(r.ok ? null : r.error);
      cerrarRechazo();
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      )}
      {pedidos.length === 0 && <p className="py-10 text-center text-ink-3">Sin ítems por aprobar</p>}
      <ul className="flex flex-col gap-3">
        {pedidos.map((p) => (
          <li key={p.id} className="flex flex-col gap-3 rounded-panel bg-surface p-4">
            <div>
              <h2 className="font-semibold [overflow-wrap:anywhere]">{p.descripcion}</h2>
              <p className="text-sm text-ink-3">
                {[p.unidad, p.rubro, p.tipo, p.tolerancia > 0 && `Tolerancia ${p.tolerancia} %`].filter(Boolean).join(" · ")}
              </p>
              <p className="text-sm text-ink-3">
                {p.pidio} · {fecha(p.fecha)}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button variant="secondary" disabled={pending} onClick={() => setRechazar(p)}>
                Rechazar
              </Button>
              <Button disabled={pending} onClick={() => setAprobar(p)}>
                Aprobar
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {aprobar && <AprobarSheet key={aprobar.id} pedido={aprobar} cuentas={cuentas} catalogo={catalogo} enUso={enUso} onClose={() => setAprobar(null)} />}
      <Confirm open={!!rechazar} title="¿Rechazar el ítem?" onYes={confirmarRechazo} onNo={cerrarRechazo} pending={pending} danger disabled={!motivo.trim()}>
        <p>{rechazar?.descripcion}</p>
        <Field label="Motivo">
          <textarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={3} maxLength={500} className={cn(inputClass, "h-auto py-2")} />
        </Field>
      </Confirm>
    </div>
  );
}

function AprobarSheet({
  pedido,
  cuentas,
  catalogo,
  enUso,
  onClose,
}: {
  pedido: Pedido;
  cuentas: Cuenta[];
  catalogo: DelCatalogo[];
  enUso: CodigosEnUso;
  onClose: () => void;
}) {
  const router = useRouter();
  const [cuenta, setCuenta] = useState<string | null>(null);
  const [det, setDet] = useState(() => detraccionSugerida(pedido.sugerida));
  const [error, setError] = useState<string | null>(null);
  const [cambios, setCambios] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const similares = useMemo(() => parecidos(pedido.descripcion, catalogo), [pedido.descripcion, catalogo]);
  const faltan = [!cuenta && "cuenta contable", ...faltaDetraccion(det)];

  const guardar = (confirmado?: string) =>
    startTransition(async () => {
      const r = await aprobarItem({ id: pedido.id, cuenta: cuenta!, ...datosDetraccion(det), confirmado });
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
        title="Aprobar ítem"
        footer={
          <div className="flex flex-col gap-2">
            <Faltan items={faltan} />
            <Button size="lg" onClick={() => guardar()} disabled={pending || faltan.some(Boolean)}>
              Aprobar
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4 p-4">
          <p className="font-semibold [overflow-wrap:anywhere]">
            {pedido.descripcion} <span className="font-normal text-ink-3">{pedido.unidad}</span>
          </p>
          {similares.length > 0 && (
            <section aria-label="Ítems parecidos" className="rounded-field border border-line px-3 py-2">
              <p className="text-[14px] font-semibold text-ink-2">Ya existen parecidos</p>
              <ul className="mt-1 flex flex-col gap-1">
                {similares.map(({ item }) => (
                  <li key={item.id} className="flex items-baseline gap-2 text-[15px] leading-snug">
                    <span className="min-w-0 flex-1">{item.descripcion}</span>
                    <span className="shrink-0 text-[13px] text-ink-3">{item.unidad}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Field label="Cuenta contable">
            <SearchSelect label="Cuenta contable" value={cuenta} onChange={setCuenta} multilinea options={opcionesCuenta(cuentas)} />
          </Field>
          {pedido.sugerida && <p className="num font-semibold text-primary">Sugerido: {textoSugerencia(pedido.sugerida)}</p>}
          <CamposDetraccion valor={det} onChange={setDet} enUso={enUso} />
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
