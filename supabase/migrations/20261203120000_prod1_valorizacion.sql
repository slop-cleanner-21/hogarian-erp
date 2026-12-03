-- N° de valorización de una OS: opcional, solo el número. Logística lo pone al crear la orden o en cualquier momento
-- (también pagada, recibida o histórica). No cambia montos, contrato ni PDF.
-- (`valorizacion_id` es de las valorizaciones del MVP, que prod 1 no usa.)

alter table public.ordenes_compra add column valorizacion_numero integer;
alter table public.ordenes_compra add constraint ordenes_compra_valorizacion_numero_check
  check (valorizacion_numero is null or (valorizacion_numero > 0 and tipo = 'OS'));
-- La tabla se lee por columnas.
grant select (valorizacion_numero) on public.ordenes_compra to authenticated;

create function public.poner_valorizacion(p_obra_id bigint, p_numero text, p_valorizacion integer)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_o ordenes_compra%rowtype;
begin
  perform exigir_rol('LOGISTICA');
  select * into v_o from ordenes_compra where obra_id = p_obra_id and numero = p_numero for update;
  if not found then
    raise exception 'La orden % no existe', p_numero;
  end if;
  if v_o.tipo <> 'OS' then
    raise exception 'El N° de valorización es de las órdenes de servicio';
  end if;
  if v_o.estado = 'ANULADA' then
    raise exception 'La orden % está anulada', p_numero;
  end if;
  if p_valorizacion is not null and p_valorizacion <= 0 then
    raise exception 'El N° de valorización es un número mayor que 0';
  end if;
  update ordenes_compra set valorizacion_numero = p_valorizacion where obra_id = p_obra_id and numero = p_numero;
end;
$$;
revoke execute on function public.poner_valorizacion(bigint, text, integer) from public, anon;
grant execute on function public.poner_valorizacion(bigint, text, integer) to authenticated;
