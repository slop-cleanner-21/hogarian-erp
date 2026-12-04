-- Todo cambio de retención que toque una orden le llega a Logística. Como el pago ya no espera (prod1_pago_con_aviso), un recibo
-- se puede pagar con una retención distinta de la que se le dijo al proveedor sin que haya salido el aviso: con la suspensión por
-- aprobar o rechazada, v_retencion_por_avisar espera a que se resuelva, y lo pagado ya no entra. Se avisa al pagar.
-- Si esa cifra ya se le notificó (retencion_notificada), no se repite.
create function public.fn_pago_avisa_retencion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v record;
begin
  -- La carga (sin usuario) no avisa.
  if auth.uid() is null then
    return null;
  end if;
  for v in
    update comprobantes c set retencion_notificada = c.retencion
     where (c.id = new.comprobante_id
            or c.id in (select i.comprobante_id from oc_items i where i.obra_id = new.obra_id and i.numero_oc = new.numero_oc))
       and c.tipo = 'RXH' and c.anulado_at is null and c.retencion <> c.retencion_informada
       and c.retencion_notificada is distinct from c.retencion
    returning c.id, c.proveedor_id, c.serie, c.numero, c.retencion_informada as anterior, c.retencion as nueva
  loop
    perform notificar('LOGISTICA', 'RETENCION_CAMBIO', format('Cambió la retención de 4ta · %s', p.razon_social),
                      format('Recibo %s-%s: de %s a %s. Se pagó así: avisa al proveedor', v.serie, v.numero, fn_soles(v.anterior), fn_soles(v.nueva)),
                      format('/logistica/ordenes/%s/%s', l.obra_id, l.numero_oc))
       from proveedores p
      cross join (select i.obra_id, i.numero_oc from oc_items i where i.comprobante_id = v.id order by i.obra_id, i.numero_oc limit 1) l
      where p.id = v.proveedor_id;
  end loop;
  return null;
end;
$$;
revoke execute on function public.fn_pago_avisa_retencion() from public, anon, authenticated;
create trigger pago_aplicaciones_avisa_retencion after insert on public.pago_aplicaciones
  for each row execute function public.fn_pago_avisa_retencion();
