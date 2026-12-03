"use client";

import { Check, Share2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { IconoWhatsApp } from "@/components/iconos";
import { Button } from "@/components/ui/button";
import { Confirm } from "@/components/ui/confirm";
import { NumberInput } from "@/components/ui/field";
import { mensajeDetraccion, REVISAR_DETRACCION, type RevisionDetraccion } from "@/lib/detraccion";
import { soles, telefonoIntl } from "@/lib/format";
import { confirmarDetraccion, devolverFactura } from "../../../actions";

const BOTON_BLOQUE = "h-16 flex-col gap-1 px-1 text-[15px]";

/**
 * Contabilidad cambió la detracción de una factura sin pagar: Logística revisa el monto, avisa al proveedor y confirma el
 * envío (la orden vuelve sola a Tesorería), o la regresa a Facturar si el proveedor emite otra.
 */
export function RevisionesDetraccion({
  revisiones,
  empresa,
  obra,
  telefono,
}: {
  revisiones: RevisionDetraccion[];
  empresa: string;
  obra: string;
  telefono: string | null;
}) {
  return (
    <div id="revision-detraccion" className="flex scroll-mt-20 flex-col gap-3">
      {revisiones.map((r) => (
        <Revision key={`${r.comprobanteId}-${r.nueva}`} r={r} empresa={empresa} obra={obra} telefono={telefono} />
      ))}
    </div>
  );
}

function Revision({ r, empresa, obra, telefono }: { r: RevisionDetraccion; empresa: string; obra: string; telefono: string | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [monto, setMonto] = useState(String(r.nueva));
  const [error, setError] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [devolver, setDevolver] = useState(false);
  // La detracción se deposita en soles enteros.
  const detraccion = Math.round(Number(monto) || 0);
  const mensaje = () => mensajeDetraccion(r, detraccion, empresa, obra);

  const whatsapp = () => window.open(`https://wa.me/${telefono ? telefonoIntl(telefono) : ""}?text=${encodeURIComponent(mensaje())}`, "_blank");
  const compartir = async () => {
    if (navigator.share) return void (await navigator.share({ text: mensaje() }).catch(() => {}));
    await navigator.clipboard.writeText(mensaje()).catch(() => {});
    setCopiado(true);
  };
  const confirmar = () =>
    startTransition(async () => {
      setError(null);
      const res = await confirmarDetraccion({ comprobanteId: r.comprobanteId, vista: r.nueva, detraccion });
      if (!res.ok) setError(res.error);
      router.refresh();
    });
  const regresar = () =>
    startTransition(async () => {
      setError(null);
      const res = await devolverFactura(r.comprobanteId);
      setDevolver(false);
      if (!res.ok) setError(res.error);
      router.refresh();
    });

  return (
    <section aria-label="Revisión de la detracción" className="flex flex-col gap-3 rounded-panel bg-warn-bg p-4">
      <p className="font-semibold text-warn">{REVISAR_DETRACCION}</p>
      <dl className="num grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 text-[15px]">
        <dt>Factura</dt>
        <dd className="text-right">{r.factura}</dd>
        <dt>Detracción antes</dt>
        <dd className="text-right">{soles(r.anterior)}</dd>
        <dt>Detracción ahora</dt>
        <dd>
          <NumberInput aria-label="Detracción ahora" value={monto} onChange={(e) => setMonto(e.target.value)} className="w-28" />
        </dd>
        <dt>Se le pagará</dt>
        <dd className="text-right font-semibold">{soles(r.total - r.retencion - detraccion)}</dd>
      </dl>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={whatsapp} className={BOTON_BLOQUE}>
          <IconoWhatsApp size={20} /> WhatsApp
        </Button>
        <Button variant="secondary" onClick={compartir} className={BOTON_BLOQUE}>
          <Share2 size={20} /> Compartir
        </Button>
      </div>
      {copiado && <p role="status">Mensaje copiado: pégalo en el chat</p>}
      {error && (
        <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      )}
      <Button onClick={confirmar} disabled={pending}>
        <Check size={18} /> Confirmar envío
      </Button>
      <Button variant="secondary" onClick={() => setDevolver(true)} disabled={pending}>
        <Undo2 size={18} /> Volver a Facturar
      </Button>
      <Confirm open={devolver} title="¿Volver a Facturar?" onYes={regresar} onNo={() => setDevolver(false)} pending={pending} danger>
        <p className="text-ink-2">La factura {r.factura} se anula y se registra la que emita el proveedor.</p>
      </Confirm>
    </section>
  );
}
