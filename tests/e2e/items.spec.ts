import { expect, test } from "./fixtures";
import { sql, sql1 } from "./lib";

// Prod 1: Gerencia y Logística piden los ítems nuevos (los aprueba Contabilidad, ver detraccion.spec.ts); la tolerancia de
// sobreprecio la pone solo Gerencia. Logística además los clasifica. Los pedidos de prueba se borran al final.

test.describe("@prod1 ítems", () => {
  test("Logística ve el catálogo, clasifica y pide ítems (sin tolerancia ni cuenta)", async ({ abrir }) => {
    const page = await abrir("logistica", "/logistica/items");
    await expect(page.locator("main li").first()).toBeVisible();
    await page.getByRole("button", { name: "Nuevo material" }).click();
    const hoja = page.getByRole("dialog", { name: "Nuevo material" });
    await expect(hoja.getByLabel("Descripción")).toBeVisible();
    await expect(hoja.getByText("Tolerancia %")).toHaveCount(0);
    await expect(hoja.getByRole("button", { name: "Cuenta contable", exact: true })).toHaveCount(0);
    await hoja.getByRole("button", { name: "Cerrar" }).click();
    // Tocar un ítem abre su clasificación (tipo de material).
    await page.locator("main li button").first().click();
    await expect(page.getByRole("listbox")).toBeVisible();
  });

  test("al escribir la descripción muestra los ítems parecidos; con uno igual no deja guardar", async ({ abrir }) => {
    // Un material del catálogo de 2 o más palabras: se escribe en minúsculas y con una palabra de menos.
    const [desc, unidad] = sql(`select descripcion, unidad from items where rubro = 'MATERIAL' and descripcion ~ '^[A-Z]{4,} [A-Z]{3,} [A-Z0-9]'
                                order by id limit 1`)[0];
    const page = await abrir("gerencia", "/gerencia/items");
    await page.getByRole("button", { name: "Nuevo material" }).click();
    const hoja = page.getByRole("dialog", { name: "Nuevo material" });
    await hoja.getByRole("button", { name: "Unidad", exact: true }).click();
    await page.getByRole("listbox", { name: "Unidad" }).getByRole("option").first().click();
    const parecidos = hoja.getByRole("region", { name: "Ítems parecidos" });
    await expect(parecidos).toHaveCount(0);
    await hoja.getByLabel("Descripción").fill(desc.split(" ").slice(0, 2).join(" ").toLowerCase());
    await expect(parecidos).toContainText("Ya existen parecidos");
    await expect(parecidos.locator("li").filter({ hasText: desc })).toContainText(unidad);
    await expect(hoja.getByRole("button", { name: "Pedir a Contabilidad" })).toBeEnabled();
    // El mismo nombre (sin importar mayúsculas): no se guarda.
    await hoja.getByLabel("Descripción").fill(desc.toLowerCase());
    await expect(parecidos).toContainText("Ya existe con ese nombre");
    await expect(hoja.getByRole("button", { name: "Pedir a Contabilidad" })).toBeDisabled();
  });

  const borrar = (descripcion: string) => sql(`delete from notificaciones where titulo like '%${descripcion}%'; delete from item_solicitudes where descripcion = '${descripcion}'`);
  const pedido = (descripcion: string) => sql(`select estado, tolerancia_pct::float, rubro from item_solicitudes where descripcion = '${descripcion}'`);

  test("Logística pide un servicio: queda por aprobar, con tolerancia 0, y puede descartarlo", async ({ abrir }, info) => {
    test.skip(info.project.name !== "m390", "escribe en la base");
    const descripcion = `E2E SERVICIO LOGISTICA ${Date.now() % 1000000}`;
    try {
      const page = await abrir("logistica", "/logistica/items?clase=serv");
      await page.getByRole("button", { name: "Nuevo servicio" }).click();
      const hoja = page.getByRole("dialog", { name: "Nuevo servicio" });
      await hoja.getByLabel("Descripción").fill(descripcion);
      await hoja.getByRole("button", { name: "Unidad", exact: true }).click();
      await page.getByRole("listbox", { name: "Unidad" }).getByRole("option").first().click();
      await hoja.getByRole("button", { name: "Pedir a Contabilidad" }).click();
      await expect(hoja).toBeHidden();
      const fila = page.getByRole("region", { name: "Pedidos a Contabilidad" }).getByRole("listitem").filter({ hasText: descripcion });
      await expect(fila).toContainText("Por aprobar");
      expect(pedido(descripcion)).toEqual([["POR_APROBAR", "0", "MANO OBRA"]]);
      expect(sql1(`select count(*) from items where descripcion = '${descripcion}'`)).toBe("0");
      await fila.getByRole("button", { name: "Descartar" }).click();
      await expect.poll(() => pedido(descripcion)[0]?.[0]).toBe("DESCARTADA");
    } finally {
      borrar(descripcion);
    }
  });

  test("Gerencia pide un material con su tolerancia", async ({ abrir, revisarPantalla }, info) => {
    test.skip(info.project.name !== "m390", "escribe en la base");
    const descripcion = `E2E MATERIAL GERENCIA ${Date.now() % 1000000}`;
    try {
      const page = await abrir("gerencia", "/gerencia/items");
      await expect(page.getByRole("link", { name: "Ítems", exact: true })).toHaveAttribute("aria-current", "page");
      await revisarPantalla(page);
      await page.getByRole("button", { name: "Nuevo material" }).click();
      const hoja = page.getByRole("dialog", { name: "Nuevo material" });
      await hoja.getByLabel("Descripción").fill(descripcion);
      await hoja.getByRole("button", { name: "Unidad", exact: true }).click();
      await page.getByRole("listbox", { name: "Unidad" }).getByRole("option").first().click();
      await hoja.getByRole("button", { name: "Pedir a Contabilidad" }).click();
      await expect(hoja).toBeHidden();
      await expect.poll(() => pedido(descripcion)[0]?.join("|")).toBe("POR_APROBAR|0.05|MATERIAL");
    } finally {
      borrar(descripcion);
    }
  });
});
