-- Las órdenes que ya existen pueden quedar juntando detracciones distintas (decisión de José Luis): la regla de no mezclar rige
-- al crear la orden. Cuando Contabilidad define o cambia una detracción, ninguna factura se anula por eso: la que está sin pagar
-- se recalcula (por línea) y la revisa Logística, y Contabilidad ve esas órdenes en Por revisar › Mezcladas.

create or replace function public.fn_factura_sin_mezcla()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_id bigint;
begin
  if current_setting('app.skip_audit', true) = 'on' then return null; end if;
  v_id := case when tg_table_name = 'oc_items' then (to_jsonb(new) ->> 'comprobante_id')::bigint else (to_jsonb(new) ->> 'id')::bigint end;
  if v_id is null or not exists (
       select 1 from comprobantes c where c.id = v_id and c.tipo = 'FACTURA' and not c.historico and c.anulado_at is null
          and not exists (select 1 from oc_items l join ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
                           where l.comprobante_id = c.id and o.es_retencion)) then
    return null;
  end if;
  -- Una orden que ya mezcla existía antes de que Contabilidad definiera sus ítems (al crearla no se deja): se factura junta.
  -- Lo que no se junta es lo de órdenes distintas.
  if (select count(distinct (l.obra_id, l.numero_oc)) from oc_items l where l.comprobante_id = v_id) < 2 then
    return null;
  end if;
  perform fn_exigir_sin_mezcla(
    (select array_agg(p.item_id) from oc_items l join partidas p on p.id = l.partida_id where l.comprobante_id = v_id),
    'en facturas separadas');
  return null;
end;
$$;

create or replace function public.fn_detraccion_aplicar(p_antes jsonb)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  a record;
  c comprobantes%rowtype;
  v_sug numeric;
  v_mezcla boolean;
  v_pagos boolean;
  v_cerrada boolean;
  v_nueva numeric;
  v_avisos jsonb := '[]'::jsonb;
  v_salieron jsonb := '[]'::jsonb;
  v_alertas int := 0;
  r record;
begin
  for a in select * from jsonb_to_recordset(p_antes) x(id bigint, sug numeric, mezcla boolean) order by id loop
    select * into c from comprobantes where id = a.id for update;
    if not found or c.anulado_at is not null then continue; end if;
    v_sug := fn_detraccion_sugerida(c.id);
    v_mezcla := fn_comprobante_mezcla(c.id);
    v_pagos := exists (select 1 from pago_aplicaciones where comprobante_id = c.id)
            or exists (select 1 from asientos where comprobante_id = c.id);
    v_cerrada := not exists (select 1 from oc_items l join ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
                              where l.comprobante_id = c.id and o.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA', 'ANULADA'));

    -- «Igual» es al sol: lo registrado antes con céntimos no es un cambio.
    if v_pagos or v_cerrada then
      -- Las históricas ya pagadas no cambian ni alertan.
      if c.historico and v_cerrada then continue; end if;
      if v_sug = round(c.detraccion) and not v_mezcla then
        delete from detraccion_alertas where comprobante_id = c.id and revisada_at is null;
      elsif v_sug is distinct from round(a.sug) or (v_mezcla and not a.mezcla) then
        insert into detraccion_alertas (comprobante_id, motivo, registrada, corresponde)
        values (c.id, case when v_mezcla then 'MEZCLADA' else 'CAMBIO' end, c.detraccion, v_sug)
        on conflict (comprobante_id) where revisada_at is null
        do update set motivo = excluded.motivo, registrada = excluded.registrada, corresponde = excluded.corresponde, created_at = now();
        v_alertas := v_alertas + 1;
        v_avisos := v_avisos || (select coalesce(jsonb_agg(jsonb_build_object('obra_id', obra_id, 'numero', numero_oc, 'caso', 3)), '[]'::jsonb)
                                   from oc_items where comprobante_id = c.id);
      end if;
      continue;
    end if;

    -- Sin pagar. Que quede juntando detracciones no la anula: la orden ya existía.
    if v_sug is distinct from round(a.sug) and v_sug <> round(c.detraccion) then
      v_salieron := v_salieron || (select coalesce(jsonb_agg(jsonb_build_object('obra_id', o.obra_id, 'numero', o.numero)), '[]'::jsonb)
                                     from ordenes_compra o where o.estado = 'EN_TESORERIA'
                                      and (o.obra_id, o.numero) in (select obra_id, numero_oc from oc_items where comprobante_id = c.id));
      update ordenes_compra o set estado = 'FACTURADA'
       where o.estado = 'EN_TESORERIA' and (o.obra_id, o.numero) in (select obra_id, numero_oc from oc_items where comprobante_id = c.id);
      update comprobantes set detraccion = least(v_sug, total - retencion) where id = c.id returning detraccion into v_nueva;
      insert into detraccion_revisiones (comprobante_id, anterior, nueva) values (c.id, c.detraccion, v_nueva)
      on conflict (comprobante_id) do update set nueva = excluded.nueva, created_at = now();
      v_avisos := v_avisos || (select coalesce(jsonb_agg(jsonb_build_object('obra_id', obra_id, 'numero', numero_oc, 'caso', 2)), '[]'::jsonb)
                                 from oc_items where comprobante_id = c.id);
    end if;
  end loop;

  -- Un aviso por orden, con el caso más serio.
  for r in
    select o.obra_id, o.numero, o.tipo, min(x.caso) as caso, (select nombre from obras where id = o.obra_id) as obra
      from jsonb_to_recordset(v_avisos) x(obra_id bigint, numero text, caso int)
      join ordenes_compra o on o.obra_id = x.obra_id and o.numero = x.numero
     group by o.obra_id, o.numero, o.tipo
     order by o.obra_id, o.numero
  loop
    perform notificar('LOGISTICA', 'DETRACCION_CAMBIO',
      format(case r.caso when 2 then 'Cambió la detracción de la %s %s: revísala'
                         else 'Cambió la detracción de la %s %s, ya con pago' end, r.tipo, r.numero),
      r.obra, format('/logistica/ordenes/%s/%s?tipo=%s', r.obra_id, r.numero, r.tipo));
  end loop;
  for r in
    select distinct o.obra_id, o.numero, o.tipo, (select nombre from obras where id = o.obra_id) as obra
      from jsonb_to_recordset(v_salieron) x(obra_id bigint, numero text)
      join ordenes_compra o on o.obra_id = x.obra_id and o.numero = x.numero
  loop
    perform notificar('TESORERIA', 'DETRACCION_CAMBIO', format('La %s %s salió de Tesorería: cambió su detracción', r.tipo, r.numero),
      r.obra, '/tesoreria');
  end loop;
  if v_alertas > 0 then
    perform notificar('CONTABILIDAD', 'DETRACCION_REVISAR',
      format('Detracción por revisar: %s %s con pagos', v_alertas, case when v_alertas = 1 then 'factura' else 'facturas' end),
      null, '/contabilidad/por-revisar');
  end if;
end;
$$;

create or replace function public.fn_definir_detraccion_lote(p_filas jsonb, p_confirmado text default null)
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

  -- Todo el lote antes de mirar las facturas: cada una cambia una sola vez.
  update items i set lleva_detraccion = f.lleva, detraccion_codigo = f.codigo, detraccion_pct = f.pct
    from jsonb_to_recordset(v_filas) f(id bigint, lleva boolean, codigo text, pct numeric)
   where i.id = f.id
     and (i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct) is distinct from (f.lleva, f.codigo, f.pct);
  update items i set detraccion_pct = f.pct
    from (select distinct codigo, pct from jsonb_to_recordset(v_filas) x(lleva boolean, codigo text, pct numeric) where lleva) f
   where i.detraccion_codigo = f.codigo and i.detraccion_pct is distinct from f.pct;
  perform fn_detraccion_aplicar(v_antes);

  -- Facturas con otra detracción: sin confirmarlo, no queda nada (tampoco los avisos).
  select string_agg(
           format('Factura %s (%s): la detracción pasa de S/ %s a S/ %s%s', f.factura, f.ordenes,
                  to_char(f.detraccion, 'FM999,999,990.00'), to_char(c.detraccion, 'FM999,999,990.00'),
                  case when f.tesoreria then ' y sale de Tesorería' else ' y la revisa Logística' end), E'\n' order by c.id)
    into v_cambios
    from jsonb_to_recordset(v_facturas) f(id bigint, factura text, detraccion numeric, ordenes text, tesoreria boolean)
    join comprobantes c on c.id = f.id
   where c.detraccion is distinct from f.detraccion;
  if v_cambios is not null and v_cambios is distinct from p_confirmado then
    raise exception 'Hay que confirmar el cambio. %', replace(v_cambios, E'\n', '. ')
      using errcode = 'DT001', detail = v_cambios;
  end if;
end;
$$;

-- Las órdenes que juntan ítems con distinta detracción. Las históricas ya pagadas no entran.
create view public.v_ordenes_mezcladas with (security_invoker = true) as
  with mezcladas as materialized (
    select o.obra_id, o.numero
      from ordenes_compra o
      join oc_items l on l.obra_id = o.obra_id and l.numero_oc = o.numero
      join partidas p on p.id = l.partida_id
      join items i on i.id = p.item_id
     where o.estado <> 'ANULADA' and not o.es_retencion
       and (not o.historico or o.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA'))
     group by o.obra_id, o.numero
    having count(distinct fn_detraccion_clave(i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct)) > 1
  )
  select o.obra_id, ob.nombre as obra, o.numero, o.tipo, o.estado, o.historico,
         o.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA') as abierta,
         pr.razon_social as proveedor, pr.ruc_o_cod as ruc, g.total, g.grupos, c.comprobantes, c.solo_recibo
    from mezcladas m
    join ordenes_compra o on o.obra_id = m.obra_id and o.numero = m.numero
    join obras ob on ob.id = o.obra_id
    left join proveedores pr on pr.id = o.proveedor_id
    cross join lateral (
      select sum(x.monto) as total,
             jsonb_agg(jsonb_build_object('lleva', x.lleva, 'codigo', x.codigo, 'pct', x.pct, 'monto', x.monto, 'items', x.items)
                       order by x.codigo nulls last, x.lleva nulls last) as grupos
        from (select i.lleva_detraccion as lleva, i.detraccion_codigo as codigo, i.detraccion_pct as pct,
                     coalesce(sum(l.parcial), 0) as monto, jsonb_agg(i.descripcion order by i.descripcion) as items
                from v_oc_items_calc l
                join items i on i.id = l.item_id
               where l.obra_id = m.obra_id and l.numero_oc = m.numero
               group by 1, 2, 3) x
    ) g
    cross join lateral (
      select coalesce(jsonb_agg(distinct jsonb_build_object('tipo', f.tipo, 'serie', f.serie, 'numero', f.numero, 'detraccion', f.detraccion))
                        filter (where f.id is not null), '[]'::jsonb) as comprobantes,
             -- Todo con recibo (u otro que no es factura): no lleva detracción.
             bool_and(f.id is not null and f.tipo <> 'FACTURA') as solo_recibo
        from oc_items l
        left join comprobantes f on f.id = l.comprobante_id
       where l.obra_id = m.obra_id and l.numero_oc = m.numero
    ) c;

revoke all on public.v_ordenes_mezcladas from anon;
revoke insert, update, delete, truncate, references, trigger on public.v_ordenes_mezcladas from authenticated;
grant select on public.v_ordenes_mezcladas to authenticated;
grant execute on function public.fn_detraccion_clave(boolean, text, numeric) to authenticated;
