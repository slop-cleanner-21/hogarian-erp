import type { Page } from "@playwright/test";
import { sql, sql1, sqlScript, uidDe } from "./lib";

// Ayudas de las pruebas de la retención de 4ta (suspensión y retenciones).

export const lima = (dias = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(Date.now() + dias * 86_400_000));
export const al_azar = () => Math.floor(Math.random() * 9_000_000 + 1_000_000);
export const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Una sentencia como ese rol, dentro de una transacción que se revierte (o `fin`: "commit"). `antes` corre como postgres. */
export const como = (rol: string, sentencia: string, antes = "", fin: "rollback" | "commit" = "rollback") =>
  sqlScript(`begin; ${antes}
    select set_config('request.jwt.claims', json_build_object('sub', '${uidDe(rol)}', 'role', 'authenticated')::text, true) is null;
    set local role authenticated;
    ${sentencia};
    ${fin};`);

/** Proveedor, obra y una OS en Tesorería con su recibo por honorarios de S/ 2,000 (retención de 8 %). */
export function ordenPorPagar() {
  const n = al_azar();
  const ruc = `201${n}0`.padEnd(11, "0").slice(0, 11);
  const razon = `E2E SUSPENSION ${n}`;
  const empresa = sql1("select id from empresas order by id limit 1");
  const item = sql1("select id from items where rubro = 'MANO OBRA' order by id limit 1");
  const prov = sql1(`insert into proveedores (ruc_o_cod, razon_social, comprobante_habitual) values ('${ruc}', '${razon}', 'RXH') returning id`);
  const obra = sql1(`insert into obras (id, empresa_id, nombre, presupuesto_estado) values (-${n}, ${empresa}, 'E2E SUSPENSION ${n}', 'PUBLICADO') returning id`);
  const partida = sql1(`insert into partidas (obra_id, codigo, etapa, requerimiento, item_id, cantidad, pu)
    select ${obra}, 'E2E-4TA-${n}', (select codigo from etapas order by orden limit 1), 'REGULAR', ${item}, 100, 100 returning id`);
  const numero = `E2E-${n}`;
  const recibo = sql1(`insert into comprobantes (empresa_id, proveedor_id, tipo, serie, numero, fecha_emision, total, retencion, archivo_path)
    values (${empresa}, ${prov}, 'RXH', 'E001', '${n}', current_date, 2000, 160, 'e2e/suspension.pdf') returning id`);
  sql(`insert into ordenes_compra (obra_id, numero, tipo, proveedor_id, estado, comprobante_tipo, fecha_inicio, cotizacion_estado)
         values (${obra}, '${numero}', 'OS', ${prov}, 'EMITIDA', 'RXH', current_date, 'RECIBIDA');
       insert into oc_items (obra_id, numero_oc, partida_id, cantidad, pu_cotizado) values (${obra}, '${numero}', ${partida}, 20, 100);
       update ordenes_compra set estado = 'PRECIOS_CONFIRMADOS' where obra_id = ${obra};
       update oc_items set comprobante_id = ${recibo} where obra_id = ${obra};
       update ordenes_compra set estado = 'FACTURADA' where obra_id = ${obra};
       update ordenes_compra set estado = 'EN_TESORERIA' where obra_id = ${obra};`);
  return {
    ruc,
    razon,
    prov,
    obra,
    numero,
    recibo,
    retencion: () => sql(`select retencion, retencion_informada from comprobantes where id = ${recibo}`)[0],
    constancias: () => sql(`select estado, coalesce(motivo, '') from constancias_4ta where proveedor_id = ${prov} order by id`),
    /** Tesorería la paga en la base; se revierte, salvo con "commit". */
    pagar: (fin?: "commit") =>
      como(
        "TESORERIA",
        `select pagar_documento(${obra}, '${numero}', null, current_date, 'BCP', 'E2E${n}',
           (select saldo from v_por_pagar where obra_id = ${obra} and numero = '${numero}'), 'pagos/e2e/${n}.pdf', 'voucher.pdf') > 0`,
        "",
        fin,
      ).at(-1),
    borrar: () =>
      sql(`delete from notificaciones where titulo like '%${razon}' or href like '%/${obra}/%' or href like '%${ruc}%';
           create temp table e2e_pagos as select distinct pago_id as id from pago_aplicaciones where comprobante_id = ${recibo};
           delete from pago_aplicaciones where comprobante_id = ${recibo}; delete from pagos where id in (select id from e2e_pagos);
           delete from cotizacion_accesos where obra_id = ${obra};
           update oc_items set comprobante_id = null where obra_id = ${obra};
           delete from comprobantes where id = ${recibo};
           delete from oc_items where obra_id = ${obra}; delete from ordenes_compra where obra_id = ${obra};
           delete from partidas where obra_id = ${obra}; delete from obra_etapas where obra_id = ${obra}; delete from obras where id = ${obra};
           delete from proveedores where id = ${prov};`),
  };
}

/** Tesorería llena el pago y abre la confirmación; no confirma. */
export async function llenarPago(page: Page, operacion = "E2E") {
  await page.getByRole("button", { name: "Banco", exact: true }).click();
  await page.getByRole("listbox", { name: "Banco" }).getByRole("option", { name: "BCP", exact: true }).click();
  await page.getByRole("textbox", { name: "N° de operación", exact: true }).fill(operacion);
  await page.getByLabel("Archivos del voucher").setInputFiles("tests/e2e/archivos/ariant.png");
  await page.getByRole("button", { name: "Aprobar pago" }).click();
  return page.getByRole("dialog", { name: "¿Aprobar pago?" });
}

/** La constancia puesta directo en la base (sin usuario no exige el archivo): deja una por aprobar. */
export const ponerConstancia = (prov: string, fecha = lima(-1)) =>
  sql(`update proveedores set suspension_4ta_fecha = '${fecha}', suspension_4ta_path = 'proveedores/e2e/constancia.pdf' where id = ${prov}`);

/** Como Contabilidad la aprueba, pero directo en la base. */
export const aprobarConstancia = (prov: string) =>
  sql(`update constancias_4ta set estado = 'APROBADA', resuelta_at = now() where proveedor_id = ${prov} and estado = 'POR_APROBAR'`);
