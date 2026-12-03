import { cn } from "@/lib/format";

/** «Val. 3» junto al N° de una OS que tiene su valorización. */
export function MarcaValorizacion({ n, className }: { n: number | undefined; className?: string }) {
  if (!n) return null;
  return <span className={cn("num ml-1.5 whitespace-nowrap align-middle font-sans text-[13px] font-medium text-ink-2", className)}>Val. {n}</span>;
}
