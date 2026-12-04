import fs from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { crearPlantilla, leerPlantilla, revisarPlantilla, type ItemPlantilla } from "../../src/lib/plantilla-items";
import { sugerirDetraccion, textoSugerencia } from "../../src/lib/sugerencia-detraccion";
import { expect, test } from "./fixtures";
import { sql, sql1 } from "./lib";
import { como } from "./lib-4ta";
import { armarOrden } from "./lib-detraccion";

// La detracción sugerida por ítem y la plantilla de Excel con la que Contabilidad la define en bloque.

/** Cambia celdas de la hoja «Ítems» de una plantilla. */
function llenar(bytes: Uint8Array, celdas: Record<string, string | number | null>) {
  const zip = unzipSync(bytes);
  let xml = strFromU8(zip["xl/worksheets/sheet1.xml"]);
  for (const [ref, v] of Object.entries(celdas)) {
    const nueva = v === null ? `<c r="${ref}" s="2"/>` : typeof v === "number" ? `<c r="${ref}" s="2"><v>${v}</v></c>` : `<c r="${ref}" s="2" t="inlineStr"><is><t>${v}</t></is></c>`;
    const celda = new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`);
    expect(xml).toMatch(celda);
    xml = xml.replace(celda, nueva);
  }
  zip["xl/worksheets/sheet1.xml"] = strToU8(xml);
  return Buffer.from(zipSync(zip));
}

const item = (id: number, descripcion: string, rubro = "MATERIAL", detraccion: ItemPlantilla["detraccion"] = { lleva: null, codigo: null, pct: null }): ItemPlantilla => ({
  id,
  descripcion,
  unidad: "UND",
  rubro,
  detraccion,
  sugerida: detraccion.lleva === null ? sugerirDetraccion({ descripcion, rubro }) : null,
});

test.describe("@detraccion @plantilla sugerencias y plantilla de Excel", () => {
  test("sugiere por la descripción y el rubro, y calla en lo dudoso", () => {
    const de = (descripcion: string, rubro: string) => textoSugerencia(sugerirDetraccion({ descripcion, rubro }));
    expect(de("ARENA DE PRUEBA", "MATERIAL")).toBe("009 · 10 %");
    expect(de("CEMENTO DE PRUEBA", "MATERIAL")).toBe("Sin detracción");
    expect(de("TRIPLAY DE PRUEBA", "MATERIAL")).toBe("008 · 4 %");
    expect(de("TARRAJEO DE PRUEBA", "MANO OBRA")).toBe("030 · 4 %");
    expect(de("ASENTADO DE PRUEBA (INC. ACARREO)", "MANO OBRA")).toBe("030 · 4 %");
    expect(de("ACARREO DE PRUEBA", "SUBCONTRATO")).toBe("021 · 10 %");
    expect(de("ALQUILER DE PRUEBA", "SUBCONTRATO")).toBe("019 · 10 %");
    expect(de("FLETE DE PRUEBA", "SUBCONTRATO")).toBe("027 · 4 %");
    expect(de("SERVICIO DE GUARDIANÍA DE PRUEBA", "MATERIAL")).toBe("022 · 12 %");
    // Venta o servicio: lo decide Contabilidad.
    for (const [d, r] of [["PUERTA DE PRUEBA INCL COLOC.", "MATERIAL"], ["VIDRIO DE PRUEBA", "SUBCONTRATO"], ["RETENCION DE PRUEBA", "MANO OBRA"], ["COSA DE PRUEBA", "SUBCONTRATO"]]) {
      expect(de(d, r)).toBe("Sin sugerencia");
    }
    // El % es el que el código ya tiene.
    expect(textoSugerencia(sugerirDetraccion({ descripcion: "ARENA", rubro: "MATERIAL" }, { "009": { pct: 12 } }))).toBe("009 · 12 %");
  });

  test("la plantilla trae lo sugerido y al cargarla revisa antes de tocar nada", () => {
    const items = [item(1, "ARENA DE PRUEBA"), item(2, "COSA DE PRUEBA", "SUBCONTRATO"), item(3, "YA DEFINIDO", "MATERIAL", { lleva: false, codigo: null, pct: null })];
    const plantilla = crearPlantilla(items, {});
    const revisar = (celdas: Record<string, string | number | null>, ahora = items) => revisarPlantilla(leerPlantilla(llenar(plantilla, celdas)), ahora, {});

    // Sin tocar: solo lo sugerido; lo dudoso queda en blanco y lo definido, igual.
    const tal = revisar({});
    expect(tal.errores).toEqual([]);
    expect(tal.cambios.map((c) => [c.id, c.lleva, c.codigo, c.pct])).toEqual([[1, true, "009", 10]]);
    // Excel convierte 009 en 9, y el % con formato de porcentaje llega como 0.04.
    expect(revisar({ G3: "sí", H3: 30, I3: 0.04 }).cambios.map((c) => [c.id, c.codigo, c.pct])).toEqual([[1, "009", 10], [2, "030", 4]]);
    expect(revisar({ G2: null, H2: null }).cambios).toEqual([]);
    // Una fila mala rechaza el archivo entero.
    const mal = revisar({ G3: "SI", H3: "099", B4: "OTRA COSA" });
    expect(mal.cambios).toEqual([]);
    expect(mal.errores.join(" | ")).toMatch(/Fila 3: el código «099» no existe \| Fila 4: el ID 3 es «YA DEFINIDO»/);
    expect(revisar({ H3: "030" }).errores).toEqual(["Fila 3: falta SI o NO en «COSA DE PRUEBA»"]);
    expect(revisar({ G3: "SI", H3: "009", I3: 4, I2: "10" }).errores.join()).toMatch(/El código 009 va con dos porcentajes/);
    expect(revisar({ I2: "12 %" }).avisos).toEqual(["El código 009 queda en 12 %; SUNAT indica 10 %"]);
    // Lo que cambió en la app después de descargar no se pisa.
    const despues = revisar({}, [item(1, "ARENA DE PRUEBA", "MATERIAL", { lleva: false, codigo: null, pct: null }), items[1], items[2]]);
    expect(despues.cambios).toEqual([]);
    expect(despues.omitidas).toEqual(["ARENA DE PRUEBA: hoy Sin detracción"]);
    expect(() => leerPlantilla(strToU8("no es un excel"))).toThrow(/No es la plantilla/);
  });

  test("la base: cada ítem con la suya, todos o ninguno, y solo Contabilidad", () => {
    const o = armarOrden([null, null]);
    const lote = (filas: [string, string | null, number | null][]) =>
      `select definir_detraccion_lote('${JSON.stringify(filas.map(([id, codigo, pct]) => ({ id: Number(id), lleva: !!codigo, codigo, pct })))}'::jsonb)`;
    const definidos = () => sql(`select coalesce(detraccion_codigo, ''), coalesce(detraccion_pct::text, ''), lleva_detraccion from items where id in (${o.items.join(",")}) order by id`);
    try {
      expect(() => como("LOGISTICA", lote([[o.items[0], "012", 12]]))).toThrow(/No tienes permiso/);
      expect(() => como("CONTABILIDAD", `select fn_definir_detraccion_lote('[]'::jsonb)`)).toThrow(/permission denied/);
      expect(() => como("CONTABILIDAD", lote([[o.items[0], "012", 12], [o.items[1], "012", 10]]))).toThrow(/012 va con dos porcentajes/);
      expect(() => como("CONTABILIDAD", lote([[o.items[0], "012", 12], ["999999999", null, null]]))).toThrow(/Selecciona los ítems/);
      expect(definidos()).toEqual([["", "", ""], ["", "", ""]]);
      expect(como("CONTABILIDAD", `${lote([[o.items[0], "012", 12], [o.items[1], null, null]])}; select string_agg(coalesce(detraccion_codigo, 'no'), ',' order by id) from items where id in (${o.items.join(",")})`).at(-1)).toEqual(["012,no"]);
    } finally {
      o.borrar();
    }
  });

  test("Contabilidad ve lo sugerido, descarga la plantilla, la carga y confirma lo que toca facturas", async ({ abrir, revisarPantalla }, info) => {
    const o = armarOrden([null, null]);
    try {
      sql(`update items set rubro = 'MANO OBRA' where id = ${o.items[1]}`);
      const factura = o.facturar();
      const page = await abrir("contabilidad", `/contabilidad/items?estado=definir&q=${o.n}`);
      const catalogo = page.getByRole("list", { name: "Catálogo" });
      await expect(catalogo.getByRole("listitem").nth(0)).toContainText("Sugerido: Sin detracción");
      await expect(catalogo.getByRole("listitem").nth(1)).toContainText("Sugerido: 030 · 4 %");
      await revisarPantalla(page);

      // Lo marcado con la misma sugerencia llega lleno a la hoja.
      await catalogo.getByRole("checkbox").nth(1).check();
      await page.getByRole("button", { name: "Detracción", exact: true }).click();
      const hoja = page.getByRole("dialog", { name: "Detracción" });
      await expect(hoja.getByRole("button", { name: "Lleva", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(hoja.getByRole("button", { name: "Código" })).toContainText("030");
      await expect(hoja.getByRole("button", { name: "Guardar en 1 ítem" })).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(hoja).toBeHidden();
      await page.getByRole("button", { name: "Quitar marcas" }).click();

      const [descarga] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Plantilla Excel" }).click()]);
      expect(descarga.suggestedFilename()).toMatch(/^detraccion-items-.*\.xlsx$/);
      const bytes = new Uint8Array(fs.readFileSync(await descarga.path()));
      fs.writeFileSync(info.outputPath("plantilla.xlsx"), bytes);
      expect(leerPlantilla(bytes).map((f) => [f.id, f.lleva, f.codigo.slice(0, 3)])).toEqual([[o.items[0], "NO", ""], [o.items[1], "SI", "030"]]);

      const subir = (buffer: Buffer) =>
        page.getByLabel("Plantilla llena").setInputFiles({ name: "llena.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer });
      const carga = page.getByRole("dialog", { name: "Cargar detracción" });
      await subir(llenar(bytes, { G2: "SI" }));
      await expect(carga.getByRole("list", { name: "Errores" })).toContainText("falta el código");
      await expect(carga.getByRole("button", { name: /^Guardar/ })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(carga).toBeHidden();

      await subir(llenar(bytes, { G2: "SI", H2: 34, G3: "SI", H3: "034 · Minerales metálicos no auríferos" }));
      await expect(carga.getByRole("group").filter({ hasText: "034 · 10 %" })).toContainText("2 ítems");
      await carga.getByText("034 · 10 %").click();
      await expect(carga).toContainText(o.descripciones[0]);
      await revisarPantalla(page);
      const guardar = carga.getByRole("button", { name: "Guardar en 2 ítems" });
      await guardar.click();
      const confirma = page.getByRole("dialog", { name: "¿Guardar el cambio?" });
      await expect(confirma).toContainText(`F001-${o.n}`);
      await expect(confirma).toContainText("sale de Tesorería");
      await confirma.getByRole("button", { name: "No" }).click();
      expect(sql1(`select count(*) from items where id in (${o.items.join(",")}) and lleva_detraccion is not null`)).toBe("0");
      await guardar.click();
      await confirma.getByRole("button", { name: "Sí" }).click();
      await expect(carga).toBeHidden();
      await expect.poll(() => o.estado()).toBe("FACTURADA");
      expect(sql(`select detraccion_codigo, detraccion_pct from items where id in (${o.items.join(",")})`)).toEqual([["034", "10.00"], ["034", "10.00"]]);
      expect(o.comprobante(factura)).toEqual(["400.00", "f"]);
    } finally {
      o.borrar();
    }
  });
});
