-- Transporte de bienes por vía terrestre (027): SUNAT lo detrae cuando la operación pasa de S/ 400 (R.S. 073-2006, art. 2.1),
-- y su comprobante no puede incluir otras operaciones. Solo una factura cuyas líneas son todas 027 usa ese mínimo.

CREATE OR REPLACE FUNCTION public.fn_detraccion_sugerida(p_comprobante_id bigint)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case when c.tipo <> 'FACTURA'
              -- Una factura solo de transporte de bienes (027) lleva detracción desde más de S/ 400; las demás, desde el mínimo de Obras.
              or c.total <= case when bool_and(coalesce(i.detraccion_codigo, '') = '027') then least(400, (select detraccion_minimo from parametros))
                                 else (select detraccion_minimo from parametros) end
         then 0 else
    -- Al sol: de .50 para arriba sube.
    coalesce(round(c.total * sum(coalesce(l.parcial, 0) * coalesce(i.detraccion_pct, 0) / 100) / nullif(sum(coalesce(l.parcial, 0)), 0)), 0)
  end
    from comprobantes c
    left join v_oc_items_calc l on l.comprobante_id = c.id
    left join items i on i.id = l.item_id
   where c.id = p_comprobante_id
   group by c.id, c.tipo, c.total
$function$;

CREATE OR REPLACE FUNCTION public.fn_detraccion_antes(p_item_ids bigint[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'sug', fn_detraccion_sugerida(c.id), 'mezcla', fn_comprobante_mezcla(c.id)) order by c.id), '[]'::jsonb)
    from comprobantes c
   where c.tipo = 'FACTURA' and c.anulado_at is null and c.total > least(400, (select detraccion_minimo from parametros))
     and exists (select 1 from oc_items l join partidas p on p.id = l.partida_id where l.comprobante_id = c.id and p.item_id = any (p_item_ids))
$function$;

CREATE OR REPLACE FUNCTION public.fn_detraccion_aplicar(p_antes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
    -- Hasta el mínimo solo cuentan las de transporte: sin detracción antes ni ahora, no hay nada que mirar.
    if c.total <= (select detraccion_minimo from parametros) and v_sug = 0 and a.sug = 0 then continue; end if;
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
$function$;
