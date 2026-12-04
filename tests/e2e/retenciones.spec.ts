import { expect, test } from "./fixtures";
import { borrarArchivos, sql, sql1, uidDe } from "./lib";
import { aprobarConstancia, como, lima, llenarPago, ordenPorPagar, ponerConstancia } from "./lib-4ta";

// Retenciones de 4ta (migración prod1_retenciones_aviso): si la de un recibo cambia, Logística se lo avisa al proveedor, y
// Tesorería lo ve antes de pagar (no impide el pago, prod1_pago_con_aviso); y la lista de Contabilidad con lo que va sin
// retención sin una suspensión aprobada.

const sinPrimeroDeEnero = () => test.skip(lima(-1).slice(0, 4) !== lima().slice(0, 4), "el 1 de enero no hay una fecha de ayer del mismo año");
const avisos = (o: { razon: string }, rol: string, tipo: string) =>
  sql1(`select count(*) from notificaciones where user_id = '${uidDe(rol)}' and tipo = '${tipo}' and titulo || coalesce(cuerpo, '') like '%${o.razon}%'`);
const porAvisar = (recibo: string) => sql(`select anterior, nueva, neto from v_retencion_por_avisar where comprobante_id = ${recibo}`);

/** La paga en la base como la carga (sin usuario): el pago, su aplicación y la orden. */
const dejarPagada = (o: ReturnType<typeof ordenPorPagar>, fecha = lima()) =>
  sql(`with p as (insert into pagos (empresa_id, fecha, banco, numero_operacion, monto)
         select empresa_id, '${fecha}', 'BCP', 'E2E', total - retencion from comprobantes where id = ${o.recibo} returning id, monto)
       insert into pago_aplicaciones (pago_id, comprobante_id, monto) select id, ${o.recibo}, monto from p;
       update ordenes_compra set estado = 'PAGADA' where obra_id = ${o.obra}`);

test.describe("@retenciones @contabilidad la retención de 4ta cambia: aviso al proveedor y lista de Contabilidad", () => {
  test("la base: nace al aprobarse, no impide el pago, solo Logística lo confirma y se pide otra vez si vuelve a cambiar", () => {
    sinPrimeroDeEnero();
    const o = ordenPorPagar();
    try {
      // Por aprobar: la retención ya es 0, pero todavía no está resuelta.
      ponerConstancia(o.prov);
      expect(o.retencion()).toEqual(["0.00", "160.00"]);
      expect(porAvisar(o.recibo)).toEqual([]);
      expect(avisos(o, "LOGISTICA", "RETENCION_CAMBIO")).toBe("0");

      aprobarConstancia(o.prov);
      expect(porAvisar(o.recibo)).toEqual([["160.00", "0.00", "2000.00"]]);
      expect(avisos(o, "LOGISTICA", "RETENCION_CAMBIO")).toBe("1");
      expect(o.pagar()).toEqual(["t"]);

      const confirmar = (cifra: number) => `select confirmar_aviso_retencion(${o.recibo}, ${cifra}) is not null`;
      expect(() => como("TESORERIA", confirmar(0))).toThrow(/No tienes permiso/);
      expect(() => como("CONTABILIDAD", confirmar(0))).toThrow(/No tienes permiso/);
      expect(() => como("LOGISTICA", confirmar(160))).toThrow(/La retención ahora es S\/ 0\.00/);
      // Escribir el recibo a mano no es posible: la API no cambia ninguna fila.
      expect(como("LOGISTICA", `with x as (update comprobantes set retencion_informada = 0 where id = ${o.recibo} returning 1) select count(*) from x`).at(-1)).toEqual(["0"]);
      expect(como("LOGISTICA", `${confirmar(0)}; select retencion_informada from comprobantes where id = ${o.recibo}`).at(-1)).toEqual(["0.00"]);
      expect(() => como("LOGISTICA", `${confirmar(0)}; ${confirmar(0)}`)).toThrow(/no tiene un cambio de retención/);

      // Quitada antes de avisar: vuelve a la que se le dijo, y no hay nada que avisar.
      sql(`update proveedores set suspension_4ta_fecha = null, suspension_4ta_path = null where id = ${o.prov}`);
      expect(o.retencion()).toEqual(["160.00", "160.00"]);
      expect(porAvisar(o.recibo)).toEqual([]);
      expect(o.pagar()).toEqual(["t"]);
    } finally {
      o.borrar();
    }
  });

  test("la base: al pagar, Logística se entera una sola vez, y solo si la retención cambió", () => {
    sinPrimeroDeEnero();
    const casos = [ordenPorPagar(), ordenPorPagar(), ordenPorPagar()];
    const [rechazada, yaAvisada, sinCambio] = casos;
    try {
      // Rechazada: va sin retención y el aviso nunca había salido.
      ponerConstancia(rechazada.prov);
      sql(`update constancias_4ta set estado = 'RECHAZADA', motivo = 'E2E', resuelta_at = now() where proveedor_id = ${rechazada.prov}`);
      expect(avisos(rechazada, "LOGISTICA", "RETENCION_CAMBIO")).toBe("0");
      expect(rechazada.pagar("commit")).toEqual(["t"]);
      expect(avisos(rechazada, "LOGISTICA", "RETENCION_CAMBIO")).toBe("1");

      // Aprobada y sin confirmar: el aviso ya salió al aprobarse; pagar no lo repite.
      ponerConstancia(yaAvisada.prov);
      aprobarConstancia(yaAvisada.prov);
      expect(avisos(yaAvisada, "LOGISTICA", "RETENCION_CAMBIO")).toBe("1");
      expect(yaAvisada.pagar("commit")).toEqual(["t"]);
      expect(avisos(yaAvisada, "LOGISTICA", "RETENCION_CAMBIO")).toBe("1");

      // Se paga con la retención que se le dijo.
      expect(sinCambio.pagar("commit")).toEqual(["t"]);
      expect(avisos(sinCambio, "LOGISTICA", "RETENCION_CAMBIO")).toBe("0");
    } finally {
      casos.forEach((o) => o.borrar());
    }
  });

  test("Logística avisa y confirma; mientras tanto Tesorería ve el aviso", async ({ abrir, revisarPantalla }) => {
    sinPrimeroDeEnero();
    const o = ordenPorPagar();
    try {
      ponerConstancia(o.prov);
      aprobarConstancia(o.prov);

      const tes = await abrir("tesoreria", `/tesoreria/pago/${o.obra}/${o.numero}`);
      await expect(tes.getByRole("status", { name: "Aviso del pago" })).toHaveText("Nueva retención sin avisar al proveedor");
      await expect(tes.getByRole("alert").filter({ hasText: "lo hace Logística" })).toBeVisible();
      await expect(tes.getByRole("textbox", { name: "N° de operación", exact: true })).toBeEnabled();
      await revisarPantalla(tes);

      const log = await abrir("logistica", `/logistica?tipo=OS&tab=todas&q=${encodeURIComponent(o.razon)}`);
      await expect(log.locator("main")).toContainText("Avisar retención");
      await log.goto(`/logistica/ordenes/${o.obra}/${o.numero}?tipo=OS`);
      const aviso = log.getByRole("region", { name: "Aviso de retención" });
      await expect(aviso).toContainText(/Retención antes\s*S\/ 160\.00/);
      await expect(aviso).toContainText(/Retención ahora\s*S\/ 0\.00/);
      await expect(aviso).toContainText(/Neto a pagar\s*S\/ 2,000\.00/);
      await revisarPantalla(log);
      // El mensaje de WhatsApp nombra el recibo, no el N° de la orden.
      await log.evaluate(() => (window.open = (u) => ((document.title = String(u)), null)));
      await aviso.getByRole("button", { name: "WhatsApp" }).click();
      const mensaje = decodeURIComponent(await log.title());
      expect(mensaje).toMatch(/la retención de 4ta de tu recibo E001-\d+.*cambia de S\/ 160\.00 a S\/ 0\.00\. Neto a pagar: S\/ 2,000\.00\. Motivo: tu suspensión de retenciones está aprobada/);
      expect(mensaje).not.toContain(o.numero);

      const con = await abrir("contabilidad", `/contabilidad/retenciones?q=${o.ruc}`);
      const ficha = con.locator("main li").filter({ has: con.getByRole("heading", { name: o.razon }) });
      await expect(ficha).toContainText("Logística aún no avisó al proveedor");
      // Con la suspensión aprobada no está en alerta.
      await expect(ficha).not.toHaveAttribute("data-alerta", "true");

      await aviso.getByRole("button", { name: "Confirmar envío" }).click();
      await expect(aviso).toHaveCount(0);
      expect(o.retencion()).toEqual(["0.00", "0.00"]);
      expect(avisos(o, "TESORERIA", "POR_PAGAR")).toBe("1");
      await tes.reload();
      await expect(tes.getByRole("status", { name: "Aviso del pago" })).toHaveCount(0);
      expect(o.pagar()).toEqual(["t"]);
    } finally {
      o.borrar();
    }
  });

  test("con la suspensión por aprobar, Tesorería paga igual y el recibo queda en alerta", async ({ abrir }) => {
    sinPrimeroDeEnero();
    const o = ordenPorPagar();
    try {
      ponerConstancia(o.prov);
      const tes = await abrir("tesoreria", `/tesoreria/pago/${o.obra}/${o.numero}`);
      const confirmar = await llenarPago(tes);
      // Antes de confirmar se repite el aviso.
      await expect(confirmar).toContainText("Suspensión de 4ta por aprobar: el recibo va sin retención");
      await confirmar.getByRole("button", { name: "Sí" }).click();
      await expect.poll(() => sql1(`select estado from ordenes_compra where obra_id = ${o.obra}`), { timeout: 15_000 }).toBe("PAGADA");
      expect(sql(`select alerta, causa, pagado from v_recibos_retencion where comprobante_id = ${o.recibo}`)[0]).toEqual(["t", "POR_APROBAR", "t"]);
      // Se pagó con otra retención que la que se le dijo al proveedor: Logística se entera.
      expect(avisos(o, "LOGISTICA", "RETENCION_CAMBIO")).toBe("1");
      expect(sql1(`select cuerpo || ' => ' || href from notificaciones where user_id = '${uidDe("LOGISTICA")}' and tipo = 'RETENCION_CAMBIO' and titulo like '%${o.razon}'`))
        .toMatch(new RegExp(`de S/ 160\\.00 a S/ 0\\.00.*Se pagó así.*/logistica/ordenes/${o.obra}/${o.numero}$`));
    } finally {
      const subidos = sql(`select name from storage.objects where bucket_id = 'documentos' and name like 'pagos/%/${o.obra}-${o.numero}/%'`).map((f) => f[0]);
      o.borrar();
      await borrarArchivos(subidos);
    }
  });

  test("Contabilidad: en alerta lo que va sin retención sin suspensión aprobada, con la causa y su observación", async ({ abrir, revisarPantalla }) => {
    sinPrimeroDeEnero();
    const o = ordenPorPagar();
    const fila = () => sql(`select alerta, coalesce(causa, ''), pagado from v_recibos_retencion where comprobante_id = ${o.recibo}`)[0];
    try {
      expect(fila()).toEqual(["f", "", "f"]);
      sql(`update comprobantes set retencion = 0, retencion_informada = 0 where id = ${o.recibo}`);
      expect(fila()).toEqual(["t", "SIN_SUSPENSION", "f"]);
      // Tocar la ficha recalcula (sin PDF vuelve la retención): se deja otra vez sin ella.
      sql(`update proveedores set suspension_4ta_fecha = '${lima(-1)}', suspension_4ta_operacion = '12345678', suspension_4ta_path = null where id = ${o.prov}`);
      expect(o.retencion()[0]).toBe("160.00");
      sql(`update comprobantes set retencion = 0, retencion_informada = 0 where id = ${o.recibo}`);
      expect(fila()).toEqual(["t", "FALTA_PDF", "f"]);
      ponerConstancia(o.prov, lima());
      sql(`update comprobantes set retencion = 0, retencion_informada = 0 where id = ${o.recibo}`);
      aprobarConstancia(o.prov);
      expect(fila()).toEqual(["t", "AUN_NO_REGIA", "f"]);
      sql(`delete from constancias_4ta where proveedor_id = ${o.prov};
           update proveedores set suspension_4ta_fecha = null, suspension_4ta_path = null, suspension_4ta_operacion = null where id = ${o.prov};
           update comprobantes set retencion = 0, retencion_informada = 0 where id = ${o.recibo}`);
      expect(() => como("CONTABILIDAD", `select observar_retencion(${o.recibo}, 'x')`)).toThrow(/recibo por honorarios pagado/);

      dejarPagada(o);
      expect(fila()).toEqual(["t", "SIN_SUSPENSION", "t"]);
      expect(() => como("LOGISTICA", `select observar_retencion(${o.recibo}, 'x')`)).toThrow(/No tienes permiso/);

      const con = await abrir("contabilidad", `/contabilidad/retenciones?estado=ALERTA&q=${o.ruc}`);
      const ficha = con.locator("main li").filter({ has: con.getByRole("heading", { name: o.razon }) });
      await expect(ficha).toHaveAttribute("data-alerta", "true");
      await expect(ficha).toContainText("Sin retención");
      await expect(ficha).toContainText("Sin suspensión de 4ta");
      await expect(ficha.getByRole("link", { name: new RegExp(o.numero) })).toBeVisible();
      await revisarPantalla(con);
      await ficha.getByRole("button", { name: "Agregar observación" }).click();
      const hoja = con.getByRole("dialog", { name: "Observación" });
      await hoja.getByRole("textbox").fill("Declarado en Soluflex");
      await hoja.getByRole("button", { name: "Guardar" }).click();
      await expect(hoja).toBeHidden();
      await expect(ficha).toContainText("Declarado en Soluflex");
      expect(sql1(`select count(*) from audit_log where tabla = 'retencion_observaciones' and registro = '${o.recibo}'`)).toBe("1");

      // Un histórico ya pagado no alerta y solo está en su pestaña.
      sql(`update comprobantes set historico = true where id = ${o.recibo}`);
      expect(fila()).toEqual(["f", "", "t"]);
      await con.goto(`/contabilidad/retenciones?q=${o.ruc}`);
      await expect(con.locator("main")).toContainText("Sin recibos");
      await con.getByRole("tab", { name: "Históricos" }).click();
      await expect(ficha).toContainText("Histórico");
      sql(`update comprobantes set historico = false where id = ${o.recibo}`);

      // Pagado mientras regía una suspensión aprobada: sigue cubierto aunque después se quite.
      ponerConstancia(o.prov);
      aprobarConstancia(o.prov);
      expect(fila()).toEqual(["f", "", "t"]);
      sql(`update proveedores set suspension_4ta_fecha = null, suspension_4ta_path = null where id = ${o.prov}`);
      expect(sql1(`select estado from constancias_4ta where proveedor_id = ${o.prov}`)).toBe("ANULADA");
      expect(fila()).toEqual(["f", "", "t"]);
      // Un pagado no cambia ni pide aviso.
      expect(o.retencion()).toEqual(["0.00", "0.00"]);
      expect(porAvisar(o.recibo)).toEqual([]);
    } finally {
      sql(`delete from audit_log where tabla = 'retencion_observaciones' and registro = '${o.recibo}'`);
      o.borrar();
    }
  });
});
