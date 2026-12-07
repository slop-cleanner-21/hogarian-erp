import { expect, test } from "./fixtures";
import { sql, sql1 } from "./lib";
import { como, lima, ordenPorPagar } from "./lib-4ta";

// Contabilidad › Registro (migración prod1_registro_contable): lo hecho por el sistema, comprobante por comprobante, con lo
// morado, cómo se resolvió y si ya está en Soluflex.

test.describe("@registro @contabilidad el registro de Contabilidad", () => {
  test("un recibo en alerta: se anota cómo se resolvió, se filtra y se ve si está en Soluflex", async ({ abrir, revisarPantalla }) => {
    const o = ordenPorPagar();
    const empresa = sql1(`select empresa_id from comprobantes where id = ${o.recibo}`);
    // Para decir «No está en Soluflex», la empresa tiene que haberse mirado allá.
    const corteNuevo = sql1(`select count(*) from soluflex_cortes where empresa_id = ${empresa}`) === "0";
    if (corteNuevo) sql(`insert into soluflex_cortes (empresa_id, fecha) values (${empresa}, '${lima()}')`);
    try {
      // Más de S/ 1,500 sin retención ni suspensión: en morado.
      sql(`update comprobantes set retencion = 0, retencion_informada = 0 where id = ${o.recibo}`);
      const con = await abrir("contabilidad", `/contabilidad/registro?q=${o.ruc}`);
      const ficha = con.locator("main li").filter({ has: con.getByRole("heading", { name: o.razon }) });
      await expect(ficha).toHaveCount(1);
      await expect(ficha).toHaveAttribute("data-alerta", "true");
      for (const texto of ["Recibo por honorarios E001-", `OS ${o.numero}`, "S/ 2,000.00", "Por pagar", "No está en Soluflex", "Sin suspensión de 4ta"])
        await expect(ficha).toContainText(texto);
      await revisarPantalla(con);

      await ficha.getByRole("button", { name: "Anotar cómo se resolvió" }).click();
      const hoja = con.getByRole("dialog", { name: "Cómo se resolvió" });
      await hoja.getByRole("textbox").fill("Logística pidió otro recibo con retención");
      await hoja.getByRole("button", { name: "Guardar" }).click();
      await expect(hoja).toBeHidden();
      await expect(ficha).toContainText("Logística pidió otro recibo con retención");
      expect(sql1(`select observacion from retencion_observaciones where comprobante_id = ${o.recibo}`)).toBe("Logística pidió otro recibo con retención");

      // Una detracción por revisar del mismo documento se anota aparte.
      sql(`insert into detraccion_alertas (comprobante_id, motivo, registrada, corresponde) values (${o.recibo}, 'CAMBIO', 0, 240)`);
      await con.reload();
      await expect(ficha).toContainText("Detracción registrada S/ 0.00, le corresponde S/ 240.00");
      await ficha.getByRole("button", { name: "Anotar cómo se resolvió" }).click();
      await hoja.getByRole("textbox").fill("El proveedor se autodetrajo");
      await hoja.getByRole("button", { name: "Guardar" }).click();
      await expect(hoja).toBeHidden();
      await expect(ficha).toContainText("El proveedor se autodetrajo");

      // Los filtros, y separar por obra con su suma.
      const ver = async (consulta: string, cuantos: number) => {
        await con.goto(`/contabilidad/registro?q=${o.ruc}&${consulta}`);
        await expect(con.getByRole("status", { name: "Resumen" }), consulta).toContainText(cuantos === 1 ? "1 documento" : `${cuantos} documentos`);
      };
      await ver("ver=problemas", 1);
      await ver("observacion=sin", 0);
      await ver("tipo=RXH&fecha=mes&rubro=MANO%20OBRA&requerimiento=regular&pago=pendiente", 1);
      await ver("tipo=FACTURA", 0);
      await ver("fecha=mesant", 0);
      await ver("fecha=mes&por=pago", 0);
      await ver("requerimiento=adicional", 0);
      await ver("origen=excel", 0);
      await ver("agrupar=obra", 1);
      await expect(con.getByRole("region", { name: `E2E SUSPENSION` })).toContainText("S/ 2,000.00");
      await revisarPantalla(con);

      // En Soluflex.
      await ver("ver=soluflex", 0);
      await ver("ver=falta", 1);
      // Lo que falta dice por qué, separado por motivo.
      await expect(ficha).toContainText("Sin evaluar para subir");
      sql(`insert into comprobante_soluflex (comprobante_id, motivo) values (${o.recibo}, 'Faltaba el contrato (al 30/11)')`);
      await ver("ver=falta", 1);
      await expect(con.getByRole("region", { name: "No está · Faltaba el contrato (al 30/11)" })).toContainText("S/ 2,000.00");
      await expect(ficha).toContainText("No está en Soluflex");
      await revisarPantalla(con);

      // Lo que subimos nosotros dice qué día; lo demás ya estaba.
      sql(`update comprobante_soluflex set registro = 'HONORARIOS', voucher = '000123', periodo = '2026-11', subido_el = '2026-12-02', motivo = null where comprobante_id = ${o.recibo}`);
      await ver("ver=falta", 0);
      await ver("ver=soluflex", 1);
      await expect(con.getByRole("region", { name: "Subido por nosotros el 02/12" })).toBeVisible();
      for (const texto of ["Subido por nosotros 02/12", "Voucher 000123 · 11/2026"]) await expect(ficha).toContainText(texto);
      await ver("soluflex=2026-12-02", 1);
      await ver("soluflex=antes", 0);
      sql(`update comprobante_soluflex set subido_el = null, por_confirmar = true where comprobante_id = ${o.recibo}`);
      await ver("soluflex=antes", 1);
      await ver("soluflex=dudoso", 1);
      await expect(ficha).toContainText("Ya estaba, por confirmar");
      await revisarPantalla(con);

      // Anulado su comprobante, la orden sigue en el registro sin él.
      const sinComprobante = como(
        "CONTABILIDAD",
        `select tipo is null, total, jsonb_array_length(ordenes) from v_registro_contable where proveedor_id = ${o.prov} and clave like 'O%'`,
        `update oc_items set comprobante_id = null where obra_id = ${o.obra};`,
      );
      expect(sinComprobante.at(-1)).toEqual(["t", "2000.00", "1"]);

      // Solo Contabilidad lee lo de Soluflex, y nadie lo escribe desde la app.
      expect(como("LOGISTICA", `select count(*) from comprobante_soluflex where comprobante_id = ${o.recibo}`).at(-1)).toEqual(["0"]);
      expect(() => como("CONTABILIDAD", `delete from comprobante_soluflex where comprobante_id = ${o.recibo}`)).toThrow(/permission denied/);
    } finally {
      if (corteNuevo) sql(`delete from soluflex_cortes where empresa_id = ${empresa}`);
      sql(`delete from detraccion_alertas where comprobante_id = ${o.recibo}; delete from retencion_observaciones where comprobante_id = ${o.recibo}`);
      o.borrar();
    }
  });
});
