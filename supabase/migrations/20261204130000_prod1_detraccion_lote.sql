-- Contabilidad define la detracción de muchos ítems a la vez, cada uno con la suya (la plantilla de Excel).
-- Todo el lote se escribe antes de mirar las facturas y se confirma una sola vez: aplicado grupo por grupo, una factura quedaría
-- por momentos con distinta detracción (y se anularía) y un error a la mitad dejaría el archivo a medias.
-- La definición de uno o varios ítems con la misma detracción pasa a ser un lote: las reglas quedan en un solo lugar.

/** p_filas: [{id, lleva, codigo, pct}] */
create function public.fn_definir_detraccion_lote(p_filas jsonb, p_confirmado text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_filas jsonb;
  v_ids bigint[];
  v_afectados bigint[];
  v_antes jsonb;
  v_facturas jsonb;
  v_faltan text;
  v_en text;
  v_cambios text;
  v_dos text;
begin
  if p_filas is null or jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then
    raise exception 'Selecciona los ítems';
  end if;
  -- Normalizadas: sin código ni % si no lleva, y el % con dos decimales.
  select jsonb_agg(jsonb_build_object('id', f.id, 'lleva', f.lleva,
                                      'codigo', case when f.lleva then f.codigo end,
                                      'pct', case when f.lleva then round(f.pct, 2) end)),
         array_agg(f.id)
    into v_filas, v_ids
    from jsonb_to_recordset(p_filas) f(id bigint, lleva boolean, codigo text, pct numeric);
  if exists (select 1 from jsonb_to_recordset(v_filas) f(lleva boolean) where f.lleva is null) then
    raise exception 'Indica si lleva o no detracción';
  end if;
  if exists (select 1 from jsonb_to_recordset(v_filas) f(lleva boolean, codigo text) where f.lleva and (f.codigo is null or f.codigo !~ '^\d{3}$')) then
    raise exception 'Elige el código de detracción';
  end if;
  if exists (select 1 from jsonb_to_recordset(v_filas) f(lleva boolean, pct numeric) where f.lleva and (f.pct is null or f.pct <= 0 or f.pct >= 100)) then
    raise exception 'La detracción debe estar entre 0.01 y 99.99 %%';
  end if;
  select string_agg(codigo, ', ' order by codigo) into v_dos
    from (select f.codigo from jsonb_to_recordset(v_filas) f(lleva boolean, codigo text, pct numeric)
           where f.lleva group by f.codigo having count(distinct f.pct) > 1) x;
  if v_dos is not null then
    raise exception 'El código % va con dos porcentajes: es uno solo', v_dos;
  end if;
  -- De a una definición por vez: el % de un código es uno solo.
  perform pg_advisory_xact_lock(hashtext('definir_detraccion'));
  if (select count(*) from items where id = any (v_ids)) <> cardinality(v_ids) then
    raise exception 'Selecciona los ítems';
  end if;
  select array_agg(i.id) into v_afectados from items i
   where i.id = any (v_ids)
      or exists (select 1 from jsonb_to_recordset(v_filas) f(lleva boolean, codigo text, pct numeric)
                  where f.lleva and i.detraccion_codigo = f.codigo and i.detraccion_pct is distinct from f.pct);
  -- Antes de mirar: nadie factura ni paga esas órdenes mientras tanto (el mismo orden de bloqueo: orden y líneas).
  perform 1 from ordenes_compra o
    where (o.obra_id, o.numero) in (select l.obra_id, l.numero_oc from oc_items l join partidas p on p.id = l.partida_id
                                     where p.item_id = any (v_afectados))
    order by o.obra_id, o.numero for update;
  perform 1 from oc_items l join partidas p on p.id = l.partida_id where p.item_id = any (v_afectados) order by l.id for update of l;
  v_antes := fn_detraccion_antes(v_afectados);

  -- Completar el código: los que van juntos en una factura sin pagar, a la vez.
  select string_agg(distinct it.descripcion, ', '), string_agg(distinct c.serie || '-' || c.numero, ', ')
    into v_faltan, v_en
    from comprobantes c
    join oc_items l on l.comprobante_id = c.id
    join partidas p on p.id = l.partida_id
    join items it on it.id = p.item_id
   where c.id in (select (e ->> 'id')::bigint from jsonb_array_elements(v_antes) e)
     and it.lleva_detraccion and it.detraccion_codigo is null and it.id <> all (v_ids)
     and exists (select 1 from oc_items l2 join partidas p2 on p2.id = l2.partida_id join items i2 on i2.id = p2.item_id
                   join jsonb_to_recordset(v_filas) f(id bigint, lleva boolean, pct numeric) on f.id = i2.id
                  where l2.comprobante_id = c.id and f.lleva and f.pct = it.detraccion_pct
                    and i2.lleva_detraccion and i2.detraccion_codigo is null and i2.detraccion_pct = f.pct)
     -- Sin pagar, como en fn_detraccion_aplicar.
     and not exists (select 1 from pago_aplicaciones x where x.comprobante_id = c.id)
     and not exists (select 1 from asientos a where a.comprobante_id = c.id)
     and exists (select 1 from oc_items l3 join ordenes_compra o3 on o3.obra_id = l3.obra_id and o3.numero = l3.numero_oc
                  where l3.comprobante_id = c.id and o3.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA', 'ANULADA'));
  if v_faltan is not null then
    raise exception 'Marca también %: va en la factura % sin pagar y, con el código en uno solo, quedaría anulada. Si llevan códigos distintos, espera a que se pague', v_faltan, v_en;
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
  update items i set lleva_detraccion = f.lleva, detraccion_codigo = f.codigo, detraccion_pct = f.pct
    from jsonb_to_recordset(v_filas) f(id bigint, lleva boolean, codigo text, pct numeric)
   where i.id = f.id
     and (i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct) is distinct from (f.lleva, f.codigo, f.pct);
  update items i set detraccion_pct = f.pct
    from (select distinct codigo, pct from jsonb_to_recordset(v_filas) x(lleva boolean, codigo text, pct numeric) where lleva) f
   where i.detraccion_codigo = f.codigo and i.detraccion_pct is distinct from f.pct;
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

create or replace function public.fn_definir_detraccion(p_item_ids bigint[], p_lleva boolean, p_codigo text, p_pct numeric, p_confirmado text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform fn_definir_detraccion_lote(
    (select jsonb_agg(jsonb_build_object('id', x, 'lleva', p_lleva, 'codigo', p_codigo, 'pct', p_pct) order by x)
       from (select distinct unnest(p_item_ids) as x) t),
    p_confirmado);
end;
$$;

create function public.definir_detraccion_lote(p_filas jsonb, p_confirmado text default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform exigir_rol('CONTABILIDAD');
  perform fn_definir_detraccion_lote(p_filas, p_confirmado);
end;
$$;

revoke execute on function public.fn_definir_detraccion_lote(jsonb, text) from public, anon, authenticated;
revoke execute on function public.definir_detraccion_lote(jsonb, text) from public, anon;
grant execute on function public.definir_detraccion_lote(jsonb, text) to authenticated;
