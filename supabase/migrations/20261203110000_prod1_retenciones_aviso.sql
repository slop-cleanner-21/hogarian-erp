-- Prod 1: las retenciones de 4ta que mira Contabilidad y el aviso al proveedor cuando la suya cambia.
--
--   - Si un recibo sin pagar termina con una retención distinta de la que se registró (comprobantes.retencion_informada) y ya
--     está resuelta (no espera la aprobación de una suspensión), Logística avisa al proveedor y toca «Confirmar envío»: hasta
--     entonces la base no deja pagarlo. Si vuelve a cambiar, se pide de nuevo. Los pagados no cambian ni avisan.
--   - Contabilidad ve los recibos por honorarios; en alerta, los de más de S/ 1,500 sin retención y sin una suspensión
--     aprobada que cubra el día del pago (u hoy, sin pagar). En los pagados puede dejar una observación.

-- 1. El aviso pendiente. La regla está aquí: la usan el bloqueo del pago, el aviso a Logística y las pantallas. -----------

create view public.v_retencion_por_avisar with (security_invoker = true) as
  select c.id as comprobante_id, c.proveedor_id, c.serie, c.numero, c.total,
         c.retencion_informada as anterior, c.retencion as nueva, c.total - c.retencion - c.detraccion as neto,
         k.fecha as constancia_fecha, l.obra_id, l.numero_oc
    from public.comprobantes c
    cross join lateral (select distinct i.obra_id, i.numero_oc from public.oc_items i where i.comprobante_id = c.id) l
    join public.ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
    left join lateral (
      select x.fecha from public.v_constancias_4ta x
       where c.retencion = 0 and x.proveedor_id = c.proveedor_id and x.estado = 'APROBADA'
         and x.fecha < greatest(c.fecha_emision, (now() at time zone 'America/Lima')::date)
         and extract(year from x.fecha) = extract(year from greatest(c.fecha_emision, (now() at time zone 'America/Lima')::date))
    ) k on true
   where c.tipo = 'RXH' and c.anulado_at is null and c.retencion <> c.retencion_informada
     and o.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA', 'ANULADA')
     and not exists (select 1 from public.pago_aplicaciones a where a.comprobante_id = c.id)
     and not exists (select 1 from public.v_recibos_en_espera_4ta e where e.comprobante_id = c.id);
revoke all on public.v_retencion_por_avisar from anon, authenticated;
grant select on public.v_retencion_por_avisar to authenticated;

create or replace function public.fn_pago_espera_aviso_retencion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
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
$$;
revoke execute on function public.fn_pago_espera_aviso_retencion() from public, anon, authenticated;
create trigger pago_aplicaciones_espera_aviso before insert on public.pago_aplicaciones
  for each row execute function public.fn_pago_espera_aviso_retencion();

-- 2. Avisar a Logística cuando nace el aviso pendiente. ------------------------------------------------------------------

-- La cifra por la que ya se le avisó, para no repetirlo.
alter table public.comprobantes add column retencion_notificada numeric(14, 2);

create or replace function public.fn_notificar_retencion(p_comprobante_id bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v record;
begin
  select a.anterior, a.nueva, a.serie, a.numero, a.obra_id, a.numero_oc, p.razon_social into v
    from v_retencion_por_avisar a join proveedores p on p.id = a.proveedor_id
   where a.comprobante_id = p_comprobante_id
   order by a.obra_id, a.numero_oc
   limit 1;
  if not found then
    update comprobantes set retencion_notificada = null where id = p_comprobante_id and retencion_notificada is not null;
    return;
  end if;
  update comprobantes set retencion_notificada = v.nueva where id = p_comprobante_id and retencion_notificada is distinct from v.nueva;
  if found then
    perform notificar('LOGISTICA', 'RETENCION_CAMBIO', format('Cambió la retención de 4ta · %s', v.razon_social),
                      format('Recibo %s-%s: de %s a %s. Avisa al proveedor', v.serie, v.numero, fn_soles(v.anterior), fn_soles(v.nueva)),
                      format('/logistica/ordenes/%s/%s', v.obra_id, v.numero_oc));
  end if;
end;
$$;
revoke execute on function public.fn_notificar_retencion(bigint) from public, anon, authenticated;

-- Al final de la transacción: la retención y el estado de la constancia ya son los definitivos.
create or replace function public.fn_comprobante_avisa_retencion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fn_notificar_retencion(new.id);
  return null;
end;
$$;
revoke execute on function public.fn_comprobante_avisa_retencion() from public, anon, authenticated;
create constraint trigger comprobantes_avisa_retencion after update on public.comprobantes
  deferrable initially deferred for each row
  when (old.retencion is distinct from new.retencion or old.retencion_informada is distinct from new.retencion_informada
        or old.anulado_at is distinct from new.anulado_at)
  execute function public.fn_comprobante_avisa_retencion();

create or replace function public.fn_constancia_avisa_retencion() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id bigint;
begin
  for v_id in
    select c.id from comprobantes c
     where c.proveedor_id = new.proveedor_id and c.tipo = 'RXH' and c.anulado_at is null and c.retencion <> c.retencion_informada
  loop
    perform fn_notificar_retencion(v_id);
  end loop;
  return null;
end;
$$;
revoke execute on function public.fn_constancia_avisa_retencion() from public, anon, authenticated;
create constraint trigger constancias_avisa_retencion after update on public.constancias_4ta
  deferrable initially deferred for each row
  when (old.estado is distinct from new.estado)
  execute function public.fn_constancia_avisa_retencion();

-- 3. «Confirmar envío». --------------------------------------------------------------------------------------------------

-- Logística confirma que avisó al proveedor la retención `p_retencion`: si ya es otra, debe avisar de nuevo.
create or replace function public.confirmar_aviso_retencion(p_comprobante_id bigint, p_retencion numeric) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_nueva numeric;
  r record;
begin
  perform exigir_rol('LOGISTICA');
  -- El mismo orden de bloqueo que el pago: primero sus órdenes, luego el recibo.
  perform 1 from ordenes_compra o
    where (o.obra_id, o.numero) in (select i.obra_id, i.numero_oc from oc_items i where i.comprobante_id = p_comprobante_id)
    order by o.obra_id, o.numero for update;
  perform 1 from comprobantes where id = p_comprobante_id for update;
  select a.nueva into v_nueva from v_retencion_por_avisar a where a.comprobante_id = p_comprobante_id limit 1;
  if not found then
    raise exception 'Ese recibo no tiene un cambio de retención por avisar';
  end if;
  if p_retencion is null or round(p_retencion, 2) <> v_nueva then
    raise exception 'La retención ahora es %: vuelve a avisar al proveedor', fn_soles(v_nueva);
  end if;
  update comprobantes set retencion_informada = retencion where id = p_comprobante_id;
  -- Las órdenes que estaban en Tesorería y ya no tienen nada que las detenga.
  for r in
    select distinct o.obra_id, o.numero, o.tipo, ob.nombre as obra, p.razon_social
      from oc_items i
      join ordenes_compra o on o.obra_id = i.obra_id and o.numero = i.numero_oc
      join obras ob on ob.id = o.obra_id
      join proveedores p on p.id = o.proveedor_id
     where i.comprobante_id = p_comprobante_id and o.estado = 'EN_TESORERIA'
       and not exists (select 1 from v_recibos_en_espera_4ta e where e.obra_id = o.obra_id and e.numero_oc = o.numero)
       and not exists (select 1 from v_retencion_por_avisar a where a.obra_id = o.obra_id and a.numero_oc = o.numero)
  loop
    perform notificar('TESORERIA', 'POR_PAGAR', format('%s %s lista para pagar · %s', r.tipo, r.numero, r.obra),
                      format('%s · retención de 4ta avisada', r.razon_social), format('/tesoreria/pago/%s/%s', r.obra_id, r.numero));
  end loop;
end;
$$;
revoke execute on function public.confirmar_aviso_retencion(bigint, numeric) from public, anon;
grant execute on function public.confirmar_aviso_retencion(bigint, numeric) to authenticated, service_role;

-- 4. La lista de Contabilidad. -------------------------------------------------------------------------------------------

-- Cuándo se aprobó cada constancia: una aprobada que después se quita sigue cubriendo lo que se pagó mientras regía.
alter table public.constancias_4ta add column aprobada_at timestamptz;
update public.constancias_4ta set aprobada_at = resuelta_at where estado = 'APROBADA';

create or replace function public.fn_constancia_aprobada_at() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.estado = 'APROBADA' and (tg_op = 'INSERT' or old.estado <> 'APROBADA') then
    new.aprobada_at := coalesce(new.resuelta_at, now());
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_constancia_aprobada_at() from public, anon, authenticated;
create trigger constancias_aprobada_at before insert or update on public.constancias_4ta
  for each row execute function public.fn_constancia_aprobada_at();

create table public.retencion_observaciones (
  comprobante_id bigint primary key references public.comprobantes (id) on delete cascade,
  observacion text not null check (btrim(observacion) <> ''),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
alter table public.retencion_observaciones enable row level security;
revoke all on public.retencion_observaciones from anon, authenticated;
grant select on public.retencion_observaciones to authenticated;
create policy retencion_observaciones_ver on public.retencion_observaciones for select to authenticated
  using ((select public.rol_en('CONTABILIDAD')));
create trigger audit_retencion_observaciones after insert or delete or update on public.retencion_observaciones
  for each row execute function public.fn_audit();

-- Los recibos por honorarios vigentes. `alerta`: debería llevar retención y no la lleva; `causa` dice por qué no hay una
-- suspensión aprobada. Los históricos ya pagados no alertan.
create view public.v_recibos_retencion with (security_invoker = true) as
  select c.id as comprobante_id, c.serie, c.numero, c.fecha_emision, c.total, c.retencion, c.historico,
         c.proveedor_id, pr.razon_social as proveedor, pr.ruc_o_cod as ruc,
         ord.ordenes, ord.obra_ids, pg.fecha_pago, e.pagado,
         a.alerta,
         case
           when not a.alerta then null
           when k.estado in ('POR_APROBAR', 'RECHAZADA') then k.estado
           when k.estado = 'APROBADA' then 'AUN_NO_REGIA'
           when extract(year from pr.suspension_4ta_fecha) = extract(year from r.ref) and pr.suspension_4ta_path is null then 'FALTA_PDF'
           else 'SIN_SUSPENSION'
         end as causa,
         k.fecha as constancia_fecha, k.motivo as constancia_motivo,
         exists (select 1 from public.v_retencion_por_avisar v where v.comprobante_id = c.id) as por_avisar,
         ob.observacion
    from public.comprobantes c
    join public.proveedores pr on pr.id = c.proveedor_id
    left join lateral (
      select min(p.fecha) as fecha_pago, sum(x.monto) as monto
        from public.pago_aplicaciones x join public.pagos p on p.id = x.pago_id
       where x.comprobante_id = c.id
    ) pg on true
    cross join lateral (select coalesce(pg.monto, 0) >= c.total - c.retencion - c.detraccion as pagado) e
    -- El día que cuenta: el del pago; sin pagar, hoy (o la emisión, si es posterior).
    cross join lateral (
      select case when e.pagado then coalesce(pg.fecha_pago, c.fecha_emision)
                  else greatest(c.fecha_emision, (now() at time zone 'America/Lima')::date) end as ref
    ) r
    cross join lateral (
      select c.total > 1500 and c.retencion = 0 and not (c.historico and e.pagado)
             and not case
                   when e.pagado then exists (
                     select 1 from public.constancias_4ta x
                      where x.proveedor_id = c.proveedor_id and x.fecha < r.ref and extract(year from x.fecha) = extract(year from r.ref)
                        and (x.estado = 'APROBADA' or (x.estado = 'ANULADA' and x.aprobada_at is not null and x.resuelta_at::date >= r.ref)))
                   else exists (
                     select 1 from public.v_constancias_4ta x
                      where x.proveedor_id = c.proveedor_id and x.fecha < r.ref and extract(year from x.fecha) = extract(year from r.ref)
                        and x.estado = 'APROBADA')
                 end as alerta
    ) a
    left join lateral (
      select x.estado, x.fecha, x.motivo from public.v_constancias_4ta x
       where x.proveedor_id = c.proveedor_id and x.estado <> 'ANULADA' and extract(year from x.fecha) = extract(year from r.ref)
    ) k on a.alerta
    left join lateral (
      select jsonb_agg(jsonb_build_object('obra_id', o.obra_id, 'obra', obr.nombre, 'numero', o.numero, 'tipo', o.tipo, 'estado', o.estado)
                       order by o.obra_id, o.numero) as ordenes,
             array_agg(distinct o.obra_id) as obra_ids
        from (select distinct i.obra_id, i.numero_oc from public.oc_items i where i.comprobante_id = c.id) l
        join public.ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
        join public.obras obr on obr.id = o.obra_id
    ) ord on true
    left join public.retencion_observaciones ob on ob.comprobante_id = c.id
   where c.tipo = 'RXH' and c.anulado_at is null;
revoke all on public.v_recibos_retencion from anon, authenticated;
grant select on public.v_recibos_retencion to authenticated;

-- La observación de Contabilidad sobre un recibo pagado (vacía: se quita).
create or replace function public.observar_retencion(p_comprobante_id bigint, p_observacion text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_texto text := nullif(btrim(p_observacion), '');
begin
  perform exigir_rol('CONTABILIDAD');
  if not exists (select 1 from v_recibos_retencion where comprobante_id = p_comprobante_id and pagado) then
    raise exception 'La observación es para un recibo por honorarios pagado';
  end if;
  if v_texto is null then
    delete from retencion_observaciones where comprobante_id = p_comprobante_id;
    return;
  end if;
  if length(v_texto) > 500 then
    raise exception 'La observación no puede pasar de 500 caracteres';
  end if;
  insert into retencion_observaciones (comprobante_id, observacion) values (p_comprobante_id, v_texto)
  on conflict (comprobante_id) do update set observacion = excluded.observacion, updated_at = now(), updated_by = auth.uid();
end;
$$;
revoke execute on function public.observar_retencion(bigint, text) from public, anon;
grant execute on function public.observar_retencion(bigint, text) to authenticated, service_role;

-- 5. Los que ya quedaron distintos (al subir la suspensión con aprobación, los que recuperaron su retención). -------------
do $$
declare
  v_id bigint;
begin
  for v_id in select distinct comprobante_id from public.v_retencion_por_avisar loop
    perform public.fn_notificar_retencion(v_id);
  end loop;
end $$;
