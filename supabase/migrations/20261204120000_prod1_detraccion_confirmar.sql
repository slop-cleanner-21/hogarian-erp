-- Definir la detracción ya no mueve facturas sin que Contabilidad lo vea antes:
--  - Completar el código de ítems que lo tenían pendiente (las marcas por obra pasaron al ítem sin código) no anula nada: si van
--    juntos en una factura sin pagar, hay que marcarlos a la vez. Con uno solo quedarían, por un momento, con distinta detracción.
--  - Si el cambio anula facturas o les cambia la detracción (y las saca de Tesorería), la base no lo guarda hasta que llegue
--    confirmado con esa misma lista. Si entre tanto cambió, vuelve a preguntar.
-- Las firmas anteriores se borran: una pantalla abierta de antes entra por la nueva, sin confirmación, y ve el mensaje.

drop function public.definir_detraccion(bigint[], boolean, text, numeric);
drop function public.aprobar_item(bigint, text, boolean, text, numeric);
drop function public.fn_definir_detraccion(bigint[], boolean, text, numeric);

create function public.fn_definir_detraccion(p_item_ids bigint[], p_lleva boolean, p_codigo text, p_pct numeric, p_confirmado text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pct numeric := round(p_pct, 2);
  v_afectados bigint[];
  v_antes jsonb;
  v_facturas jsonb;
  v_faltan text;
  v_en text;
  v_cambios text;
begin
  if p_lleva is null then
    raise exception 'Indica si lleva o no detracción';
  end if;
  if p_lleva and (p_codigo is null or p_codigo !~ '^\d{3}$') then
    raise exception 'Elige el código de detracción';
  end if;
  if p_lleva and (v_pct is null or v_pct <= 0 or v_pct >= 100) then
    raise exception 'La detracción debe estar entre 0.01 y 99.99 %%';
  end if;
  -- De a una definición por vez: el % de un código es uno solo.
  perform pg_advisory_xact_lock(hashtext('definir_detraccion'));
  if p_item_ids is null or cardinality(p_item_ids) = 0
     or (select count(*) from items where id = any (p_item_ids)) <> (select count(distinct x) from unnest(p_item_ids) x) then
    raise exception 'Selecciona los ítems';
  end if;
  select array_agg(id) into v_afectados from items
   where id = any (p_item_ids) or (p_lleva and detraccion_codigo = p_codigo and detraccion_pct is distinct from v_pct);
  -- Antes de mirar: nadie factura ni paga esas órdenes mientras tanto (el mismo orden de bloqueo: orden y líneas).
  perform 1 from ordenes_compra o
    where (o.obra_id, o.numero) in (select l.obra_id, l.numero_oc from oc_items l join partidas p on p.id = l.partida_id
                                     where p.item_id = any (v_afectados))
    order by o.obra_id, o.numero for update;
  perform 1 from oc_items l join partidas p on p.id = l.partida_id where p.item_id = any (v_afectados) order by l.id for update of l;
  v_antes := fn_detraccion_antes(v_afectados);

  -- Completar el código: los que van juntos en una factura sin pagar, a la vez.
  if p_lleva then
    select string_agg(distinct it.descripcion, ', '), string_agg(distinct c.serie || '-' || c.numero, ', ')
      into v_faltan, v_en
      from comprobantes c
      join oc_items l on l.comprobante_id = c.id
      join partidas p on p.id = l.partida_id
      join items it on it.id = p.item_id
     where c.id in (select (e ->> 'id')::bigint from jsonb_array_elements(v_antes) e)
       and it.lleva_detraccion and it.detraccion_codigo is null and it.detraccion_pct = v_pct and it.id <> all (p_item_ids)
       and exists (select 1 from oc_items l2 join partidas p2 on p2.id = l2.partida_id join items i2 on i2.id = p2.item_id
                    where l2.comprobante_id = c.id and i2.id = any (p_item_ids)
                      and i2.lleva_detraccion and i2.detraccion_codigo is null and i2.detraccion_pct = v_pct)
       -- Sin pagar, como en fn_detraccion_aplicar.
       and not exists (select 1 from pago_aplicaciones x where x.comprobante_id = c.id)
       and not exists (select 1 from asientos a where a.comprobante_id = c.id)
       and exists (select 1 from oc_items l3 join ordenes_compra o3 on o3.obra_id = l3.obra_id and o3.numero = l3.numero_oc
                    where l3.comprobante_id = c.id and o3.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA', 'ANULADA'));
    if v_faltan is not null then
      raise exception 'Marca también %: va en la factura % sin pagar y, con el código en uno solo, quedaría anulada. Si llevan códigos distintos, espera a que se pague', v_faltan, v_en;
    end if;
  end if;

  -- Cómo estaban, para decir qué cambió.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'factura', c.serie || '-' || c.numero, 'detraccion', c.detraccion,
           'ordenes', (select string_agg(x.orden, ', ' order by x.orden)
                         from (select distinct format('%s %s · %s', o.tipo, o.numero, ob.nombre) as orden
                                 from oc_items l join ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
                                 join obras ob on ob.id = o.obra_id
                                where l.comprobante_id = c.id) x),
           'tesoreria', exists (select 1 from oc_items l join ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
                                 where l.comprobante_id = c.id and o.estado = 'EN_TESORERIA'))), '[]'::jsonb)
    into v_facturas
    from comprobantes c
   where c.id in (select (e ->> 'id')::bigint from jsonb_array_elements(v_antes) e);

  -- Todo el lote antes de mirar: dos ítems de una orden que cambian juntos no la dejan mezclada a medias.
  update items set lleva_detraccion = p_lleva,
                   detraccion_codigo = case when p_lleva then p_codigo end,
                   detraccion_pct = case when p_lleva then v_pct end
   where id = any (p_item_ids);
  if p_lleva then
    update items set detraccion_pct = v_pct where detraccion_codigo = p_codigo and detraccion_pct is distinct from v_pct;
  end if;
  perform fn_detraccion_aplicar(v_antes);

  -- Facturas anuladas o con otra detracción: sin confirmarlo, no queda nada (tampoco los avisos).
  select string_agg(
           case when c.anulado_at is not null then format('Se anula la factura %s (%s): vuelve a Facturar', f.factura, f.ordenes)
                else format('Factura %s (%s): la detracción pasa de S/ %s a S/ %s%s', f.factura, f.ordenes,
                            to_char(f.detraccion, 'FM999,999,990.00'), to_char(c.detraccion, 'FM999,999,990.00'),
                            case when f.tesoreria then ' y sale de Tesorería' else ' y la revisa Logística' end)
           end, E'\n' order by c.id)
    into v_cambios
    from jsonb_to_recordset(v_facturas) f(id bigint, factura text, detraccion numeric, ordenes text, tesoreria boolean)
    join comprobantes c on c.id = f.id
   where c.anulado_at is not null or c.detraccion is distinct from f.detraccion;
  if v_cambios is not null and v_cambios is distinct from p_confirmado then
    raise exception 'Hay que confirmar el cambio. %', replace(v_cambios, E'\n', '. ')
      using errcode = 'DT001', detail = v_cambios;
  end if;
end;
$$;

create function public.definir_detraccion(p_item_ids bigint[], p_lleva boolean, p_codigo text default null, p_porcentaje numeric default null,
                                          p_confirmado text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform exigir_rol('CONTABILIDAD');
  perform fn_definir_detraccion(p_item_ids, p_lleva, p_codigo, p_porcentaje, p_confirmado);
end;
$$;

-- Aprobar un ítem con un código ya usado y otro % cambia el % de todos: pasa por la misma confirmación.
create function public.aprobar_item(p_id bigint, p_cuenta text, p_lleva boolean, p_codigo text default null, p_porcentaje numeric default null,
                                    p_confirmado text default null)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_s item_solicitudes%rowtype;
  v_item bigint;
begin
  perform exigir_rol('CONTABILIDAD');
  select * into v_s from item_solicitudes where id = p_id for update;
  if not found or v_s.estado <> 'POR_APROBAR' then
    raise exception 'Ese pedido ya se resolvió';
  end if;
  perform fn_exigir_cuenta(p_cuenta);
  if exists (select 1 from items where upper(descripcion) = v_s.descripcion) then
    raise exception 'Ya existe un ítem con esa descripción: rechaza el pedido';
  end if;
  insert into items (descripcion, unidad, rubro, tolerancia_pct, tipo_material, cuenta_contable)
  values (v_s.descripcion, v_s.unidad, v_s.rubro, v_s.tolerancia_pct, v_s.tipo_material, p_cuenta)
  returning id into v_item;
  perform fn_definir_detraccion(array[v_item], p_lleva, p_codigo, p_porcentaje, p_confirmado);
  update item_solicitudes set estado = 'APROBADA', item_id = v_item, resuelto_por = auth.uid(), resuelto_at = now() where id = p_id;
  perform fn_notificar_persona(v_s.pedido_por, 'ITEM_RESUELTO', format('Contabilidad aprobó el ítem %s', v_s.descripcion), null, fn_pantalla_items(v_s.pedido_rol));
  return v_item;
end;
$$;

revoke execute on function public.fn_definir_detraccion(bigint[], boolean, text, numeric, text) from public, anon, authenticated;
revoke execute on function public.definir_detraccion(bigint[], boolean, text, numeric, text),
  public.aprobar_item(bigint, text, boolean, text, numeric, text) from public, anon;
grant execute on function public.definir_detraccion(bigint[], boolean, text, numeric, text),
  public.aprobar_item(bigint, text, boolean, text, numeric, text) to authenticated;
