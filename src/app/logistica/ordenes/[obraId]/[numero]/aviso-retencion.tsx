"use client";

import { Check, Share2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { IconoWhatsApp } from "@/components/iconos";
import { Button } from "@/components/ui/button";
import { soles, telefonoIntl } from "@/lib/format";
import { AVISAR_RETENCION, mensajeRetencion, type AvisoRetencion } from "@/lib/retencion";
import { confirmarAvisoRetencion } from "../../../actions";

const BOTON_BLOQUE = "h-16 flex-col gap-1 px-1 text-[15px]";

/**
 * La retención de 4ta de un recibo cambió desde que se registró: Logística se lo avisa al proveedor y confirma el envío.
 * Hasta entonces la base no deja pagarlo (confirmar_aviso_retencion).
 */
export function AvisosRetencion({ avisos, empresa, obra, telefono }: { avisos: AvisoRetencion[]; empresa: string; obra: string; telefono: string | null }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  const whatsapp = (a: AvisoRetencion) =>
    window.open(`https://wa.me/${telefono ? telefonoIntl(telefono) : ""}?text=${encodeURIComponent(mensajeRetencion(a, empresa, obra))}`, "_blank");
  const compartir = async (a: AvisoRetencion) => {
    const text = mensajeRetencion(a, empresa, obra);
    if (navigator.share) return void (await navigator.share({ text }).catch(() => {}));
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiado(true);
  };
  const confirmar = (a: AvisoRetencion) =>
    startTransition(async () => {
      setError(null);
      const r = await confirmarAvisoRetencion({ comprobanteId: a.comprobanteId, retencion: a.nueva });
      if (!r.ok) setError(r.error);
      router.refresh();
    });

  return (
    <>
      {avisos.map((a) => (
        <section key={a.comprobanteId} aria-label="Aviso de retención" className="flex flex-col gap-3 rounded-panel bg-warn-bg p-4">
          <p className="font-semibold text-warn">{AVISAR_RETENCION}</p>
          <dl className="num grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[15px]">
            <dt>Recibo</dt>
            <dd className="text-right">{a.recibo}</dd>
            <dt>Retención antes</dt>
            <dd className="text-right">{soles(a.anterior)}</dd>
            <dt>Retención ahora</dt>
            <dd className="text-right font-semibold">{soles(a.nueva)}</dd>
            <dt>Neto a pagar</dt>
            <dd className="text-right font-semibold">{soles(a.neto)}</dd>
          </dl>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => whatsapp(a)} className={BOTON_BLOQUE}>
              <IconoWhatsApp size={20} /> WhatsApp
            </Button>
            <Button variant="secondary" onClick={() => compartir(a)} className={BOTON_BLOQUE}>
              <Share2 size={20} /> Compartir
            </Button>
          </div>
          {copiado && <p role="status">Mensaje copiado: pégalo en el chat</p>}
          <Button onClick={() => confirmar(a)} disabled={pending}>
            <Check size={18} /> Confirmar envío
          </Button>
        </section>
      ))}
      {error && (
        <p role="alert" className="rounded-field bg-danger-bg px-3 py-2 text-danger">
          {error}
        </p>
      )}
    </>
  );
}
