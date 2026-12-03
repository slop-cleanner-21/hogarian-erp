-- Prod 1: la suspensión de 4ta solo vale con el PDF de la constancia, y la aprueba Contabilidad.
--
--   - Contabilidad entra a prod 1 (aprueba constancias y consulta órdenes). Lo que el MVP le dejaba escribir y aquí no tiene
--     pantalla queda cerrado.
--   - Sin PDF no hay suspensión: no se guarda una nueva y las que ya estaban sin PDF dejan de aplicar (no se borran).
--   - Cada constancia queda en `constancias_4ta` con su estado. La que rige es la última cargada de cada año: la de 2027 no
--     cambia los recibos de 2026.
--   - Por aprobar o rechazada: los recibos se calculan como si la tuviera (sin retención) y todo avanza, salvo el pago, que la
--     base no deja hacer. Aprobada: se paga sin retención. Quitada: vuelve la retención.
--   - Se guarda la retención con la que se registró cada recibo, para avisar al proveedor si cambia.

-- 1. Contabilidad entra a prod 1. ---------------------------------------------------------------------------------------

create or replace function public.rol_prod1(p_rol text) returns boolean
language sql immutable set search_path = public, pg_temp
as $$ select p_rol in ('LOGISTICA', 'TESORERIA', 'GERENCIA', 'CONTABILIDAD', 'JEFE_OPERACIONES', 'OPERACIONES', 'ADMIN') $$;

-- Lo del MVP que Contabilidad recuperaría por la API sin tener pantalla: se cierra (y se vuelve a abrir solo para armar las
-- demos locales, scripts/demos-locales.sh). Al traer el módulo de Contabilidad completo: fn_cierre_mvp_contabilidad(false).
create or replace function public.fn_cierre_mvp_contabilidad(p_cerrar boolean) returns void
language plpgsql set search_path = public, pg_temp
as $$
declare
  f record;
  t record;
begin
  for f in
    select p.oid::regprocedure as firma from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('actualizar_periodo_anotacion', 'anular_orden_pago', 'asignar_cuenta_item', 'asignar_cuenta_items',
                         'cambiar_destino_igv', 'contabilizar_comprobante', 'contabilizar_pago', 'crear_orden_pago',
                         'emitir_guia', 'enviar_op_a_tesoreria')
  loop
    if p_cerrar then
      execute format('revoke execute on function %s from public, anon, authenticated', f.firma);
    else
      execute format('grant execute on function %s to authenticated', f.firma);
    end if;
  end loop;
  for t in
    select * from (values ('adjuntos', 'insert'), ('cuentas_contables', 'insert'), ('cuentas_contables', 'update'),
                          ('ordenes_pago', 'update')) as v(tabla, accion)
  loop
    execute format('drop policy if exists %I on public.%I', 'contabilidad_cerrada_' || t.accion, t.tabla);
    if p_cerrar then
      execute format('create policy %I on public.%I as restrictive for %s to authenticated %s',
                     'contabilidad_cerrada_' || t.accion, t.tabla, t.accion,
                     case t.accion
                       when 'insert' then 'with check ((select public.rol_actual()) is distinct from ''CONTABILIDAD'')'
                       else 'using ((select public.rol_actual()) is distinct from ''CONTABILIDAD'')'
                     end);
    end if;
  end loop;
end;
$$;
revoke execute on function public.fn_cierre_mvp_contabilidad(boolean) from public, anon, authenticated, service_role;
select public.fn_cierre_mvp_contabilidad(true);

-- Los avisos del MVP a Contabilidad que llevan a pantallas que prod 1 no tiene (guías por anular, órdenes de pago).
create or replace function public.fn_aviso_sin_pantalla() returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if new.href like '/contabilidad/guias%' or new.href like '/contabilidad/op/%' then
    return null;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_aviso_sin_pantalla() from public, anon, authenticated;
create trigger notificaciones_sin_pantalla before insert on public.notificaciones
  for each row execute function public.fn_aviso_sin_pantalla();

-- 2. Las constancias. ----------------------------------------------------------------------------------------------------

create table public.constancias_4ta (
  id bigint generated always as identity primary key,
  proveedor_id bigint not null references public.proveedores (id) on delete cascade,
  fecha date not null,
  path text not null,
  numero_operacion text,
  estado text not null default 'POR_APROBAR' check (estado in ('POR_APROBAR', 'APROBADA', 'RECHAZADA', 'ANULADA')),
  motivo text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  resuelta_at timestamptz,
  resuelta_por uuid,
  constraint constancias_4ta_motivo_chk check (estado <> 'RECHAZADA' or motivo is not null)
);
create index constancias_4ta_proveedor on public.constancias_4ta (proveedor_id, fecha);
create index constancias_4ta_path on public.constancias_4ta (path);
-- Solo la base las escribe (el disparador del proveedor y resolver_suspension_4ta): Logística no puede darse la aprobación.
alter table public.constancias_4ta enable row level security;
revoke all on public.constancias_4ta from anon, authenticated;
grant select on public.constancias_4ta to authenticated;
create policy constancias_4ta_ver on public.constancias_4ta for select to authenticated
  using ((select public.rol_en('LOGISTICA', 'TESORERIA', 'GERENCIA', 'CONTABILIDAD')));
create trigger audit_constancias_4ta after insert or delete or update on public.constancias_4ta
  for each row execute function public.fn_audit();

-- La de cada año: la última cargada.
create view public.v_constancias_4ta with (security_invoker = true) as
  select distinct on (c.proveedor_id, extract(year from c.fecha)) c.*
    from public.constancias_4ta c
   order by c.proveedor_id, extract(year from c.fecha), c.id desc;
revoke all on public.v_constancias_4ta from anon, authenticated;
grant select on public.v_constancias_4ta to authenticated;

-- Las que ya estaban con su PDF quedan por aprobar.
insert into public.constancias_4ta (proveedor_id, fecha, path, numero_operacion, created_by)
select p.id, p.suspension_4ta_fecha, p.suspension_4ta_path, p.suspension_4ta_operacion, null
  from public.proveedores p
 where p.suspension_4ta_fecha is not null and lower(p.suspension_4ta_path) like '%.pdf'
 order by p.id;

-- El PDF de una constancia no se borra ni se cambia por otro (no hay permiso para sobrescribir; sí para borrar lo propio).
create or replace function public.es_constancia_4ta(p_path text) returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$ select exists (select 1 from constancias_4ta c where c.path = p_path) $$;
revoke execute on function public.es_constancia_4ta(text) from public, anon;
grant execute on function public.es_constancia_4ta(text) to authenticated, service_role;
create policy constancias_4ta_no_borrar on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'documentos' or not public.es_constancia_4ta(name));

-- 3. Guardar la suspensión: solo con su PDF. -----------------------------------------------------------------------------

create or replace function public.fn_proveedor_suspension() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_s suspensiones_4ta%rowtype;
begin
  -- Un proveedor nuevo (o que recibe su RUC) toma la suspensión conocida: el código puede ser el RUC o el DNI de una persona.
  -- Queda sin PDF: no se aplica hasta que Logística suba la constancia.
  if new.suspension_4ta_fecha is null and (tg_op = 'INSERT' or new.ruc_o_cod is distinct from old.ruc_o_cod) then
    select * into v_s from suspensiones_4ta s
     where new.ruc_o_cod in (s.ruc, substr(s.ruc, 3, 8)) order by s.fecha desc limit 1;
    if found then
      new.suspension_4ta_fecha := v_s.fecha;
      new.suspension_4ta_operacion := v_s.numero_operacion;
      return new;
    end if;
  end if;
  if auth.uid() is null or new.suspension_4ta_fecha is null then
    return new;
  end if;
  -- Las que ya estaban sin PDF se pueden seguir editando mientras no se toque la suspensión.
  if tg_op = 'UPDATE'
     and new.suspension_4ta_fecha is not distinct from old.suspension_4ta_fecha
     and new.suspension_4ta_path is not distinct from old.suspension_4ta_path
     and new.suspension_4ta_operacion is not distinct from old.suspension_4ta_operacion then
    return new;
  end if;
  if lower(coalesce(new.suspension_4ta_path, '')) not like '%.pdf' then
    raise exception 'Falta la constancia de suspensión de 4ta categoría (PDF)';
  end if;
  if tg_op = 'INSERT' or new.suspension_4ta_path is distinct from old.suspension_4ta_path then
    if new.suspension_4ta_path not like 'proveedores/%'
       or not exists (select 1 from storage.objects
                       where bucket_id = 'documentos' and name = new.suspension_4ta_path and metadata ->> 'mimetype' = 'application/pdf') then
      raise exception 'Falta la constancia de suspensión de 4ta categoría (PDF)';
    end if;
  end if;
  if (tg_op = 'INSERT' or new.suspension_4ta_fecha is distinct from old.suspension_4ta_fecha) and new.suspension_4ta_fecha > current_date then
    raise exception 'La fecha de la constancia no puede ser futura';
  end if;
  return new;
end;
$$;

-- Cada archivo o fecha nuevos son una constancia por aprobar. Corre antes de recalcular las retenciones (los disparadores
-- AFTER van por orden alfabético: proveedor_constancias < proveedor_recalcula_retencion).
create or replace function public.fn_proveedor_constancias() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hoy date := (now() at time zone 'America/Lima')::date;
begin
  if tg_op = 'UPDATE' then
    if new.suspension_4ta_fecha is not distinct from old.suspension_4ta_fecha
       and new.suspension_4ta_path is not distinct from old.suspension_4ta_path then
      if new.suspension_4ta_operacion is distinct from old.suspension_4ta_operacion then
        update constancias_4ta set numero_operacion = new.suspension_4ta_operacion
         where id = (select k.id from v_constancias_4ta k
                      where k.proveedor_id = new.id and k.fecha = old.suspension_4ta_fecha and k.path = old.suspension_4ta_path);
      end if;
      return null;
    end if;
    -- La anterior deja de valer si se quitó (la del año en curso: las de años pasados quedan para sus recibos) o si solo se
    -- corrigió el año de su fecha.
    if (new.suspension_4ta_fecha is null and extract(year from old.suspension_4ta_fecha) = extract(year from v_hoy))
       or (new.suspension_4ta_path is not distinct from old.suspension_4ta_path
           and extract(year from new.suspension_4ta_fecha) <> extract(year from old.suspension_4ta_fecha)) then
      update constancias_4ta set estado = 'ANULADA', resuelta_at = now(), resuelta_por = auth.uid()
       where estado <> 'ANULADA'
         and id = (select k.id from v_constancias_4ta k
                    where k.proveedor_id = new.id and k.fecha = old.suspension_4ta_fecha and k.path = old.suspension_4ta_path);
    end if;
  end if;
  if new.suspension_4ta_fecha is not null and lower(coalesce(new.suspension_4ta_path, '')) like '%.pdf' then
    insert into constancias_4ta (proveedor_id, fecha, path, numero_operacion)
    values (new.id, new.suspension_4ta_fecha, new.suspension_4ta_path, new.suspension_4ta_operacion);
    perform notificar('CONTABILIDAD', 'SUSPENSION_POR_APROBAR', format('Suspensión de 4ta por aprobar · %s', new.razon_social),
                      null, '/contabilidad/suspensiones');
  end if;
  return null;
end;
$$;
revoke execute on function public.fn_proveedor_constancias() from public, anon, authenticated;
create trigger proveedor_constancias
  after insert or update of suspension_4ta_fecha, suspension_4ta_path, suspension_4ta_operacion, ruc_o_cod on public.proveedores
  for each row execute function public.fn_proveedor_constancias();

-- El 0 % no vuelve cuando la suspensión vence: solo una suspensión aprobada quita la retención.
create or replace function public.fn_proveedor_retencion_no_cero() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and new.retencion_4ta_pct = 0 and (tg_op = 'INSERT' or old.retencion_4ta_pct <> 0) then
    raise exception 'La retención de 4ta no puede ser 0 %%: solo una suspensión aprobada la quita';
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_proveedor_retencion_no_cero() from public, anon, authenticated;
create trigger proveedor_retencion_no_cero before insert or update of retencion_4ta_pct on public.proveedores
  for each row execute function public.fn_proveedor_retencion_no_cero();

-- 4. La retención con que se registró cada recibo (antes de recalcular). --------------------------------------------------

alter table public.comprobantes add column retencion_informada numeric(14, 2) not null default 0;
do $$
begin
  perform set_config('app.skip_audit', 'on', true);
  update public.comprobantes set retencion_informada = retencion where retencion <> 0;
  perform set_config('app.skip_audit', 'off', true);
end $$;

create or replace function public.fn_comprobante_retencion_informada() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT'
     or (new.tipo, new.total, new.fecha_emision, new.proveedor_id) is distinct from (old.tipo, old.total, old.fecha_emision, old.proveedor_id) then
    new.retencion_informada := new.retencion;
  elsif current_user in ('anon', 'authenticated') then
    -- Escrito directo por la API: no cambia (lo cambian las funciones de la base).
    new.retencion_informada := old.retencion_informada;
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_comprobante_retencion_informada() from public, anon, authenticated;
create trigger comprobantes_retencion_informada before insert or update on public.comprobantes
  for each row execute function public.fn_comprobante_retencion_informada();

-- 5. La retención: sin ella mientras rija una constancia no anulada. ------------------------------------------------------

create or replace function public.fn_retencion_4ta(p_proveedor_id bigint, p_tipo tipo_comprobante, p_fecha date, p_total numeric)
returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select case
           when p_tipo <> 'RXH' or not (p_total > 1500) then 0
           when exists (select 1 from v_constancias_4ta k
                         where k.proveedor_id = pr.id and k.estado <> 'ANULADA' and p_fecha > k.fecha
                           and extract(year from p_fecha) = extract(year from k.fecha)) then 0
           else round(p_total * coalesce(pr.retencion_4ta_pct, 8) / 100, 2)
         end
    from proveedores pr where pr.id = p_proveedor_id
$$;

-- 6. Lo que no se puede pagar todavía. -----------------------------------------------------------------------------------

-- Recibos sin pagar que van sin retención solo por una suspensión que Contabilidad no ha aprobado. La regla está aquí: la usan
-- el bloqueo del pago y las pantallas.
create view public.v_recibos_en_espera_4ta with (security_invoker = true) as
  select c.id as comprobante_id, c.proveedor_id, c.serie, c.numero, c.total, c.fecha_emision,
         l.obra_id, l.numero_oc, k.id as constancia_id, k.estado, k.motivo
    from public.comprobantes c
    join public.v_constancias_4ta k
      on k.proveedor_id = c.proveedor_id and k.estado in ('POR_APROBAR', 'RECHAZADA')
     and k.fecha < greatest(c.fecha_emision, (now() at time zone 'America/Lima')::date)
     and extract(year from k.fecha) = extract(year from greatest(c.fecha_emision, (now() at time zone 'America/Lima')::date))
   cross join lateral (select distinct i.obra_id, i.numero_oc from public.oc_items i where i.comprobante_id = c.id) l
    join public.ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc
   where c.tipo = 'RXH' and c.total > 1500 and c.retencion = 0 and c.anulado_at is null
     and o.estado not in ('PAGADA', 'EN_ENTREGA', 'RECIBIDA', 'ANULADA')
     and not exists (select 1 from public.pago_aplicaciones a where a.comprobante_id = c.id);
revoke all on public.v_recibos_en_espera_4ta from anon, authenticated;
grant select on public.v_recibos_en_espera_4ta to authenticated;

create or replace function public.fn_pago_espera_suspension() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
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
$$;
revoke execute on function public.fn_pago_espera_suspension() from public, anon, authenticated;
create trigger pago_aplicaciones_espera_suspension before insert on public.pago_aplicaciones
  for each row execute function public.fn_pago_espera_suspension();

-- Lo que detiene el pago de una orden (para decirlo en su pantalla).
create or replace function public.bloqueo_4ta_orden(p_obra_id bigint, p_numero text)
returns table (estado text, motivo text, proveedor_id bigint)
language sql stable security definer set search_path = public, pg_temp as $$
  select e.estado, e.motivo, e.proveedor_id from v_recibos_en_espera_4ta e
   where e.obra_id = p_obra_id and e.numero_oc = p_numero
     and (select rol_en('LOGISTICA', 'TESORERIA', 'GERENCIA', 'CONTABILIDAD'))
   order by (e.estado = 'RECHAZADA') desc
   limit 1
$$;
revoke execute on function public.bloqueo_4ta_orden(bigint, text) from public, anon;
grant execute on function public.bloqueo_4ta_orden(bigint, text) to authenticated, service_role;

-- En el link del proveedor: su retención aún no está definida.
create or replace function public.link_retencion_por_confirmar(p_token uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from link_vigente(p_token) v
                   join v_recibos_en_espera_4ta e on e.obra_id = v.obra_id and e.numero_oc = v.numero)
$$;
revoke execute on function public.link_retencion_por_confirmar(uuid) from public;
grant execute on function public.link_retencion_por_confirmar(uuid) to anon, authenticated, service_role;

-- 7. Contabilidad aprueba o rechaza. -------------------------------------------------------------------------------------

create or replace function public.resolver_suspension_4ta(p_id bigint, p_aprobar boolean, p_motivo text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v constancias_4ta%rowtype;
  v_motivo text := nullif(btrim(p_motivo), '');
  v_razon text;
  v_ruc text;
  v_pago text;
begin
  perform exigir_rol('CONTABILIDAD');
  if p_aprobar is null then
    raise exception 'Indica si se aprueba o se rechaza';
  end if;
  select * into v from constancias_4ta where id = p_id for update;
  if not found then
    raise exception 'La constancia no existe';
  end if;
  if v.estado <> 'POR_APROBAR' then
    raise exception 'Esa constancia ya se resolvió';
  end if;
  if exists (select 1 from constancias_4ta x
              where x.proveedor_id = v.proveedor_id and x.id > v.id and extract(year from x.fecha) = extract(year from v.fecha)) then
    raise exception 'Logística cargó otra constancia: revisa la nueva';
  end if;
  if not p_aprobar and v_motivo is null then
    raise exception 'Indica por qué se rechaza';
  end if;
  -- La orden que esperaba, antes de resolver (si es una sola, el aviso de Tesorería la abre).
  select case when count(distinct (e.obra_id, e.numero_oc)) = 1
              then format('/tesoreria/pago/%s/%s', min(e.obra_id), min(e.numero_oc)) end
    into v_pago from v_recibos_en_espera_4ta e where e.constancia_id = p_id;
  update constancias_4ta
     set estado = case when p_aprobar then 'APROBADA' else 'RECHAZADA' end,
         motivo = case when p_aprobar then null else v_motivo end,
         resuelta_at = now(), resuelta_por = auth.uid()
   where id = p_id;
  select razon_social, ruc_o_cod into v_razon, v_ruc from proveedores where id = v.proveedor_id;
  if p_aprobar then
    perform notificar('TESORERIA', 'SUSPENSION_APROBADA', format('Suspensión de 4ta aprobada · %s', v_razon), null,
                      coalesce(v_pago, '/tesoreria'));
    perform notificar('LOGISTICA', 'SUSPENSION_APROBADA', format('Suspensión de 4ta aprobada · %s', v_razon), null,
                      format('/logistica/proveedores?q=%s', v_ruc));
  else
    perform notificar('LOGISTICA', 'SUSPENSION_RECHAZADA', format('Suspensión de 4ta rechazada · %s', v_razon), v_motivo,
                      format('/logistica/proveedores?q=%s', v_ruc));
  end if;
end;
$$;
revoke execute on function public.resolver_suspension_4ta(bigint, boolean, text) from public, anon;
grant execute on function public.resolver_suspension_4ta(bigint, boolean, text) to authenticated, service_role;

-- 8. Los recibos que esperan su pago, con la regla nueva (vuelve la retención a los de suspensiones sin PDF). -------------
select public.fn_recalcular_retencion_4ta(null);
