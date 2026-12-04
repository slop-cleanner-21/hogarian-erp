import Link from "next/link";
import { textoDetraccion } from "@/lib/detraccion";
import { soles } from "@/lib/format";
import { ESTADO_LABEL, TIPO_COMPROBANTE_LABEL, type TipoComprobante } from "@/lib/types";
import type { Database } from "@/lib/database.types";

export type Mezclada = {
  obra_id: number;
  obra: string;
  numero: string;
  tipo: string;
  estado: Database["public"]["Enums"]["estado_oc"];
  historico: boolean;
  proveedor: string | null;
  ruc: string | null;
  total: number;
  solo_recibo: boolean;
  grupos: { lleva: boolean | null; codigo: string | null; pct: number | null; monto: number; items: string[] }[];
  comprobantes: { tipo: TipoComprobante; serie: string; numero: string; detraccion: number }[];
};

/** Órdenes que ya existían cuando Contabilidad definió sus ítems y quedaron juntando detracciones distintas: solo para verlas. */
export function ListaMezcladas({ ordenes }: { ordenes: Mezclada[] }) {
  return (
    <ul aria-label="Órdenes mezcladas" className="flex flex-col gap-3">
      {ordenes.length === 0 && <li className="py-10 text-center text-ink-3">Ninguna orden junta detracciones distintas</li>}
      {ordenes.map((o) => (
        <li key={`${o.obra_id}-${o.numero}`} className="flex flex-col gap-3 rounded-panel bg-surface p-4">
          <div>
            <Link
              prefetch={false}
              href={`/consulta/orden/${o.obra_id}/${encodeURIComponent(o.numero)}`}
              className="flex min-h-12 items-center justify-between gap-3 active:bg-ink/8"
            >
              <span className="num shrink-0 font-semibold text-primary">
                {o.tipo} {o.numero}
              </span>
              <span className="min-w-0 truncate text-sm text-ink-3">{o.obra}</span>
            </Link>
            <h2 className="font-semibold [overflow-wrap:anywhere]">{o.proveedor}</h2>
            <p className="num text-sm text-ink-3">
              {ESTADO_LABEL[o.estado]}
              {/* En cotización todavía no hay precios. */}
              {o.total > 0 ? ` · ${soles(o.total)}` : " · Sin precios"}
              {o.historico && " · Histórica"}
            </p>
          </div>
          {o.comprobantes.map((c) => (
            <p key={`${c.tipo}-${c.serie}-${c.numero}`} className="num text-[15px]">
              {TIPO_COMPROBANTE_LABEL[c.tipo]} {c.serie}-{c.numero}
              {c.tipo === "FACTURA" && ` · detracción ${soles(c.detraccion)}`}
            </p>
          ))}
          {o.solo_recibo && <p className="text-sm text-ink-3">Sin factura: no lleva detracción</p>}
          <ul className="flex flex-col gap-2 border-t border-line pt-2">
            {o.grupos.map((g) => (
              <li key={`${g.lleva}-${g.codigo}-${g.pct}`}>
                <p className="num flex justify-between gap-3 font-semibold">
                  <span>{textoDetraccion(g)}</span>
                  {o.total > 0 && <span className="shrink-0">{soles(g.monto)}</span>}
                </p>
                <ul className="text-sm leading-snug text-ink-3">
                  {g.items.map((i, k) => (
                    <li key={k} className="[overflow-wrap:anywhere]">
                      {i}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
