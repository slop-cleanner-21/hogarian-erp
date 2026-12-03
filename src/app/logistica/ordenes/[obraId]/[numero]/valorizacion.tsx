"use client";

import { Check, Pencil, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { ponerValorizacion } from "../../../actions";

/** El N° de valorización de una OS, en la cabecera de la orden: se pone, se cambia o se quita en cualquier momento. */
export function Valorizacion({ obraId, numero, valor, editable }: { obraId: number; numero: string; valor: number | null; editable: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState("");
  const [error, setError] = useState<string | null>(null);

  const abrir = () => {
    setTexto(valor ? String(valor) : "");
    setError(null);
    setEditando(true);
  };
  const guardar = () =>
    startTransition(async () => {
      const r = await ponerValorizacion({ obraId, numero, valorizacion: texto ? Number(texto) : null });
      if (!r.ok) return setError(r.error);
      setEditando(false);
      router.refresh();
    });

  if (!editando)
    return (
      <span className="flex items-center gap-2">
        <span className="num">{valor ?? "—"}</span>
        {editable && (
          <button
            type="button"
            onClick={abrir}
            aria-label={valor ? "Cambiar la valorización" : "Poner la valorización"}
            className="-my-2.5 flex h-11 w-11 items-center justify-center rounded-field text-primary active:bg-ink/8"
          >
            <Pencil size={17} />
          </button>
        )}
      </span>
    );
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        guardar();
      }}
    >
      <span className="flex items-center gap-1.5">
        <Input
          autoFocus
          inputMode="numeric"
          aria-label="Valorización"
          value={texto}
          onChange={(e) => setTexto(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className="num w-20 min-w-0 px-2"
        />
        <Button type="submit" disabled={pending} aria-label="Guardar la valorización" className="w-12 shrink-0 px-0">
          <Check size={18} />
        </Button>
        <Button variant="secondary" onClick={() => setEditando(false)} disabled={pending} aria-label="Cancelar" className="w-12 shrink-0 px-0">
          <X size={18} />
        </Button>
      </span>
      {error && (
        <span role="alert" className="text-danger">
          {error}
        </span>
      )}
    </form>
  );
}
