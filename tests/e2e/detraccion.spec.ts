import { expect, test } from "./fixtures";
import { sql, sql1 } from "./lib";
import { como } from "./lib-4ta";
import { armarOrden, hacer } from "./lib-detraccion";

// La detracción la define Contabilidad en el ítem y los ítems nuevos se piden (migración prod1_items_detraccion).
// Cada prueba usa sus propios códigos: el % de un código es uno solo para todos los ítems.

const definicion = (items: string[], codigo: string | null, pct: number | null) =>
  `array[${items.join(",")}]::bigint[], ${codigo ? "true" : "false"}, ${codigo ? `'${codigo}'` : "null"}, ${pct ?? "null"}`;
const definir = (items: string[], codigo: string | null, pct: number | null, visto?: string) =>
  `select definir_detraccion(${definicion(items, codigo, pct)}${visto ? `, '${visto}'` : ""})`;
/** Como la pantalla cuando el cambio toca facturas: la base dice cuáles y se repite con esa lista. */
const confirmado = (items: string[], codigo: string, pct: number) =>
  `do $d$ declare v text; begin perform definir_detraccion(${definicion(items, codigo, pct)});
     exception when sqlstate 'DT001' then get stacked diagnostics v = pg_exception_detail; perform definir_detraccion(${definicion(items, codigo, pct)}, v); end $d$`;

test.describe("@detraccion la detracción por ítem", () => {
  test("va al sol: de .50 para arriba sube", () => {
    const o = armarOrden([{ codigo: "005", pct: 10 }]);
    try {
      const det = (total: number) => como("LOGISTICA", `${o.factura(total)}; select detraccion from comprobantes where proveedor_id = ${o.prov}`).at(-1)?.[0];
      expect(det(1275)).toBe("128.00");
      expect(det(1274.9)).toBe("127.00");
      expect(det(700)).toBe("0.00");
    } finally {
      o.borrar();
    }
  });

  test("una factura solo de transporte de bienes (027) la lleva desde más de S/ 400; con otra cosa, desde el mínimo", () => {
    const flete = { codigo: "027", pct: 4 };
    const det = (o: ReturnType<typeof armarOrden>, total: number) =>
      como("LOGISTICA", `${o.factura(total)}; select detraccion from comprobantes where proveedor_id = ${o.prov}`).at(-1)?.[0];
    const solo = armarOrden([flete, flete]);
    const conOtro = armarOrden([flete, null]);
    const otroCodigo = armarOrden([{ codigo: "038", pct: 4 }]);
    try {
      expect(det(solo, 400)).toBe("0.00");
      expect(det(solo, 500)).toBe("20.00");
      expect(det(conOtro, 600)).toBe("0.00");
      expect(det(conOtro, 800)).toBe("16.00");
      expect(det(otroCodigo, 600)).toBe("0.00");
    } finally {
      solo.borrar();
      conOtro.borrar();
      otroCodigo.borrar();
    }
  });

  test("al definir el 027 se recalcula la factura de transporte de S/ 500; otro código no mira las de hasta el mínimo", () => {
    const flete = armarOrden([null]);
    const otra = armarOrden([null, null]);
    try {
      const facturar = (o: ReturnType<typeof armarOrden>) => {
        const id = hacer("LOGISTICA", o.factura(500))[0][0];
        hacer("LOGISTICA", `select enviar_si_lista(${o.obra}, '${o.numero}')`);
        return id;
      };
      const f = facturar(flete);
      hacer("CONTABILIDAD", confirmado(flete.items, "027", 4));
      expect(flete.estado()).toBe("FACTURADA");
      expect(flete.comprobante(f)).toEqual(["20.00", "f"]);
      expect(sql(`select anterior, nueva from detraccion_revisiones where comprobante_id = ${f}`)).toEqual([["0.00", "20.00"]]);
      const g = facturar(otra);
      otra.pagar();
      hacer("CONTABILIDAD", definir([otra.items[0]], "038", 4));
      expect(otra.comprobante(g)).toEqual(["0.00", "f"]);
      expect(sql1(`select count(*) from detraccion_alertas where comprobante_id = ${g}`)).toBe("0");
    } finally {
      flete.borrar();
      otra.borrar();
    }
  });

  test("una orden nueva lleva un solo código, o ninguno; una que ya mezcla se factura junta", () => {
    const o = armarOrden([{ codigo: "008", pct: 4 }, null, false]);
    try {
      const crear = (partidas: string[]) =>
        como(
          "LOGISTICA",
          `select crear_orden(${o.obra}, 'E2E-MEZCLA-${o.n}', ${o.prov}, 'OC', '[${partidas.map((p) => `{"partida_id": ${p}, "cantidad": 1}`).join(",")}]'::jsonb) is not null;
           set constraints all immediate`,
        );
      expect(() => crear([o.partidas[0], o.partidas[1]])).toThrow(/van en órdenes separadas.*sin definir por Contabilidad/);
      expect(() => crear([o.partidas[0], o.partidas[2]])).toThrow(/distinta detracción/);
      // Sin definir y «no lleva» sí van juntos.
      expect(() => crear([o.partidas[1], o.partidas[2]])).not.toThrow();
      // Una orden que ya existía y mezcla se factura junta (o por partes), con la detracción de cada línea.
      const facturar = (lineas: string[]) =>
        como("LOGISTICA", `${o.factura(2000 * lineas.length, lineas)}; set constraints all immediate; select detraccion from comprobantes where proveedor_id = ${o.prov}`).at(-1)?.[0];
      expect(facturar(o.lineas)).toBe("80.00");
      expect(facturar([o.lineas[0]])).toBe("80.00");
      expect(facturar([o.lineas[1], o.lineas[2]])).toBe("0.00");
      // Lo de dos órdenes distintas no se junta en una factura si su detracción difiere.
      const otra = `${o.numero}-B`;
      sql(`insert into ordenes_compra (obra_id, numero, tipo, proveedor_id, estado, cotizacion_estado, requiere_guia)
             values (${o.obra}, '${otra}', 'OC', ${o.prov}, 'EMITIDA', 'RECIBIDA', false);`);
      const linea = sql1(`insert into oc_items (obra_id, numero_oc, partida_id, cantidad, pu_cotizado) values (${o.obra}, '${otra}', ${o.partidas[1]}, 20, 100) returning id`);
      sql(`update ordenes_compra set estado = 'PRECIOS_CONFIRMADOS' where obra_id = ${o.obra} and numero = '${otra}'`);
      expect(() => facturar([o.lineas[0], linea])).toThrow(/van en facturas separadas/);
    } finally {
      o.borrar();
    }
  });

  test("el % de un código es uno solo, y solo Contabilidad lo define", () => {
    const o = armarOrden([null, null]);
    try {
      expect(() => como("LOGISTICA", definir([o.items[0]], "004", 4))).toThrow(/No tienes permiso/);
      expect(() => como("GERENCIA", definir([o.items[0]], "004", 4))).toThrow(/No tienes permiso/);
      expect(() => como("CONTABILIDAD", definir([o.items[0]], null, null).replace("false", "true"))).toThrow(/código/);
      expect(() => como("CONTABILIDAD", definir([o.items[0]], "004", 0))).toThrow(/entre 0.01 y 99.99/);
      hacer("CONTABILIDAD", definir([o.items[0]], "004", 4));
      hacer("CONTABILIDAD", definir([o.items[1]], "004", 6));
      expect(sql(`select detraccion_pct from items where id in (${o.items.join(",")})`)).toEqual([["6.00"], ["6.00"]]);
      // La marca por obra de antes ya no se escribe.
      expect(() => como("GERENCIA", `select guardar_detracciones(${o.obra}, '[]'::jsonb)`)).toThrow(/permission denied/);
    } finally {
      o.borrar();
    }
  });

  test("factura sin pagar en Tesorería: sale, Logística la revisa, avisa al proveedor y vuelve", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([null, null]);
    try {
      const factura = o.facturar();
      expect(o.estado()).toBe("EN_TESORERIA");
      hacer("CONTABILIDAD", confirmado(o.items, "036", 10));
      expect(o.estado()).toBe("FACTURADA");
      expect(o.comprobante(factura)).toEqual(["400.00", "f"]);
      expect(sql(`select anterior, nueva from detraccion_revisiones where comprobante_id = ${factura}`)).toEqual([["0.00", "400.00"]]);
      expect(() => sql(`update ordenes_compra set estado = 'EN_TESORERIA' where obra_id = ${o.obra}`)).toThrow(/Logística debe revisarla/);
      expect(hacer("LOGISTICA", `select enviar_si_lista(${o.obra}, '${o.numero}')`)).toEqual([["f"]]);
      const confirmar = (vista: number, det: number) => como("LOGISTICA", `select confirmar_detraccion(${factura}, ${vista}, ${det})`);
      expect(() => confirmar(0, 400)).toThrow(/revisa y avisa otra vez/);
      expect(() => confirmar(400, 0)).toThrow(/lleva detracción/);
      // Si corrige la factura mientras tanto, la revisión sigue pendiente con el monto que quedó.
      const corregir = (total: number) => hacer("LOGISTICA", `select editar_comprobante(${factura}, 'FACTURA', 'F001', '${o.n}', current_date, ${total}, null, 'e2e/detraccion.pdf', 'total mal escrito')`);
      corregir(3000);
      expect(sql(`select anterior, nueva from detraccion_revisiones where comprobante_id = ${factura}`)).toEqual([["0.00", "300.00"]]);
      expect(o.estado()).toBe("FACTURADA");
      corregir(4000);
      expect(() => como("TESORERIA", `select confirmar_detraccion(${factura}, 400, 400)`)).toThrow(/No tienes permiso/);

      const page = await abrir("logistica", `/logistica?tipo=OC&tab=todas&q=${o.numero}`);
      await expect(page.getByRole("link", { name: new RegExp(o.numero) })).toContainText("Revisar detracción");
      await page.goto(`/logistica/ordenes/${o.obra}/${o.numero}?tipo=OC`);
      const revision = page.getByRole("region", { name: "Revisión de la detracción" });
      await expect(revision.getByRole("spinbutton", { name: "Detracción ahora" }).or(revision.getByRole("textbox", { name: "Detracción ahora" }))).toHaveValue("400");
      await expect(revision).toContainText("S/ 3,600.00");
      await expect(page.getByRole("button", { name: "Falta revisar la detracción" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Enviar a Tesorería" })).toHaveCount(0);
      await revisarPantalla(page);
      await revision.getByRole("button", { name: "Confirmar envío" }).click();
      await expect(revision).toHaveCount(0);
      expect(o.estado()).toBe("EN_TESORERIA");
    } finally {
      o.borrar();
    }
  });

  test("si una orden queda mezclando, no se anula: se recalcula, la revisa Logística y Contabilidad la ve", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([null, null]);
    try {
      const factura = o.facturar();
      hacer("CONTABILIDAD", confirmado([o.items[0]], "017", 4));
      expect(o.estado()).toBe("FACTURADA");
      expect(o.comprobante(factura)).toEqual(["80.00", "f"]);
      expect(sql(`select anterior, nueva from detraccion_revisiones where comprobante_id = ${factura}`)).toEqual([["0.00", "80.00"]]);
      expect(sql(`select abierta, solo_recibo, jsonb_array_length(grupos), total from v_ordenes_mezcladas where obra_id = ${o.obra}`)).toEqual([["t", "f", "2", "4000.00"]]);
      // Si Logística la devuelve a Facturar porque el proveedor emite otra, vuelve a facturarse junta.
      hacer("LOGISTICA", `select devolver_factura_por_detraccion(${factura})`);
      expect(o.estado()).toBe("PRECIOS_CONFIRMADOS");
      const nueva = o.facturar();
      expect(o.comprobante(nueva)).toEqual(["80.00", "f"]);
      expect(o.estado()).toBe("EN_TESORERIA");

      const page = await abrir("contabilidad", `/contabilidad/por-revisar?estado=mezcladas&q=${o.n}`);
      const lista = page.getByRole("list", { name: "Órdenes mezcladas" });
      await expect(lista).toContainText(`OC ${o.numero}`);
      await expect(lista).toContainText("En Tesorería · S/ 4,000.00");
      await expect(lista).toContainText("detracción S/ 80.00");
      await expect(lista).toContainText("Detracción 017 · 4 %");
      await expect(lista).toContainText("Detracción sin definir");
      await expect(lista).toContainText(o.descripciones[1]);
      await revisarPantalla(page);
    } finally {
      o.borrar();
    }
  });

  test("si el cambio toca facturas sin pagar, no se guarda hasta confirmarlo con esa lista", () => {
    const o = armarOrden([{ codigo: "022", pct: 10 }]);
    const desc = `E2E DET ${o.n} PEDIDO`;
    try {
      const factura = o.facturar();
      const cambio = new RegExp(`Hay que confirmar el cambio\\. Factura F001-${o.n} \\(OC ${o.numero} .*pasa de S/ 200\\.00 a S/ 240\\.00 y sale de Tesorería`);
      expect(() => como("CONTABILIDAD", definir(o.items, "022", 12))).toThrow(cambio);
      expect(() => como("CONTABILIDAD", definir(o.items, "022", 12, "Otra lista"))).toThrow(cambio);
      // Aprobar un ítem con un código en uso y otro % cambia el de todos: lo mismo.
      const pedido = hacer("LOGISTICA", `select pedir_item('${desc}', 'UND', 'MATERIAL', 0)`)[0][0];
      const cuenta = sql1("select codigo from cuentas_contables where codigo like '9%' order by codigo limit 1");
      expect(() => como("CONTABILIDAD", `select aprobar_item(${pedido}, '${cuenta}', true, '022', 12)`)).toThrow(cambio);
      expect(sql1(`select estado from item_solicitudes where id = ${pedido}`)).toBe("POR_APROBAR");
      expect(o.estado()).toBe("EN_TESORERIA");
      expect(o.comprobante(factura)).toEqual(["200.00", "f"]);
      expect(sql1(`select detraccion_pct from items where id = ${o.items[0]}`)).toBe("10.00");
      hacer("CONTABILIDAD", confirmado(o.items, "022", 12));
      expect(o.estado()).toBe("FACTURADA");
      expect(o.comprobante(factura)).toEqual(["240.00", "f"]);
    } finally {
      o.borrar();
    }
  });

  test("completar el código de a uno tampoco anula: la orden queda mezclando hasta completar el otro", () => {
    const o = armarOrden([null, null]);
    try {
      // Como quedaron las marcas por obra al pasar al ítem: llevan, sin código.
      sql(`update items set lleva_detraccion = true, detraccion_pct = 10 where id in (${o.items.join(",")})`);
      const factura = o.facturar();
      expect(o.comprobante(factura)).toEqual(["400.00", "f"]);
      const mezcla = () => sql1(`select count(*) from v_ordenes_mezcladas where obra_id = ${o.obra}`);
      expect(mezcla()).toBe("0");
      // El mismo %: nada cambia en la factura, no hay qué confirmar.
      hacer("CONTABILIDAD", definir([o.items[0]], "019", 10));
      expect(o.estado()).toBe("EN_TESORERIA");
      expect(o.comprobante(factura)).toEqual(["400.00", "f"]);
      expect(mezcla()).toBe("1");
      hacer("CONTABILIDAD", definir([o.items[1]], "019", 10));
      expect(o.estado()).toBe("EN_TESORERIA");
      expect(mezcla()).toBe("0");
    } finally {
      o.borrar();
    }
  });

  test("la pantalla muestra qué cambia y solo guarda con «Sí»", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([null]);
    try {
      const factura = o.facturar();
      const page = await abrir("contabilidad", `/contabilidad/items?estado=todos&q=${o.n}`);
      await page.getByRole("list", { name: "Catálogo" }).getByRole("checkbox").first().check();
      await page.getByRole("button", { name: "Detracción", exact: true }).click();
      const det = page.getByRole("dialog", { name: "Detracción" });
      await det.getByRole("button", { name: "Lleva", exact: true }).click();
      await det.getByRole("button", { name: "Código" }).click();
      await page.getByRole("listbox", { name: "Código" }).getByRole("option", { name: /^024/ }).click();
      await det.getByRole("textbox", { name: "Porcentaje" }).or(det.getByRole("spinbutton", { name: "Porcentaje" })).fill("10");
      const guardar = det.getByRole("button", { name: "Guardar en 1 ítem" });
      await guardar.click();
      const confirma = page.getByRole("dialog", { name: "¿Guardar el cambio?" });
      await expect(confirma).toContainText(`F001-${o.n}`);
      await expect(confirma).toContainText("sale de Tesorería");
      await revisarPantalla(page);
      await confirma.getByRole("button", { name: "No" }).click();
      await expect(confirma).toBeHidden();
      await expect(det).toBeVisible();
      expect(o.estado()).toBe("EN_TESORERIA");
      await guardar.click();
      await confirma.getByRole("button", { name: "Sí" }).click();
      await expect(det).toBeHidden();
      await expect.poll(() => o.estado()).toBe("FACTURADA");
      expect(o.comprobante(factura)).toEqual(["200.00", "f"]);
    } finally {
      o.borrar();
    }
  });

  test("factura ya pagada: no cambia y Contabilidad la revisa", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([null]);
    try {
      const factura = o.facturar();
      o.pagar();
      const antes = o.estado();
      hacer("CONTABILIDAD", definir(o.items, "031", 10));
      expect(o.estado()).toBe(antes);
      expect(o.comprobante(factura)).toEqual(["0.00", "f"]);
      expect(sql(`select motivo, registrada, corresponde from detraccion_alertas where comprobante_id = ${factura}`)).toEqual([["CAMBIO", "0.00", "200.00"]]);
      expect(() => como("LOGISTICA", `select revisar_alerta_detraccion((select id from detraccion_alertas where comprobante_id = ${factura}), 'x')`)).toThrow();

      const page = await abrir("contabilidad", `/contabilidad/por-revisar?q=${o.n}`);
      const alerta = page.getByRole("listitem").filter({ hasText: o.razon }).first();
      await expect(alerta).toContainText("S/ 200.00");
      await revisarPantalla(page);
      await alerta.getByRole("button", { name: "Marcar revisada" }).click();
      const hoja = page.locator("dialog[open]").last();
      await hoja.getByRole("textbox", { name: "Observación" }).fill("e2e: se regulariza aparte");
      await hoja.getByRole("button", { name: "Sí" }).click();
      await expect.poll(() => sql1(`select coalesce(observacion, '') from detraccion_alertas where comprobante_id = ${factura}`)).toBe("e2e: se regulariza aparte");
    } finally {
      o.borrar();
    }
  });

  test("con detracción, lo de otra detracción va en otra orden", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([{ codigo: "039", pct: 10 }, null]);
    try {
      const page = await abrir("logistica", `/logistica/ordenes/nueva?tipo=OC&obra=${o.obra}`);
      const fila = (k: number) => page.getByRole("listitem").filter({ hasText: o.descripciones[k] });
      await fila(0).getByRole("checkbox").check();
      await expect(fila(1)).toContainText("va en otra orden");
      await expect(fila(1).getByRole("checkbox")).toBeDisabled();
      await revisarPantalla(page);
      await fila(0).getByRole("checkbox").uncheck();
      await expect(fila(1).getByRole("checkbox")).toBeEnabled();
    } finally {
      o.borrar();
    }
  });
});

test.describe("@detraccion @items los ítems nuevos se piden a Contabilidad", () => {
  const pedir = (desc: string, tolerancia = 0.05) => `select pedir_item('${desc}', 'und', 'MATERIAL', ${tolerancia})`;
  const cuenta = () => sql1("select codigo from cuentas_contables where codigo like '9%' order by codigo limit 1");

  test("la base: no se crean directo; Contabilidad aprueba con cuenta y detracción, o rechaza con motivo", () => {
    const o = armarOrden([null]);
    const desc = `E2E DET ${o.n} PEDIDO`;
    try {
      for (const rol of ["LOGISTICA", "GERENCIA", "CONTABILIDAD"]) {
        expect(() => como(rol, `insert into items (descripcion, unidad, rubro) values ('${desc}', 'UND', 'MATERIAL')`)).toThrow(/permission denied|row-level security/);
      }
      expect(() => como("TESORERIA", pedir(desc))).toThrow(/No tienes permiso/);
      const id = hacer("LOGISTICA", pedir(desc))[0][0];
      // La tolerancia la pone solo Gerencia.
      expect(sql(`select estado, tolerancia_pct = 0 from item_solicitudes where id = ${id}`)[0]).toEqual(["POR_APROBAR", "t"]);
      expect(sql1(`select count(*) from items where descripcion = '${desc}'`)).toBe("0");
      expect(() => como("GERENCIA", pedir(desc.toLowerCase()))).toThrow(/ya está pedido/);
      expect(() => como("GERENCIA", pedir(o.descripciones[0]))).toThrow(/Ya existe/);
      const aprobar = (c: string | null, lleva = "false") => `select aprobar_item(${id}, ${c ? `'${c}'` : "null"}, ${lleva})`;
      expect(() => como("LOGISTICA", aprobar(cuenta()))).toThrow(/No tienes permiso/);
      expect(() => como("CONTABILIDAD", aprobar(null))).toThrow(/cuenta contable/);
      expect(() => como("CONTABILIDAD", aprobar(cuenta(), "null"))).toThrow(/si lleva o no/);
      expect(() => como("CONTABILIDAD", aprobar(cuenta(), "true"))).toThrow(/código/);
      expect(() => como("CONTABILIDAD", `select rechazar_item(${id}, '  ')`)).toThrow(/motivo/);
      hacer("CONTABILIDAD", `select rechazar_item(${id}, 'E2E: la unidad no es esa')`);
      expect(sql(`select n.tipo, n.href from notificaciones n where n.titulo like '%${desc}%' and n.tipo = 'ITEM_RESUELTO'`)).toEqual([["ITEM_RESUELTO", "/logistica/items"]]);
      expect(() => como("GERENCIA", `select pedir_item('${desc}', 'm3', 'MATERIAL', 0, null, ${id})`)).toThrow(/quien lo pidió/);
      hacer("LOGISTICA", `select pedir_item('${desc}', 'm3', 'MATERIAL', 0, null, ${id})`);
      hacer("CONTABILIDAD", aprobar(cuenta()));
      expect(sql(`select unidad, cuenta_contable, lleva_detraccion from items where descripcion = '${desc}'`)[0]).toEqual(["M3", cuenta(), "f"]);
      expect(() => como("CONTABILIDAD", aprobar(cuenta()))).toThrow(/ya se resolvió/);
    } finally {
      o.borrar();
    }
  });

  test("Logística lo pide, Contabilidad lo aprueba y le define la detracción desde sus pantallas", async ({ abrir, revisarPantalla }) => {
    const o = armarOrden([null]);
    const desc = `E2E DET ${o.n} GEOTEXTIL`;
    try {
      const log = await abrir("logistica", "/logistica/items");
      await log.getByRole("button", { name: "Nuevo material" }).click();
      const nuevo = log.getByRole("dialog", { name: "Nuevo material" });
      await nuevo.getByLabel("Descripción").fill(desc);
      await nuevo.getByRole("button", { name: "Unidad" }).click();
      await log.getByRole("listbox", { name: "Unidad" }).getByRole("option", { name: "UND", exact: true }).click();
      await nuevo.getByRole("button", { name: "Pedir a Contabilidad" }).click();
      const pedidos = log.getByRole("region", { name: "Pedidos a Contabilidad" });
      await expect(pedidos.getByRole("listitem").filter({ hasText: desc })).toContainText("Por aprobar");
      await revisarPantalla(log);

      const con = await abrir("contabilidad", `/contabilidad/items?q=${o.n}`);
      const pedido = con.getByRole("listitem").filter({ hasText: desc });
      await revisarPantalla(con);
      await pedido.getByRole("button", { name: "Aprobar" }).click();
      const hoja = con.getByRole("dialog", { name: "Aprobar ítem" });
      await expect(hoja.getByRole("button", { name: "Aprobar" })).toBeDisabled();
      await hoja.getByRole("button", { name: "Cuenta contable" }).click();
      await con.getByRole("listbox", { name: "Cuenta contable" }).getByRole("option").first().click();
      await hoja.getByRole("button", { name: "No lleva" }).click();
      await revisarPantalla(con);
      await hoja.getByRole("button", { name: "Aprobar" }).click();
      await expect(hoja).toBeHidden();
      await expect.poll(() => sql1(`select lleva_detraccion from items where descripcion = '${desc}'`)).toBe("f");

      // En el catálogo: se marca y se le pone la detracción.
      await con.goto(`/contabilidad/items?estado=todos&q=${encodeURIComponent(desc)}`);
      await con.getByRole("list", { name: "Catálogo" }).getByRole("checkbox").first().check();
      await expect(con.getByRole("status").filter({ hasText: "1 marcado" })).toBeVisible();
      await revisarPantalla(con);
      await con.getByRole("button", { name: "Detracción", exact: true }).click();
      const det = con.getByRole("dialog", { name: "Detracción" });
      await det.getByRole("button", { name: "Lleva", exact: true }).click();
      await det.getByRole("button", { name: "Código" }).click();
      await con.getByRole("listbox", { name: "Código" }).getByRole("option", { name: /^040/ }).click();
      await det.getByRole("textbox", { name: "Porcentaje" }).or(det.getByRole("spinbutton", { name: "Porcentaje" })).fill("4");
      await det.getByRole("button", { name: "Guardar en 1 ítem" }).click();
      await expect(det).toBeHidden();
      await expect.poll(() => sql(`select detraccion_codigo, detraccion_pct from items where descripcion = '${desc}'`)[0]?.join(" ")).toBe("040 4.00");
      await expect(con.getByText("Detracción 040 · 4 %")).toBeVisible();
    } finally {
      o.borrar();
    }
  });
});

test.describe("@detraccion al registrar la factura", () => {
  test("la factura con ítems que llevan detracción la propone calculada, al sol", async ({ abrir }) => {
    // Su propia orden (S/ 2,000) con un ítem al 10 %.
    const o = armarOrden([{ codigo: "025", pct: 10 }]);
    try {
      const page = await abrir("logistica", `/logistica/ordenes/${o.obra}/${o.numero}?tipo=OC`);
      await page.getByRole("button", { name: "Registrar comprobante" }).click();
      const hoja = page.locator("dialog[open]").last();
      const detraccion = hoja.getByLabel("Detracción", { exact: true });
      await expect(detraccion).toHaveAttribute("placeholder", "200.00");
      await hoja.getByLabel("Total").fill("1275");
      await expect(detraccion).toHaveAttribute("placeholder", "128.00");
      // Con un total que no supera el mínimo, la factura no lleva detracción.
      await hoja.getByLabel("Total").fill("1");
      await expect(detraccion).toHaveCount(0);
    } finally {
      o.borrar();
    }
  });
});

test.describe("@detraccion quién lee", () => {
  test("las alertas, solo Contabilidad; las revisiones y los pedidos, ni Operaciones", () => {
    const pagada = armarOrden([null]);
    const pendiente = armarOrden([null]);
    try {
      pagada.facturar();
      pagada.pagar();
      pendiente.facturar();
      hacer("CONTABILIDAD", confirmado([...pagada.items, ...pendiente.items], "020", 12));
      hacer("LOGISTICA", `select pedir_item('E2E DET ${pendiente.n} PEDIDO', 'UND', 'MATERIAL', 0)`);
      const lee = (rol: string, tabla: string) => Number(como(rol, `select count(*) from ${tabla}`).at(-1)?.[0]);
      for (const [tabla, quienes] of [
        ["detraccion_alertas", ["CONTABILIDAD"]],
        ["detraccion_revisiones", ["CONTABILIDAD", "LOGISTICA", "TESORERIA", "GERENCIA"]],
        ["item_solicitudes", ["CONTABILIDAD", "LOGISTICA", "GERENCIA"]],
      ] as const)
        for (const rol of ["CONTABILIDAD", "LOGISTICA", "TESORERIA", "GERENCIA", "JEFE_OPERACIONES", "OPERACIONES"])
          expect(lee(rol, tabla) > 0, `${rol} en ${tabla}`).toBe((quienes as readonly string[]).includes(rol));
    } finally {
      pagada.borrar();
      pendiente.borrar();
    }
  });
});

test.describe("@detraccion lo que ya no está", () => {
  test("Gerencia ya no marca detracciones por obra; conserva el mínimo", async ({ abrir }) => {
    const obra = sql1("select id from obras where estado <> 'CERRADA' and presupuesto_estado = 'PUBLICADO' and id > 0 order by id desc limit 1");
    const page = await abrir("gerencia", `/gerencia/obras/${obra}`);
    await expect(page.getByRole("heading", { name: "Presupuesto" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Detracciones" })).toHaveCount(0);
    await page.goto("/gerencia/obras");
    await expect(page.getByRole("button", { name: /Detracción desde/ })).toBeVisible();
  });
});
