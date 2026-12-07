import type { Rol } from "./types";

/**
 * Prod 1: solo entran Logística, Tesorería, Gerencia, el Jefe de Contabilidad, el Jefe y el Ingeniero de Operaciones
 * (y Admin). El Ingeniero tiene exactamente lo mismo que el Jefe: solo ver el seguimiento (la base lo trata como Jefe).
 * Los demás roles siguen en la base para migrar después al sistema completo, pero no tienen módulo aquí.
 */
export const ROLES_PROD1: readonly Rol[] = ["LOGISTICA", "TESORERIA", "GERENCIA", "CONTABILIDAD", "JEFE_OPERACIONES", "OPERACIONES", "ADMIN"];

/** Los que solo ven el seguimiento de compras (Jefe e Ingeniero de Operaciones). */
export const ROLES_SEGUIMIENTO: Rol[] = ["JEFE_OPERACIONES", "OPERACIONES"];

export const rolEnProd1 = (rol: Rol) => ROLES_PROD1.includes(rol);

/** Pantallas que no existen en prod 1 (los avisos viejos que apuntan ahí quedan sin enlace). */
const QUITADAS = [
  "/residente",
  "/rrhh",
  "/logistica/requerimientos",
  "/gerencia/solicitudes",
  "/operaciones/requerimientos",
  "/operaciones/solicitudes",
  "/operaciones/valorizaciones",
  "/operaciones/obra",
];

/** Lo que Contabilidad tiene en prod 1 (el resto de /contabilidad es del MVP). */
const CONTABILIDAD = ["/contabilidad/registro", "/contabilidad/suspensiones", "/contabilidad/retenciones", "/contabilidad/por-revisar", "/contabilidad/items"];

const bajo = (href: string, r: string) => href === r || href.startsWith(`${r}/`) || href.startsWith(`${r}?`);

export const rutaEnProd1 = (href: string) =>
  bajo(href, "/contabilidad") ? CONTABILIDAD.some((r) => bajo(href, r)) : !QUITADAS.some((r) => bajo(href, r));
