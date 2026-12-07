-- Contabilidad › Registro: todo lo que se hizo por el sistema, comprobante por comprobante (y lo de cada orden que aún no
-- tiene), y cuáles ya están en Soluflex.

-- 1. Lo que ya está en Soluflex ------------------------------------------------------------------------------------
-- Se carga desde las exportaciones de Soluflex, cruzando RUC, serie y número. Solo lo escribe esa carga.
create table public.comprobante_soluflex (
  comprobante_id bigint primary key references public.comprobantes (id) on delete cascade,
  registro text not null constraint comprobante_soluflex_registro_chk check (registro in ('COMPRAS', 'HONORARIOS')),
  voucher text,
  periodo text constraint comprobante_soluflex_periodo_chk check (periodo ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  -- Como está escrito allá, si no es igual.
  documento text,
  created_at timestamptz not null default now()
);
-- Hasta qué día se miró Soluflex, por empresa: lo que se registre allá después todavía no figura.
create table public.soluflex_cortes (
  empresa_id bigint primary key references public.empresas (id),
  fecha date not null
);

alter table public.comprobante_soluflex enable row level security;
alter table public.soluflex_cortes enable row level security;
revoke all on public.comprobante_soluflex, public.soluflex_cortes from anon, authenticated;
grant select on public.comprobante_soluflex, public.soluflex_cortes to authenticated;
create policy comprobante_soluflex_ver on public.comprobante_soluflex for select to authenticated
  using ((select public.rol_en('CONTABILIDAD')));
create policy soluflex_cortes_ver on public.soluflex_cortes for select to authenticated
  using ((select public.rol_en('CONTABILIDAD')));
create trigger audit_comprobante_soluflex after insert or delete or update on public.comprobante_soluflex
  for each row execute function public.fn_audit();
create trigger audit_soluflex_cortes after insert or delete or update on public.soluflex_cortes
  for each row execute function public.fn_audit();

-- 2. El registro ---------------------------------------------------------------------------------------------------
-- Una fila por comprobante vigente y una por cada orden (no anulada) con ítems sin comprobante.
create view public.v_registro_contable with (security_invoker = true) as
  with por_orden as (
    select c.id as comprobante_id, l.obra_id, l.numero_oc, coalesce(sum(l.parcial), 0) as parcial,
           array_agg(distinct l.rubro::text) as rubros, array_agg(distinct l.requerimiento) as requerimientos
      from public.v_oc_items_calc l
      left join public.comprobantes c on c.id = l.comprobante_id and c.anulado_at is null
     group by c.id, l.obra_id, l.numero_oc
  ),
  lineas as (
    select p.*, o.fecha, o.proveedor_id, o.historico, o.estado, ob.empresa_id,
           jsonb_build_object('obra_id', o.obra_id, 'obra', ob.nombre, 'numero', o.numero, 'tipo', o.tipo, 'estado', o.estado,
                              'rubros', p.rubros, 'requerimientos', p.requerimientos) as orden
      from por_orden p
      join public.ordenes_compra o on o.obra_id = p.obra_id and o.numero = p.numero_oc
      join public.obras ob on ob.id = o.obra_id
  ),
  documentos as (
    select 'C' || c.id as clave, c.id as comprobante_id, c.tipo::text as tipo, c.serie, c.numero, c.empresa_id, c.proveedor_id,
           c.fecha_emision, l.fecha_orden, pg.fecha_pago, c.total, c.retencion, c.detraccion,
           coalesce(pg.monto, 0) >= c.total - c.retencion - c.detraccion as pagado,
           -- Del Excel: ni el comprobante ni un pago suyo se registraron en el sistema.
           c.historico and not coalesce(pg.en_sistema, false) as historico,
           coalesce(l.ordenes, '[]'::jsonb) as ordenes
      from public.comprobantes c
      left join lateral (
        select min(x.fecha) as fecha_orden, jsonb_agg(x.orden order by x.obra_id, x.numero_oc) as ordenes
          from lineas x where x.comprobante_id = c.id
      ) l on true
      left join lateral (
        select max(p.fecha) as fecha_pago, sum(a.monto) as monto, bool_or(not p.historico) as en_sistema
          from public.pago_aplicaciones a join public.pagos p on p.id = a.pago_id
         where a.comprobante_id = c.id
      ) pg on true
     where c.anulado_at is null
    union all
    select 'O' || l.obra_id || '-' || l.numero_oc, null, null, null, null, l.empresa_id, l.proveedor_id,
           null, l.fecha, null, l.parcial, 0, 0, false, l.historico, jsonb_build_array(l.orden)
      from lineas l
     where l.comprobante_id is null and l.estado <> 'ANULADA'
  )
  select d.*, e.nombre as empresa, pr.razon_social as proveedor, pr.ruc_o_cod as ruc,
         s.comprobante_id is not null as en_soluflex, s.voucher as soluflex_voucher, s.periodo as soluflex_periodo
    from documentos d
    join public.empresas e on e.id = d.empresa_id
    join public.proveedores pr on pr.id = d.proveedor_id
    left join public.comprobante_soluflex s on s.comprobante_id = d.comprobante_id;
revoke all on public.v_registro_contable from anon;
grant select on public.v_registro_contable to authenticated;

-- 3. La observación también en un recibo en alerta sin pagar: se anota cómo se resolvió. ----------------------------
create or replace function public.observar_retencion(p_comprobante_id bigint, p_observacion text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_texto text := nullif(btrim(p_observacion), '');
begin
  perform exigir_rol('CONTABILIDAD');
  if not exists (select 1 from v_recibos_retencion where comprobante_id = p_comprobante_id and (pagado or alerta)) then
    raise exception 'La observación es para un recibo por honorarios pagado o en alerta';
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
