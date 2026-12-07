-- Contabilidad › Registro: de lo que está en Soluflex, qué se subió desde el ERP (y qué día) y qué ya estaba; y de lo que no
-- está, por qué. Sigue siendo una foto que solo escribe la carga por SQL.

alter table public.comprobante_soluflex alter column registro drop not null;
alter table public.comprobante_soluflex
  add column subido_el date,
  add column por_confirmar boolean not null default false,
  add column motivo text,
  -- Con registro, está en Soluflex; sin él, la fila solo dice por qué no se subió.
  add constraint comprobante_soluflex_estado_chk
    check ((registro is null) = (motivo is not null) and (registro is not null or (subido_el is null and not por_confirmar)));

-- La misma vista, con las columnas nuevas al final.
create or replace view public.v_registro_contable with (security_invoker = true) as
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
         s.registro is not null as en_soluflex, s.voucher as soluflex_voucher, s.periodo as soluflex_periodo,
         s.subido_el as soluflex_subido_el, coalesce(s.por_confirmar, false) as soluflex_por_confirmar, s.motivo as soluflex_motivo
    from documentos d
    join public.empresas e on e.id = d.empresa_id
    join public.proveedores pr on pr.id = d.proveedor_id
    left join public.comprobante_soluflex s on s.comprobante_id = d.comprobante_id;
