import { expect, test } from "./fixtures";
import { sql, sql1 } from "./lib";
import { como, ordenPorPagar } from "./lib-4ta";

// N° de valorización de una OS (migración prod1_valorizacion): opcional, solo el número, en cualquier momento.

const poner = (o: { obra: string; numero: string }, valor: number | "null") => `select poner_valorizacion(${o.obra}, '${o.numero}', ${valor}) is not null`;

test.describe("@valorizacion el N° de valorización de una OS", () => {
  test("la base: solo Logística, solo en OS, mayor que 0, y no cambia nada más", () => {
    const o = ordenPorPagar();
    const guardado = () => sql1(`select coalesce(valorizacion_numero::text, '') from ordenes_compra where obra_id = ${o.obra}`);
    try {
      expect(() => como("TESORERIA", poner(o, 3))).toThrow(/No tienes permiso/);
      expect(() => como("GERENCIA", poner(o, 3))).toThrow(/No tienes permiso/);
      expect(() => como("LOGISTICA", poner(o, 0))).toThrow(/mayor que 0/);
      expect(como("LOGISTICA", `${poner(o, 3)}; select valorizacion_numero from ordenes_compra where obra_id = ${o.obra}`).at(-1)?.[0]).toBe("3");
      // En una pagada o histórica también.
      sql(`update ordenes_compra set estado = 'PAGADA', historico = true where obra_id = ${o.obra}`);
      expect(como("LOGISTICA", `${poner(o, 12)}; select valorizacion_numero from ordenes_compra where obra_id = ${o.obra}`).at(-1)).toEqual(["12"]);
      sql(`update ordenes_compra set estado = 'ANULADA', motivo_anulacion = 'E2E', historico = false where obra_id = ${o.obra}`);
      expect(() => como("LOGISTICA", poner(o, 3))).toThrow(/está anulada/);
      sql(`update ordenes_compra set estado = 'EN_TESORERIA', motivo_anulacion = null where obra_id = ${o.obra}`);
      expect(() => sql(`update ordenes_compra set tipo = 'OC', comprobante_tipo = null, fecha_inicio = null, valorizacion_numero = 2 where obra_id = ${o.obra}`)).toThrow(/valorizacion_numero_check/);
      expect(guardado()).toBe("");
    } finally {
      o.borrar();
    }
  });

  test("Logística la pone desde la orden y se ve en la lista, en el pago y en la consulta", async ({ abrir }) => {
    const o = ordenPorPagar();
    try {
      const log = await abrir("logistica", `/logistica/ordenes/${o.obra}/${o.numero}?tipo=OS`);
      await log.getByRole("button", { name: "Poner la valorización" }).click();
      await log.getByRole("textbox", { name: "Valorización" }).fill("a7");
      await log.getByRole("button", { name: "Guardar la valorización" }).click();
      await expect(log.getByRole("button", { name: "Cambiar la valorización" })).toBeVisible();
      expect(sql1(`select valorizacion_numero from ordenes_compra where obra_id = ${o.obra}`)).toBe("7");

      await log.goto(`/logistica?tipo=OS&tab=todas&q=${o.numero}`);
      await expect(log.getByRole("link", { name: new RegExp(o.numero) })).toContainText("Val. 7");

      const tes = await abrir("tesoreria", `/tesoreria/pago/${o.obra}/${o.numero}`);
      await expect(tes.getByText("Valorización", { exact: true })).toBeVisible();
      const ger = await abrir("gerencia", `/consulta/orden/${o.obra}/${o.numero}`);
      await expect(ger.getByText("Valorización", { exact: true })).toBeVisible();

      // Vacía, se quita.
      await log.goto(`/logistica/ordenes/${o.obra}/${o.numero}?tipo=OS`);
      await log.getByRole("button", { name: "Cambiar la valorización" }).click();
      await log.getByRole("textbox", { name: "Valorización" }).fill("");
      await log.getByRole("button", { name: "Guardar la valorización" }).click();
      await expect(log.getByRole("button", { name: "Poner la valorización" })).toBeVisible();
      expect(sql1(`select coalesce(valorizacion_numero::text, '') from ordenes_compra where obra_id = ${o.obra}`)).toBe("");
    } finally {
      o.borrar();
    }
  });
});
