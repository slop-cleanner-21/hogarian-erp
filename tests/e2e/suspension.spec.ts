import fs from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { borrarArchivos, ROLES, sesionApi, sql, sql1, sqlScript, uidDe } from "./lib";

// Suspensión de 4ta (migración prod1_suspension_aprobacion): solo con el PDF de la constancia y aprobada por Contabilidad.
// Por aprobar o rechazada, el recibo va sin retención y la base no deja pagarlo; quitada, vuelve la retención.

const PDF = { name: "constancia.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF") };
const IMAGEN = { name: "constancia.png", mimeType: "image/png", buffer: fs.readFileSync("tests/e2e/archivos/ariant.png") };
const FALTA = "Falta la constancia de suspensión de 4ta categoría (PDF)";
const SB = "http://127.0.0.1:55321";

const lima = (dias = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(Date.now() + dias * 86_400_000));
const al_azar = () => Math.floor(Math.random() * 9_000_000 + 1_000_000);
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Una sentencia como ese rol, dentro de una transacción que se revierte. `antes` corre como postgres. */
const como = (rol: string, sentencia: string, antes = "") =>
  sqlScript(`begin; ${antes}
    select set_config('request.jwt.claims', json_build_object('sub', '${uidDe(rol)}', 'role', 'authenticated')::text, true) is null;
    set local role authenticated;
    ${sentencia};
    rollback;`);

/** Proveedor, obra y una OS en Tesorería con su recibo por honorarios de S/ 2,000 (retención de 8 %). */
function ordenPorPagar() {
  const n = al_azar();
  const ruc = `201${n}0`.padEnd(11, "0").slice(0, 11);
  const razon = `E2E SUSPENSION ${n}`;
  const empresa = sql1("select id from empresas order by id limit 1");
  const item = sql1("select id from items where rubro = 'MANO OBRA' order by id limit 1");
  const prov = sql1(`insert into proveedores (ruc_o_cod, razon_social, comprobante_habitual) values ('${ruc}', '${razon}', 'RXH') returning id`);
  const obra = sql1(`insert into obras (id, empresa_id, nombre, presupuesto_estado) values (-${n}, ${empresa}, 'E2E SUSPENSION ${n}', 'PUBLICADO') returning id`);
  const partida = sql1(`insert into partidas (obra_id, codigo, etapa, requerimiento, item_id, cantidad, pu)
    select ${obra}, 'E2E-1', (select codigo from etapas order by orden limit 1), 'REGULAR', ${item}, 100, 100 returning id`);
  const numero = "E2E-4TA";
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
    pagar: () =>
      como(
        "TESORERIA",
        `select pagar_documento(${obra}, '${numero}', null, current_date, 'BCP', 'E2E${n}',
           (select saldo from v_por_pagar where obra_id = ${obra} and numero = '${numero}'), 'pagos/e2e/${n}.pdf', 'voucher.pdf') > 0`,
      ).at(-1),
    borrar: () =>
      sql(`delete from notificaciones where titulo like '%${razon}' or href like '%/${obra}/%' or href like '%${ruc}%';
           delete from cotizacion_accesos where obra_id = ${obra};
           update oc_items set comprobante_id = null where obra_id = ${obra};
           delete from comprobantes where id = ${recibo};
           delete from oc_items where obra_id = ${obra}; delete from ordenes_compra where obra_id = ${obra};
           delete from partidas where obra_id = ${obra}; delete from obra_etapas where obra_id = ${obra}; delete from obras where id = ${obra};
           delete from proveedores where id = ${prov};`),
  };
}

async function ficha(page: Page, o: { ruc: string; razon: string }) {
  await page.goto(`/logistica/proveedores?q=${o.ruc}`);
  await page.locator("main").getByRole("button", { name: new RegExp(escRe(o.razon)) }).first().click();
  const hoja = page.getByRole("dialog", { name: "Proveedor" });
  return { hoja, seccion: hoja.getByRole("region", { name: "Retención de 4ta" }) };
}
const guardar = async (hoja: Locator) => {
  await hoja.getByRole("button", { name: "Guardar" }).click();
  await expect(hoja).toBeHidden();
};

test.describe("@suspension @contabilidad suspensión de 4ta con aprobación de Contabilidad", () => {
  test("la base: solo se guarda con el PDF, sin 0 %, y solo Contabilidad aprueba", () => {
    const ruc = `1099${al_azar()}`;
    const antes = `insert into proveedores (ruc_o_cod, razon_social) values ('${ruc}', 'E2E CONSTANCIA');
      insert into storage.objects (bucket_id, name, metadata) values
        ('documentos', 'proveedores/e2e/${ruc}.pdf', '{"mimetype":"application/pdf"}'),
        ('documentos', 'proveedores/e2e/${ruc}-falso.pdf', '{"mimetype":"image/png"}'),
        ('documentos', 'proveedores/e2e/${ruc}.jpg', '{"mimetype":"image/jpeg"}');`;
    const poner = (path: string | null) =>
      `update proveedores set suspension_4ta_fecha = current_date - 1, suspension_4ta_operacion = '12345678',
         suspension_4ta_path = ${path ? `'proveedores/e2e/${path}'` : "null"} where ruc_o_cod = '${ruc}'`;
    for (const [caso, path] of [["solo el N° de operación", null], ["una imagen", `${ruc}.jpg`], ["una imagen con nombre .pdf", `${ruc}-falso.pdf`], ["sin subir", `${ruc}-no.pdf`]] as const)
      expect(() => como("LOGISTICA", poner(path), antes), caso).toThrow(new RegExp(escRe(FALTA)));

    const mias = `(select k.* from constancias_4ta k join proveedores p on p.id = k.proveedor_id where p.ruc_o_cod = '${ruc}') c`;
    expect(como("LOGISTICA", `${poner(`${ruc}.pdf`)}; select estado from ${mias}`, antes).at(-1)).toEqual(["POR_APROBAR"]);
    expect(() => como("LOGISTICA", `update proveedores set retencion_4ta_pct = 0 where ruc_o_cod = '${ruc}'`, antes)).toThrow(/no puede ser 0 %/);

    // Logística no se aprueba sola.
    const cargada = `${antes} ${poner(`${ruc}.pdf`)};`;
    const id = `(select k.id from constancias_4ta k join proveedores p on p.id = k.proveedor_id where p.ruc_o_cod = '${ruc}')`;
    expect(() => como("LOGISTICA", `update constancias_4ta set estado = 'APROBADA' where id = ${id}`, cargada)).toThrow(/permission denied/);
    expect(() => como("LOGISTICA", `insert into constancias_4ta (proveedor_id, fecha, path, estado) values (1, current_date, 'x.pdf', 'APROBADA')`)).toThrow(/permission denied/);
    expect(() => como("LOGISTICA", `select resolver_suspension_4ta(${id}, true)`, cargada)).toThrow(/No tienes permiso/);
    expect(() => como("TESORERIA", `select resolver_suspension_4ta(${id}, true)`, cargada)).toThrow(/No tienes permiso/);
    expect(como("JEFE_OPERACIONES", `select count(*) from constancias_4ta`, cargada).at(-1)).toEqual(["0"]);
    expect(() => como("CONTABILIDAD", `select resolver_suspension_4ta(${id}, false, '  ')`, cargada)).toThrow(/por qué se rechaza/);
    expect(como("CONTABILIDAD", `select resolver_suspension_4ta(${id}, true) is not null; select estado from constancias_4ta where id = ${id}`, cargada).at(-1)).toEqual(["APROBADA"]);
    expect(() => como("CONTABILIDAD", `select resolver_suspension_4ta(${id}, true); select resolver_suspension_4ta(${id}, false, 'otra vez')`, cargada)).toThrow(/ya se resolvió/);
  });

  test("el Admin crea la cuenta del Jefe de Contabilidad y también entra a Suspensiones", async ({ abrir }) => {
    const email = `e2e-conta-${al_azar()}@erp.local`;
    try {
      const admin = await abrir("admin", "/admin");
      await admin.getByRole("button", { name: "Nuevo usuario" }).click();
      const hoja = admin.getByRole("dialog", { name: "Nuevo usuario" });
      await hoja.getByLabel("Nombre").fill("Prueba E2E");
      await hoja.getByLabel("Correo").fill(email);
      await hoja.getByRole("button", { name: "Rol", exact: true }).click();
      await admin.getByRole("listbox", { name: "Rol" }).getByRole("option", { name: "Jefe de Contabilidad", exact: true }).click();
      await hoja.getByRole("radio", { name: "Contraseña" }).click();
      await hoja.getByRole("button", { name: "Crear cuenta" }).click();
      await expect(admin.getByRole("dialog", { name: "Cuenta creada" })).toBeVisible();
      expect(sql1(`select p.rol from perfiles p join auth.users u on u.id = p.user_id where u.email = '${email}'`)).toBe("CONTABILIDAD");
      await admin.goto("/contabilidad/suspensiones");
      await expect(admin.getByRole("heading", { name: "Suspensiones" })).toBeVisible();
    } finally {
      sqlScript(`delete from public.perfiles where user_id in (select id from auth.users where email = '${email}');
                 delete from auth.users where email = '${email}';`);
    }
  });

  test("Contabilidad entra solo a lo suyo: lo que escribía en el MVP está cerrado", () => {
    expect(como("CONTABILIDAD", "select rol_actual()").at(-1)).toEqual(["CONTABILIDAD"]);
    for (const s of ["select contabilizar_comprobante(1)", "select crear_orden_pago(1, 1, 'x', 1, current_date, 'x')", "select asignar_cuenta_item(1, '60')", "select emitir_guia(1, 'x', 'x')"])
      expect(() => como("CONTABILIDAD", s), s).toThrow(/permission denied for function/);
    expect(() => como("CONTABILIDAD", "insert into cuentas_contables (codigo, denominacion) values ('99999', 'E2E')")).toThrow(/row-level security/);
    expect(() => como("CONTABILIDAD", "select pagar_documento(1, '1', null, current_date, 'BCP', '1', 1, 'x', 'x')")).toThrow(/No tienes permiso/);
  });

  test("de punta a punta: se sube el PDF, el pago espera, se rechaza, se corrige, se aprueba y se puede quitar", async ({ abrir, revisarPantalla }) => {
    test.setTimeout(120_000);
    test.skip(lima(-1).slice(0, 4) !== lima().slice(0, 4), "el 1 de enero no hay una fecha de ayer del mismo año");
    const o = ordenPorPagar();
    try {
      const log = await abrir("logistica", `/logistica/proveedores?q=${o.ruc}`);
      let f = await ficha(log, o);
      await f.seccion.getByLabel("Suspensión de 4ta categoría").check();
      await f.seccion.getByLabel("Fecha de la constancia").fill(lima(-1));
      await expect(f.seccion.getByRole("status")).toHaveText(FALTA);
      await f.hoja.getByRole("button", { name: "Guardar" }).click();
      await expect(f.hoja.getByRole("alert")).toHaveText(FALTA);
      await f.seccion.locator('input[type="file"]').setInputFiles(IMAGEN);
      await expect(f.hoja.getByRole("alert")).toHaveText(FALTA);
      await f.seccion.locator('input[type="file"]').setInputFiles(PDF);
      await guardar(f.hoja);
      expect(o.constancias()).toEqual([["POR_APROBAR", ""]]);
      // Se calcula como si la tuviera; la retención con que se registró queda anotada.
      expect(o.retencion()).toEqual(["0.00", "160.00"]);
      await expect(log.locator("main")).toContainText("Suspensión por aprobar");

      // Tesorería la ve, pero no la puede pagar (ni por la base).
      const tes = await abrir("tesoreria", `/tesoreria/pago/${o.obra}/${o.numero}`);
      await expect(tes.getByRole("status", { name: "Pago detenido" })).toHaveText("Suspensión de 4ta por aprobar");
      await expect(tes.getByRole("button", { name: "Aprobar pago" })).toBeDisabled();
      await revisarPantalla(tes);
      expect(() => o.pagar()).toThrow(/está por aprobar/);

      // En el link del proveedor, por confirmar.
      const token = sql1(`select token_cotizacion from ordenes_compra where obra_id = ${o.obra}`);
      await log.goto(`/cotizar/${token}`);
      await expect(log.locator("main")).toContainText("por confirmar");

      // Contabilidad la rechaza con su motivo.
      const con = await abrir("contabilidad", `/contabilidad/suspensiones?q=${o.ruc}`);
      const tarjeta = con.locator("main li").filter({ has: con.getByRole("heading", { name: o.razon }) }).first();
      await expect(tarjeta).toContainText("Por aprobar");
      await expect(tarjeta.getByRole("link", { name: "Ver constancia (PDF)" })).toBeVisible();
      await expect(tarjeta.getByRole("region", { name: "Pagos que esperan" })).toContainText(`OS ${o.numero}`);
      await revisarPantalla(con);
      await tarjeta.getByRole("button", { name: "Rechazar" }).click();
      const rechazo = con.getByRole("dialog", { name: "¿Rechazar la suspensión?" });
      await expect(rechazo.getByRole("button", { name: "Sí" })).toBeDisabled();
      await rechazo.locator("textarea").fill("La constancia es de otra persona");
      await rechazo.getByRole("button", { name: "Sí" }).click();
      await expect(con.locator("main")).toContainText("Sin constancias");
      expect(o.constancias()).toEqual([["RECHAZADA", "La constancia es de otra persona"]]);
      expect(() => o.pagar()).toThrow(/fue rechazada/);
      await tes.reload();
      await expect(tes.getByRole("status", { name: "Pago detenido" })).toHaveText("Suspensión de 4ta rechazada");

      // Logística ve el motivo en la orden y el PDF rechazado no se puede borrar.
      await log.goto(`/logistica/ordenes/${o.obra}/${o.numero}?tipo=OS`);
      await expect(log.getByRole("status", { name: "Suspensión de 4ta" })).toContainText("La constancia es de otra persona");
      const path = sql1(`select path from constancias_4ta where proveedor_id = ${o.prov}`);
      const env = Object.fromEntries(
        fs.readFileSync(".env.local", "utf8").split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^["']|["']$/g, "")]),
      );
      const jwt = (await sesionApi(SB, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, env.SUPABASE_SECRET_KEY, ROLES.logistica)).access_token;
      await fetch(`${SB}/storage/v1/object/documentos/${path}`, { method: "DELETE", headers: { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY, Authorization: `Bearer ${jwt}` } });
      expect(sql1(`select count(*) from storage.objects where bucket_id = 'documentos' and name = '${path}'`)).toBe("1");

      // Sube otra: vuelve a «por aprobar», y Contabilidad la aprueba.
      f = await ficha(log, o);
      await expect(f.seccion.getByRole("status")).toHaveText("Rechazada: La constancia es de otra persona");
      await f.seccion.locator('input[type="file"]').setInputFiles(PDF);
      await guardar(f.hoja);
      expect(o.constancias().map((c) => c[0])).toEqual(["RECHAZADA", "POR_APROBAR"]);
      await con.goto(`/contabilidad/suspensiones?q=${o.ruc}`);
      await tarjeta.getByRole("button", { name: "Aprobar" }).click();
      await con.getByRole("dialog", { name: "¿Aprobar la suspensión?" }).getByRole("button", { name: "Sí" }).click();
      await expect(con.locator("main")).toContainText("Sin constancias");
      expect(o.constancias().map((c) => c[0])).toEqual(["RECHAZADA", "APROBADA"]);
      for (const rol of ["TESORERIA", "LOGISTICA"])
        expect(sql1(`select count(*) from notificaciones where user_id = '${uidDe(rol)}' and tipo = 'SUSPENSION_APROBADA' and titulo like '%${o.razon}'`), rol).toBe("1");
      await tes.reload();
      await expect(tes.getByRole("status", { name: "Pago detenido" })).toHaveCount(0);
      expect(o.pagar()).toEqual(["t"]);

      // Quitarla: vuelve la retención.
      f = await ficha(log, o);
      await expect(f.seccion.getByRole("status")).toHaveText("Aprobada");
      await f.seccion.getByLabel("Suspensión de 4ta categoría").uncheck();
      await guardar(f.hoja);
      expect(o.retencion()).toEqual(["160.00", "160.00"]);
      expect(o.constancias().map((c) => c[0])).toEqual(["RECHAZADA", "ANULADA"]);
    } finally {
      const subidos = sql(`select name from storage.objects where bucket_id = 'documentos' and name like 'proveedores/${o.ruc}/%'`).map((f) => f[0]);
      o.borrar();
      await borrarArchivos(subidos);
    }
  });
});
