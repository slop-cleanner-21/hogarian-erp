import { sql, sql1, sqlScript, uidDe } from "./lib";
import { al_azar } from "./lib-4ta";

// Ayudas de las pruebas de la detracción por ítem: cada una arma su obra, sus ítems y su orden, para no cambiarle la
// detracción a ítems que usan otras pruebas.

/** Como la define Contabilidad: lleva con su código y %, no lleva (false) o sin definir (null). */
export type Det = { codigo: string; pct: number } | false | null;

export const ponerDetraccion = (item: string, d: Det) =>
  sql(
    `update items set ${d ? `lleva_detraccion = true, detraccion_codigo = '${d.codigo}', detraccion_pct = ${d.pct}` : `lleva_detraccion = ${d === false ? "false" : "null"}, detraccion_codigo = null, detraccion_pct = null`} where id = ${item}`,
  );

const como = (rol: string) => `select set_config('request.jwt.claims', json_build_object('sub', '${uidDe(rol)}', 'role', 'authenticated')::text, true) is null;
  set local role authenticated;`;

/** Una sentencia como ese rol, que queda guardada. */
export const hacer = (rol: string, sentencia: string) => sqlScript(`begin; ${como(rol)} ${sentencia}; commit;`).slice(1);

/** Obra publicada con una partida de S/ 100 × 100 por ítem y una OC con precios confirmados de 20 de cada uno (S/ 2,000). */
export function armarOrden(detracciones: Det[]) {
  const n = al_azar();
  const razon = `E2E DETRACCION ${n}`;
  const ultimoAviso = sql1("select coalesce(max(id), 0) from notificaciones");
  const empresa = sql1("select id from empresas order by id limit 1");
  const prov = sql1(`insert into proveedores (ruc_o_cod, razon_social, comprobante_habitual) values ('${`202${n}0`.padEnd(11, "0").slice(0, 11)}', '${razon}', 'FACTURA') returning id`);
  const obra = sql1(`insert into obras (id, empresa_id, nombre, presupuesto_estado) values (-${n}, ${empresa}, '${razon}', 'PUBLICADO') returning id`);
  const descripciones = detracciones.map((_, k) => `E2E DET ${n} MATERIAL ${"ABC"[k]}`);
  const items = descripciones.map((d) => sql1(`insert into items (descripcion, unidad, rubro) values ('${d}', 'UND', 'MATERIAL') returning id`));
  const partidas = items.map((item, k) =>
    sql1(`insert into partidas (obra_id, codigo, etapa, requerimiento, item_id, cantidad, pu)
      select ${obra}, 'E2E-DET-${n}-${k}', (select codigo from etapas order by orden limit 1), 'REGULAR', ${item}, 100, 100 returning id`),
  );
  const numero = `E2E-${n}`;
  sql(`insert into ordenes_compra (obra_id, numero, tipo, proveedor_id, estado, cotizacion_estado, requiere_guia)
         values (${obra}, '${numero}', 'OC', ${prov}, 'EMITIDA', 'RECIBIDA', false);`);
  const lineas = partidas.map((p) => sql1(`insert into oc_items (obra_id, numero_oc, partida_id, cantidad, pu_cotizado) values (${obra}, '${numero}', ${p}, 20, 100) returning id`));
  sql(`update ordenes_compra set estado = 'PRECIOS_CONFIRMADOS' where obra_id = ${obra}`);
  // Después de armar la orden: así también se puede tener una anterior que mezcla.
  detracciones.forEach((d, k) => ponerDetraccion(items[k], d));
  let serie = 0;
  const o = {
    n,
    razon,
    prov,
    obra,
    numero,
    items,
    partidas,
    lineas,
    descripciones,
    /** registrar_comprobante de esas líneas (todas): la sentencia, para correrla como Logística. */
    factura: (total = 2000 * lineas.length, cuales = lineas, detraccion: number | null = null) =>
      `select registrar_comprobante(${prov}, 'FACTURA', 'F${String(++serie).padStart(3, "0")}', '${n}', current_date, ${total}, null, 'e2e/detraccion.pdf',
         array[${cuales.join(",")}]::bigint[], ${detraccion ?? "null"})`,
    /** Facturada y enviada a Tesorería, como hace la app. */
    facturar: () => {
      const id = hacer("LOGISTICA", o.factura())[0][0];
      hacer("LOGISTICA", `select enviar_si_lista(${obra}, '${numero}')`);
      return id;
    },
    estado: () => sql1(`select estado from ordenes_compra where obra_id = ${obra}`),
    comprobante: (id: string) => sql(`select detraccion, anulado_at is not null from comprobantes where id = ${id}`)[0],
    pagar: () =>
      hacer(
        "TESORERIA",
        `select pagar_documento(${obra}, '${numero}', null, current_date, 'BCP', 'E2E${n}',
           (select saldo from v_por_pagar where obra_id = ${obra} and numero = '${numero}'), 'pagos/e2e/${n}.pdf', 'voucher.pdf')`,
      ),
    borrar: () =>
      sql(`delete from notificaciones where titulo like '%${n}%' or cuerpo like '%${n}%' or href like '%/${obra}/%'
             or (id > ${ultimoAviso} and tipo = 'DETRACCION_REVISAR');
           create temp table e2e_comp as select distinct comprobante_id as id from oc_items where obra_id = ${obra} and comprobante_id is not null
             union select id from comprobantes where proveedor_id = ${prov};
           create temp table e2e_pagos as select distinct pago_id as id from pago_aplicaciones where comprobante_id in (select id from e2e_comp);
           delete from pago_aplicaciones where comprobante_id in (select id from e2e_comp); delete from pagos where id in (select id from e2e_pagos);
           delete from cotizacion_accesos where obra_id = ${obra};
           update oc_items set comprobante_id = null where obra_id = ${obra};
           delete from comprobantes where id in (select id from e2e_comp);
           delete from oc_items where obra_id = ${obra}; delete from ordenes_compra where obra_id = ${obra};
           delete from partidas where obra_id = ${obra}; delete from obra_etapas where obra_id = ${obra}; delete from obras where id = ${obra};
           delete from item_solicitudes where descripcion like 'E2E DET ${n}%';
           delete from items where descripcion like 'E2E DET ${n}%';
           delete from proveedores where id = ${prov};`),
  };
  return o;
}
