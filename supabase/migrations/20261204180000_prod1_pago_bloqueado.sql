-- Una orden con algo pendiente no se paga (decisión de José Luis): vuelven los tres bloqueos que prod1_pago_con_aviso quitó el
-- mismo día (guía de remisión, suspensión de 4ta sin aprobar y nueva retención sin avisar), tal como estaban. Con ellos, el aviso
-- al pagar (prod1_pago_avisa_logistica) no tiene cómo darse: se quita.
drop trigger pago_aplicaciones_avisa_retencion on public.pago_aplicaciones;
drop function public.fn_pago_avisa_retencion();

CREATE OR REPLACE FUNCTION public.fn_pago_espera_aviso_retencion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v record;
begin
  if auth.uid() is null then
    return new;
  end if;
  select a.anterior, a.nueva, p.razon_social into v
    from v_retencion_por_avisar a join proveedores p on p.id = a.proveedor_id
   where a.comprobante_id = new.comprobante_id or (a.obra_id = new.obra_id and a.numero_oc = new.numero_oc)
   limit 1;
  if found then
    raise exception 'La retención de 4ta de % cambió de % a %: Logística debe avisar al proveedor y confirmar el envío antes del pago',
      v.razon_social, fn_soles(v.anterior), fn_soles(v.nueva);
  end if;
  return new;
end;
$function$;
revoke all on function public.fn_pago_espera_aviso_retencion() from public, anon, authenticated;
grant execute on function public.fn_pago_espera_aviso_retencion() to service_role;

CREATE OR REPLACE FUNCTION public.fn_pago_espera_suspension()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_estado text;
  v_proveedor text;
begin
  if auth.uid() is null then
    return new;
  end if;
  select e.estado, p.razon_social into v_estado, v_proveedor
    from v_recibos_en_espera_4ta e join proveedores p on p.id = e.proveedor_id
   where e.comprobante_id = new.comprobante_id or (e.obra_id = new.obra_id and e.numero_oc = new.numero_oc)
   limit 1;
  if v_estado = 'POR_APROBAR' then
    raise exception 'La suspensión de 4ta de % está por aprobar: Contabilidad debe aprobarla antes del pago', v_proveedor;
  elsif v_estado = 'RECHAZADA' then
    raise exception 'La suspensión de 4ta de % fue rechazada: Logística debe subir otra constancia o quitarla', v_proveedor;
  end if;
  return new;
end;
$function$;
revoke all on function public.fn_pago_espera_suspension() from public, anon, authenticated;
grant execute on function public.fn_pago_espera_suspension() to service_role;

CREATE OR REPLACE FUNCTION public.fn_pago_exige_guia()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_numero text;
begin
  select o.numero into v_numero
    from ordenes_compra o
   where o.requiere_guia and o.tipo = 'OC'
     and ((new.obra_id is not null and o.obra_id = new.obra_id and o.numero = new.numero_oc)
          or (new.comprobante_id is not null and (o.obra_id, o.numero) in
                (select l.obra_id, l.numero_oc from oc_items l where l.comprobante_id = new.comprobante_id)))
     and not exists (select 1 from guias g where g.obra_id = o.obra_id and g.numero_oc = o.numero and g.estado = 'EMITIDA')
   limit 1;
  if v_numero is not null then
    raise exception 'La OC % requiere guía de remisión: Contabilidad debe emitirla antes del pago', v_numero;
  end if;
  return new;
end;
$function$;
revoke all on function public.fn_pago_exige_guia() from public, anon, authenticated;
grant execute on function public.fn_pago_exige_guia() to authenticated, service_role;

CREATE TRIGGER pago_aplicaciones_espera_aviso BEFORE INSERT ON public.pago_aplicaciones FOR EACH ROW EXECUTE FUNCTION fn_pago_espera_aviso_retencion();
CREATE TRIGGER pago_aplicaciones_espera_suspension BEFORE INSERT ON public.pago_aplicaciones FOR EACH ROW EXECUTE FUNCTION fn_pago_espera_suspension();
CREATE TRIGGER pago_aplicaciones_exige_guia BEFORE INSERT ON public.pago_aplicaciones FOR EACH ROW EXECUTE FUNCTION fn_pago_exige_guia();
