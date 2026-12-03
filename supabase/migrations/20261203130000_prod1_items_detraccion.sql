-- Ítems y detracción: la define Contabilidad en el ítem, para todas las obras.
--
--   · El ítem «lleva» detracción (código SPOT y %), «no lleva», o está sin definir (= sin detracción). Dos ítems con el
--     mismo código tienen siempre el mismo %. La tabla `detracciones` (por obra) queda solo como historia: no se escribe.
--   · Los ítems nuevos se piden (Logística o Gerencia) y existen recién cuando Contabilidad los aprueba.
--   · Una orden y una factura llevan un solo código de detracción, o ninguno.
--   · La detracción se redondea al sol.
--   · Un cambio sobre facturas vigentes de más del mínimo: sin pagar, se recalcula, la orden sale de Tesorería y Logística
--     la revisa; si la factura quedó mezclando códigos, vuelve a Facturar; con pagos, queda «Por revisar» de Contabilidad.
--
-- (La rama `contabilidad` agrega `items.detraccion_codigo` sin «if not exists»: al traerla, hacerlo condicional.)

-- ============================================================ 1. el ítem
alter table public.items add column if not exists detraccion_codigo text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'items_detraccion_codigo_check') then
    alter table public.items add constraint items_detraccion_codigo_check check (detraccion_codigo ~ '^\d{3}$');
  end if;
end;
$$;
alter table public.items add column lleva_detraccion boolean;
alter table public.items add column detraccion_pct numeric(5, 2);
-- «Lleva» exige el %. El código puede faltar solo en las marcas que vienen de antes: Contabilidad lo completa.
alter table public.items add constraint items_detraccion_definida_check check (
  case when lleva_detraccion then detraccion_pct is not null and detraccion_pct > 0 and detraccion_pct < 100
       else detraccion_pct is null and detraccion_codigo is null end);

/** Lo que no se puede mezclar: el código del ítem; los que no llevan y los sin definir son lo mismo (ninguno). */
create function public.fn_detraccion_clave(p_lleva boolean, p_codigo text, p_pct numeric)
returns text
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select case when p_lleva then coalesce(p_codigo, 'sin código ' || p_pct) else '' end
$$;

create function public.fn_detraccion_texto(p_lleva boolean, p_codigo text, p_pct numeric)
returns text
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select case
    when p_lleva then format('detracción %s, %s %%', coalesce(p_codigo, 'sin código'), trim_scale(p_pct))
    when p_lleva is false then 'sin detracción'
    else 'sin definir por Contabilidad'
  end
$$;

-- ============================================================ 2. revisiones de Logística y alertas de Contabilidad
-- Facturas sin pagar cuya detracción cambió: la orden no avanza hasta que Logística la revise y avise al proveedor.
create table public.detraccion_revisiones (
  comprobante_id bigint primary key references public.comprobantes (id) on delete cascade,
  anterior numeric(14, 2) not null,
  nueva numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);

-- Facturas con pagos afectadas: no se tocan; Contabilidad anota qué se hizo.
create table public.detraccion_alertas (
  id bigint generated always as identity primary key,
  comprobante_id bigint not null references public.comprobantes (id) on delete cascade,
  motivo text not null check (motivo in ('CAMBIO', 'MEZCLADA')),
  registrada numeric(14, 2) not null,
  corresponde numeric(14, 2) not null,
  created_at timestamptz not null default now(),
  observacion text,
  revisada_at timestamptz,
  revisada_by uuid
);
create unique index detraccion_alertas_pendiente on public.detraccion_alertas (comprobante_id) where revisada_at is null;

alter table public.detraccion_revisiones enable row level security;
alter table public.detraccion_alertas enable row level security;
create policy detraccion_revisiones_ver on public.detraccion_revisiones for select to authenticated
  using ((select public.rol_en('LOGISTICA', 'TESORERIA', 'CONTABILIDAD', 'GERENCIA')));
create policy detraccion_alertas_ver on public.detraccion_alertas for select to authenticated
  using ((select public.rol_en('CONTABILIDAD')));
revoke insert, update, delete, truncate, references, trigger on public.detraccion_revisiones, public.detraccion_alertas from authenticated;
revoke all on public.detraccion_revisiones, public.detraccion_alertas from anon;
create trigger audit_detraccion_revisiones after insert or update or delete on public.detraccion_revisiones
  for each row execute function public.fn_audit();
create trigger audit_detraccion_alertas after insert or update or delete on public.detraccion_alertas
  for each row execute function public.fn_audit();

-- ============================================================ 3. un solo código por orden y por factura
create function public.fn_exigir_sin_mezcla(p_item_ids bigint[], p_que text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_detalle text;
begin
  if (select count(distinct fn_detraccion_clave(i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct))
        from items i where i.id = any (p_item_ids)) < 2 then
    return;
  end if;
  -- Un ejemplo de cada grupo; el que está sin definir dice a quién le toca.
  select string_agg(format('%s (%s)', descripcion, fn_detraccion_texto(lleva_detraccion, detraccion_codigo, detraccion_pct)), ' y ')
    into v_detalle
    from (select distinct on (fn_detraccion_clave(i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct))
                 i.descripcion, i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct
            from items i where i.id = any (p_item_ids)
           order by fn_detraccion_clave(i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct), i.lleva_detraccion nulls first, i.id) x;
  raise exception 'Ítems con distinta detracción van %: %', p_que, v_detalle;
end;
$$;

-- Las cargas del Excel, los históricos y la OS de retenciones (junta lo retenido de varias) no se revisan.
create function public.fn_orden_sin_mezcla()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if current_setting('app.skip_audit', true) = 'on' then return null; end if;
  if not exists (select 1 from ordenes_compra where obra_id = new.obra_id and numero = new.numero_oc
                  and not historico and not es_retencion and estado <> 'ANULADA') then
    return null;
  end if;
  perform fn_exigir_sin_mezcla(
    (select array_agg(p.item_id) from oc_items l join partidas p on p.id = l.partida_id
      where l.obra_id = new.obra_id and l.numero_oc = new.numero_oc),
    'en órdenes separadas');
  return null;
end;
$$;
create constraint trigger oc_items_sin_mezcla after insert on public.oc_items
  deferrable initially deferred for each row execute function public.fn_orden_sin_mezcla();

create function public.fn_factura_sin_mezcla()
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
  perform fn_exigir_sin_mezcla(
    (select array_agg(p.item_id) from oc_items l join partidas p on p.id = l.partida_id where l.comprobante_id = v_id),
    'en facturas separadas');
  return null;
end;
$$;
create constraint trigger oc_items_factura_sin_mezcla after update of comprobante_id on public.oc_items
  deferrable initially deferred for each row when (new.comprobante_id is not null and new.comprobante_id is distinct from old.comprobante_id)
  execute function public.fn_factura_sin_mezcla();
create constraint trigger comprobantes_sin_mezcla after update of tipo on public.comprobantes
  deferrable initially deferred for each row when (new.tipo = 'FACTURA' and old.tipo is distinct from new.tipo)
  execute function public.fn_factura_sin_mezcla();

create function public.fn_comprobante_mezcla(p_id bigint)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select count(distinct fn_detraccion_clave(i.lleva_detraccion, i.detraccion_codigo, i.detraccion_pct)) > 1
    from oc_items l join partidas p on p.id = l.partida_id join items i on i.id = p.item_id
   where l.comprobante_id = p_id
$$;

-- ============================================================ 4. lo que bloquea una revisión pendiente
create function public.fn_orden_espera_detraccion()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_factura text;
begin
  select c.serie || '-' || c.numero into v_factura
    from oc_items l join detraccion_revisiones r on r.comprobante_id = l.comprobante_id join comprobantes c on c.id = l.comprobante_id
   where l.obra_id = new.obra_id and l.numero_oc = new.numero
   limit 1;
  if v_factura is not null then
    raise exception 'Cambió la detracción de la factura %: Logística debe revisarla antes de enviar a Tesorería', v_factura;
  end if;
  return new;
end;
$$;
create trigger orden_espera_detraccion before update of estado on public.ordenes_compra
  for each row when (new.estado = 'EN_TESORERIA' and old.estado is distinct from new.estado)
  execute function public.fn_orden_espera_detraccion();

create function public.fn_pago_espera_detraccion()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if exists (select 1 from detraccion_revisiones where comprobante_id = new.comprobante_id) then
    raise exception 'Cambió la detracción de la factura: Logística debe revisarla antes del pago';
  end if;
  return new;
end;
$$;
create trigger pago_aplicaciones_espera_detraccion before insert on public.pago_aplicaciones
  for each row when (new.comprobante_id is not null) execute function public.fn_pago_espera_detraccion();

-- Una factura anulada (rechazo, orden anulada) ya no tiene nada que revisar.
create function public.fn_anulada_sin_revision()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  delete from detraccion_revisiones where comprobante_id = new.id;
  return null;
end;
$$;
create trigger comprobantes_anulada_sin_revision after update of anulado_at on public.comprobantes
  for each row when (new.anulado_at is not null and old.anulado_at is null)
  execute function public.fn_anulada_sin_revision();

-- Si Logística corrige la factura mientras tanto, la revisión sigue pendiente y muestra el monto que quedó.
create function public.fn_revision_al_dia()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  update detraccion_revisiones set nueva = new.detraccion where comprobante_id = new.id and nueva is distinct from new.detraccion;
  return null;
end;
$$;
create trigger comprobantes_revision_al_dia after update on public.comprobantes
  for each row when (new.detraccion is distinct from old.detraccion) execute function public.fn_revision_al_dia();

-- Igual que antes, y además espera la revisión de la detracción (sin error: la llama la app tras cada paso).
create or replace function public.enviar_si_lista(p_obra_id bigint, p_numero text)
returns boolean
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_o ordenes_compra%rowtype;
begin
  perform exigir_rol('LOGISTICA');
  select * into v_o from ordenes_compra where obra_id = p_obra_id and numero = p_numero;
  if not found or v_o.estado <> 'FACTURADA' then
    return false;
  end if;
  -- Las históricas no exigen contrato ni guía (pueden no tener archivos).
  if v_o.tipo = 'OS' and not v_o.historico and os_lleva_contrato(p_obra_id, p_numero) and not os_contrato_valido(p_obra_id, p_numero) then
    return false;
  end if;
  if v_o.tipo = 'OC' and v_o.requiere_guia and not v_o.historico and not exists (
       select 1 from guias where obra_id = p_obra_id and numero_oc = p_numero and estado in ('EMITIDA', 'ANULACION_PENDIENTE')) then
    return false;
  end if;
  if exists (select 1 from oc_items l join detraccion_revisiones r on r.comprobante_id = l.comprobante_id
              where l.obra_id = p_obra_id and l.numero_oc = p_numero) then
    return false;
  end if;
  perform enviar_a_tesoreria(p_obra_id, p_numero);
  return true;
end;
$$;

-- La factura se anula y sus órdenes vuelven a Facturar (como un rechazo por la factura).
create function public.fn_factura_a_facturar(p_id bigint, p_motivo text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_ordenes jsonb;
begin
  select jsonb_agg(distinct jsonb_build_object('obra_id', obra_id, 'numero', numero_oc)) into v_ordenes
    from oc_items where comprobante_id = p_id;
  update oc_items set comprobante_id = null where comprobante_id = p_id;
  update comprobantes set anulado_at = now(), anulado_motivo = p_motivo where id = p_id;
  update ordenes_compra o set estado = 'PRECIOS_CONFIRMADOS'
    from jsonb_to_recordset(coalesce(v_ordenes, '[]'::jsonb)) x(obra_id bigint, numero text)
   where o.obra_id = x.obra_id and o.numero = x.numero and o.estado in ('FACTURADA', 'EN_TESORERIA');
end;
$$;

-- ============================================================ 5. aplicar un cambio a las facturas vigentes
/** Cómo estaban antes del cambio las facturas vigentes de más del mínimo que tienen alguno de esos ítems. */
create function public.fn_detraccion_antes(p_item_ids bigint[])
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'sug', fn_detraccion_sugerida(c.id), 'mezcla', fn_comprobante_mezcla(c.id)) order by c.id), '[]'::jsonb)
    from comprobantes c
   where c.tipo = 'FACTURA' and c.anulado_at is null and c.total > (select detraccion_minimo from parametros)
     and exists (select 1 from oc_items l join partidas p on p.id = l.partida_id where l.comprobante_id = c.id and p.item_id = any (p_item_ids))
$$;

/** Después del cambio: cada factura sigue su caso y cada orden recibe un solo aviso. */
create function public.fn_detraccion_aplicar(p_antes jsonb)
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

    if (v_mezcla and not a.mezcla) then
      v_avisos := v_avisos || (select coalesce(jsonb_agg(jsonb_build_object('obra_id', obra_id, 'numero', numero_oc, 'caso', 1)), '[]'::jsonb)
                                 from oc_items where comprobante_id = c.id);
      v_salieron := v_salieron || (select coalesce(jsonb_agg(jsonb_build_object('obra_id', o.obra_id, 'numero', o.numero)), '[]'::jsonb)
                                     from ordenes_compra o where o.estado = 'EN_TESORERIA'
                                      and (o.obra_id, o.numero) in (select obra_id, numero_oc from oc_items where comprobante_id = c.id));
      perform fn_factura_a_facturar(c.id, 'Cambió la detracción: la factura juntaba ítems con distinta detracción');
    elsif v_sug is distinct from round(a.sug) and v_sug <> round(c.detraccion) then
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
      format(case r.caso when 1 then 'La %s %s volvió a Facturar: cambió la detracción'
                         when 2 then 'Cambió la detracción de la %s %s: revísala'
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

-- ============================================================ 6. las marcas de antes pasan al ítem
-- Cómo estaban las facturas con la regla por obra, antes de cambiar la fuente.
create temp table detraccion_de_antes as
  select public.fn_detraccion_antes((select coalesce(array_agg(distinct item_id), '{}') from public.detracciones)) as antes;

create or replace function public.fn_detraccion_sugerida(p_comprobante_id bigint)
returns numeric
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select case when c.tipo <> 'FACTURA' or c.total <= (select detraccion_minimo from parametros) then 0 else
    -- Al sol: de .50 para arriba sube.
    coalesce(round(c.total * sum(coalesce(l.parcial, 0) * coalesce(i.detraccion_pct, 0) / 100) / nullif(sum(coalesce(l.parcial, 0)), 0)), 0)
  end
    from comprobantes c
    left join v_oc_items_calc l on l.comprobante_id = c.id
    left join items i on i.id = l.item_id
   where c.id = p_comprobante_id
   group by c.id, c.tipo, c.total
$$;

update public.items i
   set lleva_detraccion = true, detraccion_pct = d.porcentaje
  from (select distinct on (item_id) item_id, porcentaje from public.detracciones order by item_id, updated_at desc) d
 where d.item_id = i.id;

select public.fn_detraccion_aplicar(antes) from detraccion_de_antes;
drop table detraccion_de_antes;

-- La detracción que escribe Logística (o la que se escala al corregir un total) también va al sol.
create function public.fn_detraccion_al_sol()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  if current_setting('app.skip_audit', true) = 'on' then return new; end if;
  if new.tipo = 'FACTURA' and not new.historico and (tg_op = 'INSERT' or new.detraccion is distinct from old.detraccion) then
    new.detraccion := least(round(new.detraccion), floor(new.total - new.retencion));
  end if;
  return new;
end;
$$;
-- «zz»: después de los demás disparadores que calculan la detracción.
create trigger comprobantes_zz_detraccion_sol before insert or update on public.comprobantes
  for each row execute function public.fn_detraccion_al_sol();

-- Gerencia ya no marca detracciones por obra (el mínimo sigue siendo suyo). La tabla queda como historia.
revoke execute on function public.guardar_detracciones(bigint, jsonb) from public, anon, authenticated;
revoke insert, update, delete on public.detracciones from anon, authenticated;

-- ============================================================ 7. definir la detracción y la cuenta (Contabilidad)
create function public.fn_definir_detraccion(p_item_ids bigint[], p_lleva boolean, p_codigo text, p_pct numeric)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pct numeric := round(p_pct, 2);
  v_afectados bigint[];
  v_antes jsonb;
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
  -- Todo el lote antes de mirar: dos ítems de una orden que cambian juntos no la dejan mezclada a medias.
  update items set lleva_detraccion = p_lleva,
                   detraccion_codigo = case when p_lleva then p_codigo end,
                   detraccion_pct = case when p_lleva then v_pct end
   where id = any (p_item_ids);
  if p_lleva then
    update items set detraccion_pct = v_pct where detraccion_codigo = p_codigo and detraccion_pct is distinct from v_pct;
  end if;
  perform fn_detraccion_aplicar(v_antes);
end;
$$;

create function public.definir_detraccion(p_item_ids bigint[], p_lleva boolean, p_codigo text default null, p_porcentaje numeric default null)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform exigir_rol('CONTABILIDAD');
  perform fn_definir_detraccion(p_item_ids, p_lleva, p_codigo, p_porcentaje);
end;
$$;

create function public.fn_exigir_cuenta(p_cuenta text)
returns void
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if p_cuenta is null or not exists (select 1 from cuentas_contables where codigo = p_cuenta) then
    raise exception 'Elige la cuenta contable';
  end if;
  if p_cuenta not like '9%' then
    raise exception 'Los ítems van a una cuenta de clase 9';
  end if;
end;
$$;

create function public.poner_cuenta_items(p_item_ids bigint[], p_cuenta text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform exigir_rol('CONTABILIDAD');
  perform fn_exigir_cuenta(p_cuenta);
  if p_item_ids is null or cardinality(p_item_ids) = 0 then
    raise exception 'Selecciona los ítems';
  end if;
  update items set cuenta_contable = p_cuenta where id = any (p_item_ids) and cuenta_contable is distinct from p_cuenta;
end;
$$;

-- ============================================================ 8. revisión de Logística y alertas
create function public.confirmar_detraccion(p_comprobante_id bigint, p_vista numeric, p_detraccion numeric)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rev detraccion_revisiones%rowtype;
  v_sug numeric;
  v_det numeric := round(coalesce(p_detraccion, 0));
  r record;
begin
  perform exigir_rol('LOGISTICA');
  perform 1 from ordenes_compra o
    where (o.obra_id, o.numero) in (select obra_id, numero_oc from oc_items where comprobante_id = p_comprobante_id)
    order by o.obra_id, o.numero for update;
  select * into v_rev from detraccion_revisiones where comprobante_id = p_comprobante_id for update;
  if not found then
    raise exception 'Esa factura no tiene un cambio de detracción por revisar';
  end if;
  if v_rev.nueva is distinct from p_vista then
    raise exception 'La detracción ahora es %: revisa y avisa otra vez', fn_soles(v_rev.nueva);
  end if;
  v_sug := fn_detraccion_sugerida(p_comprobante_id);
  if v_sug = 0 and v_det <> 0 then
    raise exception 'Esta factura ya no lleva detracción';
  end if;
  if v_sug > 0 and v_det <= 0 then
    raise exception 'Esta factura lleva detracción (%)', fn_soles(v_sug);
  end if;
  if v_det > (select total - retencion from comprobantes where id = p_comprobante_id) then
    raise exception 'La detracción no puede pasar del total';
  end if;
  update comprobantes set detraccion = v_det where id = p_comprobante_id;
  delete from detraccion_revisiones where comprobante_id = p_comprobante_id;
  -- Con lo demás completo, vuelve sola a Tesorería (una rechazada se reenvía con su nota).
  for r in
    select distinct obra_id, numero_oc from oc_items l where comprobante_id = p_comprobante_id
       and not exists (select 1 from rechazos x where x.obra_id = l.obra_id and x.numero = l.numero_oc and x.reenviado_at is null)
  loop
    perform enviar_si_lista(r.obra_id, r.numero_oc);
  end loop;
end;
$$;

create function public.devolver_factura_por_detraccion(p_comprobante_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  perform exigir_rol('LOGISTICA');
  perform 1 from ordenes_compra o
    where (o.obra_id, o.numero) in (select obra_id, numero_oc from oc_items where comprobante_id = p_comprobante_id)
    order by o.obra_id, o.numero for update;
  perform 1 from detraccion_revisiones where comprobante_id = p_comprobante_id for update;
  if not found then
    raise exception 'Esa factura no tiene un cambio de detracción por revisar';
  end if;
  if exists (select 1 from pago_aplicaciones where comprobante_id = p_comprobante_id) then
    raise exception 'La factura ya tiene pagos';
  end if;
  perform fn_factura_a_facturar(p_comprobante_id, 'Cambió la detracción: el proveedor emite otra factura');
end;
$$;

create function public.revisar_alerta_detraccion(p_id bigint, p_observacion text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_obs text := nullif(btrim(coalesce(p_observacion, '')), '');
begin
  perform exigir_rol('CONTABILIDAD');
  if v_obs is null or length(v_obs) > 500 then
    raise exception 'Escribe la observación (hasta 500 caracteres)';
  end if;
  update detraccion_alertas set observacion = v_obs, revisada_at = coalesce(revisada_at, now()), revisada_by = auth.uid()
   where id = p_id;
  if not found then
    raise exception 'La alerta no existe';
  end if;
end;
$$;

create view public.v_detraccion_alertas with (security_invoker = true) as
  select a.id, a.comprobante_id, a.motivo, a.registrada, a.corresponde, a.created_at, a.observacion, a.revisada_at,
         c.serie, c.numero, c.fecha_emision, c.total, p.razon_social as proveedor, p.ruc_o_cod as ruc,
         (select jsonb_agg(distinct jsonb_build_object('obra_id', o.obra_id, 'obra', ob.nombre, 'numero', o.numero, 'tipo', o.tipo))
            from oc_items l join ordenes_compra o on o.obra_id = l.obra_id and o.numero = l.numero_oc join obras ob on ob.id = o.obra_id
           where l.comprobante_id = c.id) as ordenes
    from detraccion_alertas a
    join comprobantes c on c.id = a.comprobante_id
    join proveedores p on p.id = c.proveedor_id;
revoke all on public.v_detraccion_alertas from anon;

-- ============================================================ 9. los ítems nuevos se piden
create table public.item_solicitudes (
  id bigint generated always as identity primary key,
  descripcion text not null check (length(descripcion) between 3 and 255),
  unidad text not null check (length(unidad) between 1 and 20),
  rubro public.rubro not null,
  tolerancia_pct numeric not null default 0 check (tolerancia_pct between 0 and 1),
  tipo_material text references public.tipos_material (codigo),
  estado text not null default 'POR_APROBAR' check (estado in ('POR_APROBAR', 'APROBADA', 'RECHAZADA', 'DESCARTADA')),
  motivo_rechazo text,
  pedido_por uuid default auth.uid(),
  -- Con qué rol se pidió: a su pantalla de ítems lleva el aviso.
  pedido_rol text default public.rol_actual(),
  pedido_at timestamptz not null default now(),
  resuelto_por uuid,
  resuelto_at timestamptz,
  item_id bigint references public.items (id) on delete set null
);
create unique index item_solicitudes_pendiente on public.item_solicitudes (descripcion) where estado = 'POR_APROBAR';
alter table public.item_solicitudes enable row level security;
create policy item_solicitudes_ver on public.item_solicitudes for select to authenticated
  using ((select public.rol_en('LOGISTICA', 'GERENCIA', 'CONTABILIDAD')));
revoke insert, update, delete, truncate, references, trigger on public.item_solicitudes from authenticated;
revoke all on public.item_solicitudes from anon;
create trigger audit_item_solicitudes after insert or update or delete on public.item_solicitudes
  for each row execute function public.fn_audit();

/** Un aviso a una persona (la que pidió), respetando lo que eligió. */
create function public.fn_notificar_persona(p_user uuid, p_tipo text, p_titulo text, p_cuerpo text, p_href text)
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $$
  insert into notificaciones (user_id, tipo, titulo, cuerpo, href, push)
  select u.id, p_tipo, p_titulo, nullif(btrim(coalesce(p_cuerpo, '')), ''), p_href, coalesce(pr.celular, true)
    from auth.users u
    left join aviso_preferencias pr on pr.user_id = u.id and pr.tipo = p_tipo
   where u.id = p_user and (u.banned_until is null or u.banned_until <= now()) and u.deleted_at is null and coalesce(pr.avisar, true)
$$;

create function public.fn_pantalla_items(p_rol text)
returns text
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select case when p_rol = 'GERENCIA' then '/gerencia/items' else '/logistica/items' end
$$;

create function public.pedir_item(
  p_descripcion text, p_unidad text, p_rubro public.rubro, p_tolerancia numeric default 0, p_tipo_material text default null,
  p_id bigint default null)
returns bigint
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_desc text := upper(regexp_replace(btrim(coalesce(p_descripcion, '')), '\s+', ' ', 'g'));
  v_unidad text := upper(btrim(coalesce(p_unidad, '')));
  v_tol numeric;
  v_s item_solicitudes%rowtype;
  v_id bigint;
begin
  perform exigir_rol('LOGISTICA', 'GERENCIA');
  if length(v_desc) < 3 then raise exception 'Ingresa la descripción'; end if;
  if v_unidad = '' then raise exception 'Ingresa la unidad'; end if;
  -- La tolerancia de sobreprecio la pone solo Gerencia.
  v_tol := case when rol_actual() = 'LOGISTICA' then 0 else coalesce(p_tolerancia, 0) end;
  if p_id is not null then
    select * into v_s from item_solicitudes where id = p_id for update;
    if not found or v_s.estado <> 'RECHAZADA' then
      raise exception 'Ese pedido ya no está rechazado';
    end if;
    if v_s.pedido_por is distinct from auth.uid() and rol_actual() <> 'ADMIN' then
      raise exception 'Lo corrige quien lo pidió';
    end if;
  end if;
  if exists (select 1 from items where upper(descripcion) = v_desc) then
    raise exception 'Ya existe un ítem con esa descripción';
  end if;
  if exists (select 1 from item_solicitudes where descripcion = v_desc and estado = 'POR_APROBAR') then
    raise exception 'Ese ítem ya está pedido y espera a Contabilidad';
  end if;
  if p_id is null then
    insert into item_solicitudes (descripcion, unidad, rubro, tolerancia_pct, tipo_material)
    values (v_desc, v_unidad, p_rubro, v_tol, p_tipo_material) returning id into v_id;
  else
    update item_solicitudes
       set descripcion = v_desc, unidad = v_unidad, rubro = p_rubro, tolerancia_pct = v_tol, tipo_material = p_tipo_material,
           estado = 'POR_APROBAR', motivo_rechazo = null, pedido_at = now(), pedido_rol = rol_actual(), resuelto_por = null, resuelto_at = null
     where id = p_id;
    v_id := p_id;
  end if;
  perform notificar('CONTABILIDAD', 'ITEM_POR_APROBAR', format('Ítem por aprobar: %s', v_desc), v_unidad, '/contabilidad/items');
  return v_id;
end;
$$;

create function public.aprobar_item(p_id bigint, p_cuenta text, p_lleva boolean, p_codigo text default null, p_porcentaje numeric default null)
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
  perform fn_definir_detraccion(array[v_item], p_lleva, p_codigo, p_porcentaje);
  update item_solicitudes set estado = 'APROBADA', item_id = v_item, resuelto_por = auth.uid(), resuelto_at = now() where id = p_id;
  perform fn_notificar_persona(v_s.pedido_por, 'ITEM_RESUELTO', format('Contabilidad aprobó el ítem %s', v_s.descripcion), null, fn_pantalla_items(v_s.pedido_rol));
  return v_item;
end;
$$;

create function public.rechazar_item(p_id bigint, p_motivo text)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_s item_solicitudes%rowtype;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
begin
  perform exigir_rol('CONTABILIDAD');
  if v_motivo is null then
    raise exception 'Escribe el motivo del rechazo';
  end if;
  select * into v_s from item_solicitudes where id = p_id for update;
  if not found or v_s.estado <> 'POR_APROBAR' then
    raise exception 'Ese pedido ya se resolvió';
  end if;
  update item_solicitudes set estado = 'RECHAZADA', motivo_rechazo = v_motivo, resuelto_por = auth.uid(), resuelto_at = now() where id = p_id;
  perform fn_notificar_persona(v_s.pedido_por, 'ITEM_RESUELTO', format('Contabilidad rechazó el ítem %s', v_s.descripcion), v_motivo, fn_pantalla_items(v_s.pedido_rol));
end;
$$;

create function public.descartar_item_solicitud(p_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_s item_solicitudes%rowtype;
begin
  perform exigir_rol('LOGISTICA', 'GERENCIA');
  select * into v_s from item_solicitudes where id = p_id for update;
  if not found or v_s.estado not in ('POR_APROBAR', 'RECHAZADA') then
    raise exception 'Ese pedido ya se resolvió';
  end if;
  if v_s.pedido_por is distinct from auth.uid() and rol_actual() <> 'ADMIN' then
    raise exception 'Lo descarta quien lo pidió';
  end if;
  update item_solicitudes set estado = 'DESCARTADA', resuelto_por = auth.uid(), resuelto_at = now() where id = p_id;
end;
$$;

-- La base ya no deja crear ítems directo.
drop policy items_insert on public.items;
revoke insert on public.items from anon, authenticated;

-- ============================================================ 10. permisos
revoke execute on function
  public.fn_detraccion_clave(boolean, text, numeric), public.fn_detraccion_texto(boolean, text, numeric),
  public.fn_exigir_sin_mezcla(bigint[], text), public.fn_orden_sin_mezcla(), public.fn_factura_sin_mezcla(),
  public.fn_comprobante_mezcla(bigint), public.fn_orden_espera_detraccion(), public.fn_pago_espera_detraccion(),
  public.fn_anulada_sin_revision(), public.fn_revision_al_dia(), public.fn_factura_a_facturar(bigint, text), public.fn_detraccion_antes(bigint[]),
  public.fn_detraccion_aplicar(jsonb), public.fn_detraccion_al_sol(),
  public.fn_definir_detraccion(bigint[], boolean, text, numeric), public.fn_exigir_cuenta(text),
  public.fn_notificar_persona(uuid, text, text, text, text), public.fn_pantalla_items(text)
  from public, anon, authenticated;
revoke execute on function
  public.definir_detraccion(bigint[], boolean, text, numeric), public.poner_cuenta_items(bigint[], text),
  public.confirmar_detraccion(bigint, numeric, numeric), public.devolver_factura_por_detraccion(bigint),
  public.revisar_alerta_detraccion(bigint, text),
  public.pedir_item(text, text, public.rubro, numeric, text, bigint),
  public.aprobar_item(bigint, text, boolean, text, numeric), public.rechazar_item(bigint, text),
  public.descartar_item_solicitud(bigint)
  from public, anon;
grant execute on function
  public.definir_detraccion(bigint[], boolean, text, numeric), public.poner_cuenta_items(bigint[], text),
  public.confirmar_detraccion(bigint, numeric, numeric), public.devolver_factura_por_detraccion(bigint),
  public.revisar_alerta_detraccion(bigint, text),
  public.pedir_item(text, text, public.rubro, numeric, text, bigint),
  public.aprobar_item(bigint, text, boolean, text, numeric), public.rechazar_item(bigint, text),
  public.descartar_item_solicitud(bigint)
  to authenticated;
