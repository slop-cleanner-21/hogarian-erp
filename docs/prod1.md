# Prod 1

Versión de producción reducida del ERP de Hogarian. Se separó del MVP el 03/11/2026, desde el tag
`checkpoint-antes-prod1` (commit `4bd6baf`) del repo `hogarian-erp-mvp1`.

Hay que ponerla en uso rápido. El MVP sigue aparte con todos los módulos; más adelante se continúa
desde el MVP, se toman de aquí las mejoras que sirvan y se migran los datos.

**Regla:** los cambios que se piden para prod 1 (simplificar, quitar cosas) **no** se llevan al MVP.
Una corrección del MVP sí puede traerse aquí (`git fetch mvp && git cherry-pick <commit>`). Por eso el
código del MVP se toca lo mínimo, para que los cherry-picks entren sin conflictos.

## Módulos y roles

| Rol | Qué tiene |
|---|---|
| **Tesorería** | Aprobación y pago de OC y OS (sin órdenes de pago de Contabilidad). Presupuesto de la obra enfocado en lo pagado y lo pendiente de pago. |
| **Logística** | OC, OS, proveedores, transportistas e ítems (los pide a Contabilidad, sin tolerancia, y los clasifica). Sin la pestaña Requerimientos ni nada de residentes. Registra la guía de remisión y crea las OS de mano de obra. Pide adicionales, que aprueba Gerencia. Revisa la detracción de sus facturas cuando Contabilidad la cambia. |
| **Gerencia** | Obras: carga y publica presupuestos, con el mínimo del SPOT y los adicionales (los agrega directo o aprueba los que pide Logística). Seguimiento (la misma vista que el del Jefe de Operaciones, con subtotales y total en S/), órdenes e **ítems** (también los pide a Contabilidad, con su tolerancia). |
| **Jefe de Contabilidad** | **Registro** (todo lo hecho por el sistema, con lo morado y si está en Soluflex), suspensiones de 4ta por aprobar, Retenciones, **Ítems** (aprueba los nuevos y define su cuenta contable y su detracción), **Por revisar** (facturas con pagos afectadas por un cambio de detracción, y las órdenes que juntan detracciones distintas) y consulta de órdenes. No paga ni crea órdenes: lo que el MVP le dejaba escribir está cerrado en la base (`fn_cierre_mvp_contabilidad`; migración `prod1_suspension_aprobacion`). No hay Asistente. |
| **Jefe de Operaciones** | Solo el seguimiento de compras de Logística, sin nada de dinero ni contable: ni montos ni P.U. en pantalla, y la base no le da las tablas con precios, montos o datos contables (órdenes, partidas, ítems, proveedores, parámetros, adjuntos, valorizaciones). Su seguimiento sale de vistas sin montos (`v_seguimiento_partida`, `v_entregas_partida`; migración `prod1_operaciones_sin_dinero`). |
| **Ingeniero de Operaciones** | Exactamente lo mismo que el Jefe: solo ver el seguimiento. Para la base es un Jefe (`rol_actual()` / `rol_en()` lo tratan como `JEFE_OPERACIONES`, migración `prod1_ing_operaciones`), así hereda todas sus restricciones; en `perfiles` queda su rol (`OPERACIONES`), para migrar al MVP. |
| Admin | Todo lo anterior y **Usuarios** (`/admin`, desde su menú). |

**Una persona puede tener varios roles** (migración `prod1_varios_roles`), por ejemplo Tesorería y Gerencia. Trabaja con uno
a la vez y cambia desde su menú; así las reglas de cada rol siguen iguales (varias son restricciones, y sumar permisos las
rompería). `perfil_roles` guarda todos sus roles y `perfiles.rol` el de ahora; los asigna solo el Admin («Otros roles» en su
ficha) y `cambiar_rol` revisa en la base que sea uno de los suyos. Una pantalla de otro de sus roles (un aviso, un link) ofrece
cambiar con un toque y la abre (`/rol`). Lo que mira a la persona usa todos sus roles: los avisos le llegan por todos, puede
firmar por una empresa si uno es Gerencia (mientras firme, no se le puede quitar) y el DNI es obligatorio si tiene Gerencia. Si
tiene la app abierta en dos dispositivos, el otro toma el cambio al renovar su sesión (hasta 1 h); mientras, la base le niega
lo del rol anterior.

Residente y RRHH **no entran**. Sus roles siguen en la base
(para migrar al MVP), pero `requireSesion` los manda a `/sin-acceso` (`src/lib/prod1.ts`). De las pantallas de Contabilidad del MVP
solo existen las que prod 1 usa (`rutaEnProd1`).

## Decisiones de flujo (propias de prod 1)

- **Guía de remisión:** la registra Logística en un solo paso, con los datos del traslado, el N° de
  guía y el PDF o la foto (RPC `registrar_guia`). Si se anula la OC, Logística marca «Ya se anuló en
  SUNAT». Como la registra la misma Logística, una OC que requiere guía **no se envía a Tesorería**
  sin ella (`enviar_a_tesoreria` la rechaza y el botón pasa a «Falta la guía de remisión»). El aviso
  de Tesorería («Falta la guía…») queda solo para datos viejos o del MVP.
  «Requiere guía» se marca al crear la OC, se puede cambiar en Cotizando y Facturar y se decide por última vez al
  **registrar la factura**; desde ahí queda fijo, también en la base (`set_requiere_guia`): sin guía,
  la OC pasa **directo a Tesorería** en cuanto queda facturada («Registrar y enviar a Tesorería»); con guía,
  espera en la pestaña «Guía» y se envía sola al registrarla.
- **Envío automático a Tesorería:** una orden facturada que ya tiene lo que le toca (la guía registrada si la
  requiere, el contrato firmado si es OS) se envía sola. La base lo resuelve en `enviar_si_lista`, que la app
  llama tras registrar el comprobante, la guía o el contrato firmado, confirmar los precios (tras un rechazo
  con la factura conservada). Ya no quedan órdenes «Por enviar»; el botón «Enviar a
  Tesorería» solo aparece en datos viejos. Las del Excel que ya están completas pasan a Tesorería con el último
  seed (`supabase/seed/prod1_envio.sql`), salvo las rechazadas.
- **N° de orden:** lo pone la base: **una sola serie por empresa** para OC y OS (como la lleva Logística en Soluflex LO), contando
  las anuladas; en Nueva OC / OS no se escribe. Una OS u OC anulada nunca repite su número y ninguna orden nueva repite el de otra
  de su empresa, aunque sea de otra obra (`siguiente_numero_oc`, `fn_numero_unico_empresa`; migración `prod1_numeracion_empresa`).
  La serie es la primera tirada de números de 6 dígitos de la empresa: lo que está a más de 100 de distancia son errores de tipeo
  del Excel (1000139, 100669) y no la mueven. Hasta el 17/11/2026 la serie era por obra y dio números repetidos en la empresa y
  fuera de serie (Virgen del Mar desde 1000140, San Pedro 1 desde 100670). Las órdenes que ya habían salido (contrato firmado,
  PDF, pago) conservan su número porque sus documentos lo citan; las repetidas que aún no habían salido tomaron uno nuevo
  (`corregir_numeros_repetidos`). El cruce con LO está en `Soluflex Analisis/migracion-app-a-soluflex.md` § 9 (fuera del repo).
- **OS: comprobante y contrato.** Al crear la OS, Logística elige el comprobante (recibo por honorarios o
  factura; parte del habitual del proveedor) y la **fecha de inicio** de los trabajos (obligatoria). La de fin
  es la fecha de la OS, que se emite cuando ya se sabe cuándo trabajaron: el inicio no puede ser posterior.
  - RHE → **contrato de locación de servicios**, con el concepto del recibo.
  - Factura → **contrato comercial** de prestación de servicios, sin concepto (plantilla provisional, hasta
    que llegue la definitiva).
  - Si al facturar (o al corregir el comprobante) llega el otro, el contrato se **regenera**: el firmado se quita de
    la orden (el archivo queda) y hay que enviarlo y firmarlo de nuevo. Lo hace la base en la misma transacción que
    el registro (`fn_os_comprobante`); una OS ya en Tesorería no cambia de comprobante sin un rechazo. Una OS solo
    acepta factura o recibo por honorarios.
  - El contrato lleva la firma de la empresa sobre la línea (tabla `empresa_firmas`, una por empresa: un gerente puede firmar por
    varias, con un sello distinto en cada una; sin ella, la del gerente firmante), pero no su nombre ni su DNI. La sube y la cambia
    el gerente que firma por esa empresa en «Mi firma» (una por cada empresa suya), o el Admin (todas): debajo va la empresa (su rol en el contrato, razón social y RUC), como el proveedor; sin firma subida, el espacio en
    blanco para firmar. La empresa comparece «debidamente representada». El contrato del link del proveedor va sin la imagen de la
    firma (cualquiera con el link podría copiarla).
  - **El contrato no puede ser el comprobante:** al subirlo, si es el mismo archivo que la factura o el recibo de la orden (mismo MD5
    y tamaño en el almacenamiento), se rechaza («Ese archivo es el comprobante … de la orden, no el contrato»). Lo revisa la app y la
    base (`fn_contrato_no_comprobante`, migración `prod1_contrato_no_comprobante`; así no se lo salta una app abierta desde antes de
    un despliegue), y al enviar a Tesorería solo cuenta un contrato que no sea un comprobante de la orden (`os_contrato_valido`).
  - **Servicios sin contrato** (migración `prod1_servicio_sin_contrato`): hay servicios que no dan para un contrato (un alquiler de
    winche por horas). Logística marca el servicio (`items.sin_contrato`) en Ítems › Servicios (columna «Sin contrato») o al crear la
    OS (bloque «Contrato», por servicio; queda en el catálogo). Una OS cuyos servicios son **todos** sin contrato va a Tesorería sin el
    firmado (`os_lleva_contrato` en `enviar_a_tesoreria` / `enviar_si_lista`), su detalle dice «Contrato · No lleva» y el link del
    proveedor no le ofrece uno para firmar; con uno que sí lo lleve, se sigue pidiendo. La marca es del servicio y no de la orden, para
    que no sea una forma de saltarse el contrato en cualquier OS.
  - Arriba del contrato va el **logo de la empresa** (PNG para PDF en `public/empresas/pdf/`: react-pdf no lee
    WebP ni SVG; `logoPdfEmpresa`).
- **Link del proveedor:** mientras la orden está «Cotizando» cotiza en él; desde que se confirman los precios, el
  mismo link le muestra su orden, solo para ver (nada se sube desde ahí, tampoco el contrato firmado):
  - precios confirmados, total y estado (Confirmada, En pago, Pagada, constancia enviada);
  - la retención de 4ta (o «Retención 4ta · por confirmar» mientras su suspensión no esté aprobada) y la detracción de su comprobante;
  - sus pagos (fecha, banco, N° de operación, monto) con el voucher;
  - en una OS, el contrato: el firmado si Logística ya lo subió; si no, el contrato para firmar (generado en el
    servidor, con el logo).

  No ve el presupuesto, la revisión interna (sobreprecio, rechazos y sus motivos), cuentas, la factura ni la guía.
  Los archivos los entrega `/cotizar/<token>/archivo`, que valida el token en la base (`archivo_link`, solo con la
  clave secreta) sin mostrar el almacenamiento. El link **vence 15 días después del pago** (`link_vigente`) o al
  anularse la orden; rechazar por precios lo renueva.
- **Retención por garantía** (OS; distinta de la de 4ta y anterior a ella): Logística la define al crear la OS, por tipo de
  partida: mano de obra 5 %, subcontratos 0 % y adicionales 0 % por defecto (`src/lib/garantia.ts`); después no se cambia. Va por
  línea (`oc_items.ret_garantia_pct`). El P.U. sigue siendo el acordado (contra él se compara el presupuesto) y `parcial` es el
  neto: el proveedor factura y cobra el neto (S/ 1,000 al 5 % son S/ 950) y la 4ta se calcula sobre ese comprobante. Al proveedor se le
  comunica por la misma OS: en el PDF de la orden, en su link (ya confirmada) y en el contrato, los P.U. van netos (P.U. × 95 %), sin
  renglón de retención; el contrato dice además que esos precios ya descuentan la retención y que se le devuelve al cierre. La base no
  acepta otro total (`fn_exigir_neto`, S/ 1 de margen por redondeo): con el 100 %, lo retenido se pagaría dos veces. Las pantallas
  muestran cada línea a cantidad × P.U. y restan lo retenido en el total. En el Excel exportado va el P.U. neto.
- **N° de valorización** (migración `prod1_valorizacion`): campo opcional de las OS, solo el número. Logística lo pone al crear la
  OS o en la cabecera de la orden en cualquier momento (también pagada, recibida o histórica; anulada no). Se ve en la orden, en las
  listas de Logística y Tesorería («Val. 3»), en el pago y en la consulta. No cambia montos, contrato ni PDF. (`valorizacion_id` es de
  las valorizaciones del MVP.)
- **OS de retenciones** (Proveedores › Retenciones, `/logistica/retenciones`, vista `v_os_retenidas`): lo retenido por proveedor y
  obra: por devolver (OS ya pagadas), sin pagar (aún no se retuvo) y devuelto. Con la obra cerrada, Logística crea una OS por
  proveedor y obra (`crear_orden_retencion`): recibo por honorarios con el concepto «Retenciones de la obra X», una línea por
  partida con cantidad 1 y el monto como precio aprobado, para que el total sea lo retenido al céntimo. Sigue el recorrido normal,
  con su contrato de locación, que lista las OS retenidas. Cada OS devuelta queda marcada (`retenida_en`) y no se devuelve dos
  veces; si la OS de retenciones se anula, vuelve a estar por devolver. Su monto no se cambia (Tesorería no la rechaza por precios) y su
  P.U. no cuenta como precio del ítem. En el contexto de la orden, lo retenido figura por pagar hasta que entra en esa OS. Al cerrar la obra, Logística recibe el aviso con el monto.
  **Históricos** (migración `prod1_garantia_historica`, `fn_garantia_historica`): la mano de obra al 95 % del presupuesto está a su
  neto en el Excel. Precio, parcial, comprobantes y pagos no se tocan: `oc_items.pu_bruto` guarda el P.U. acordado y lo retenido es
  la diferencia, al céntimo (si la orden vuelve a cotización, pasa a llevarla como una nueva: P.U. al 100 % y el %). **Excepción:** en una obra donde ya se pagó el ítem «RETENCION 5%», la devolución se hizo a un proveedor
  por la cuadrilla: sus OS quedan devueltas en esa orden y no se vuelven a pagar. Las líneas a otros porcentajes (0.855, 0.8938…)
  no se marcan: no se sabe cuánto de esa rebaja es retención.
- **Retención de 4ta categoría** (LIR art. 71): solo en recibos por honorarios de **más de S/ 1,500**, por el %
  del proveedor (8 % por defecto; Logística lo cambia en su ficha, **nunca a 0 %**: así la retención no vuelve cuando la suspensión
  vence). La ficha dice cuándo no se cobra: en recibos de hasta S/ 1,500 y en los que se paguen mientras rige la suspensión (del día
  siguiente a la constancia al 31/12, `src/lib/retencion.ts`). Tesorería paga el neto y la retención queda registrada. **La calcula
  la base** (`fn_retencion_4ta`): al registrar o corregir un comprobante rechaza cualquier otra («La retención de 4ta de este recibo
  es S/ …»), y en la pantalla se muestra calculada, sin editar. Corregir un comprobante sin cambiar tipo, fecha ni total la deja como
  estaba. **La retención se hace al pagar** (migración `prod1_retencion_al_pagar`): mientras el recibo no tenga pagos ni asiento, se
  revisa con la fecha de hoy (al guardar o cambiar la suspensión, y al abrir la orden en Tesorería o en Logística:
  `refrescar_retencion_orden`). Un cambio de % no mueve la de un recibo ya registrado; los históricos y los ya pagados no cambian.
- **Suspensión de 4ta: solo con su PDF y aprobada por Contabilidad** (migración `prod1_suspension_aprobacion`):
  - Logística la marca en la ficha del proveedor con la fecha y el **PDF** de la constancia (Formulario 1609); una foto no vale y el
    N° de operación es opcional. Sin el PDF: «Falta la constancia de suspensión de 4ta categoría (PDF)», también en la base (ruta
    `proveedores/` y tipo PDF). No hay aprobación recibo por recibo.
  - Cada constancia queda en `constancias_4ta` (`POR_APROBAR`, `APROBADA`, `RECHAZADA`, `ANULADA`); solo la escriben el disparador del
    proveedor y `resolver_suspension_4ta`. De cada año rige la última cargada: la de 2027 no cambia los recibos de 2026. Cambiar el
    archivo o la fecha vuelve a «Por aprobar». El PDF de una constancia no se puede borrar.
  - **Por aprobar:** los recibos se calculan como si la tuviera (sin retención) y todo avanza hasta Tesorería, salvo el pago: la base
    lo rechaza (disparador en `pago_aplicaciones`; la regla está en `v_recibos_en_espera_4ta`) y junto al botón dice «No pagar:
    suspensión de 4ta por aprobar». La orden de Logística lo dice con un enlace al proveedor, y otro recibo que se registre mientras tanto avanza y
    queda igual de detenido (se advierte al registrarlo).
  - **Aprobada:** se paga sin retención; Logística compra con ella sin otro permiso.
  - **Rechazada** (con motivo): la orden queda lista para pagar, sin retención y detenida («No pagar: suspensión de 4ta rechazada»). Logística
    sube otro PDF (vuelve a «Por aprobar») o desmarca la suspensión: vuelve la retención a los recibos sin pagar.
  - **Contabilidad › Suspensiones** (`/contabilidad/suspensiones`): Por aprobar (la más antigua primero), Aprobadas, Rechazadas y
    Todas; cada una con su PDF y los pagos que la esperan.
  - Las conocidas por RUC (`suspensiones_4ta`, solo para la base; seed `suspensiones_4ta.sql`, datos reales, fuera del repo) ponen la
    fecha y el N° a un proveedor nuevo, pero **no se aplican hasta que se suba su PDF**. Las que ya estaban sin PDF no se borran
    (esos proveedores se pueden seguir editando) y dejan de aplicar. Con un recibo de más de S/ 1,500 sin suspensión aprobada, Nueva
    OS y el detalle de la orden avisan qué falta.
- **La retención cambia: se avisa al proveedor antes de pagar** (migración `prod1_retenciones_aviso`):
  - `comprobantes.retencion_informada` guarda la retención con la que se registró cada recibo. Si un recibo sin pagar termina con
    otra y ya está resuelta (se aprobó su suspensión, se quitó, o dejó de regir al cambiar de año), queda **por avisar**
    (`v_retencion_por_avisar`, la única regla). Mientras la suspensión esté por aprobar o rechazada todavía no hay aviso.
  - Logística recibe el aviso, lo ve en la lista («Avisar retención») y en la orden: retención antes y ahora, neto y el WhatsApp
    escrito (nombra el recibo, no la orden). **«Confirmar envío»** (Logística o Admin, `confirmar_aviso_retencion`) lo cierra; si
    la cifra cambió mientras tanto, la base pide avisar de nuevo. Hasta entonces la base no deja pagar (disparador en
    `pago_aplicaciones`) y Tesorería ve «No pagar: retención nueva sin avisar». Al confirmar, si la orden ya estaba en
    Tesorería, Tesorería recibe «lista para pagar».
  - Corregir tipo, fecha o total del recibo lo registra de nuevo (sin aviso). Un recibo pagado no cambia ni avisa.
- **Contabilidad › Retenciones** (`/contabilidad/retenciones`, vista `v_recibos_retencion`): los recibos por honorarios vigentes,
  con pestañas Todos, En alerta, Por pagar, Pagados e Históricos, buscador y filtros por obra, proveedor y fecha del recibo.
  - **En morado** (alerta): más de S/ 1,500, sin retención y sin una suspensión **aprobada** que cubra el día del pago (sin pagar,
    hoy). Dice por qué: sin suspensión, falta el PDF, por aprobar, rechazada o que aún no regía. Una aprobada que después se quita
    sigue cubriendo lo que se pagó mientras regía (`constancias_4ta.aprobada_at`).
  - Los históricos ya pagados no alertan y solo están en su pestaña; con saldo por pagar siguen las reglas normales.
  - En un recibo pagado o en alerta Contabilidad puede dejar una observación (`retencion_observaciones`, solo por
    `observar_retencion`, queda en la auditoría): no cambia el pago. Contabilidad no edita retenciones.
- **Contabilidad › Registro** (`/contabilidad/registro`, vista `v_registro_contable`; migración `prod1_registro_contable`): para
  revisar lo manejado por el sistema. Una fila por comprobante vigente y una por orden (no anulada) con ítems sin comprobante.
  - Pestañas Todo, Problemas, Falta en Soluflex y En Soluflex; buscador y filtros por período (según la fecha del comprobante, del
    pago o de la orden), tipo de comprobante, empresa, obra, rubro, regular o adicional, proveedor, pago, problemas con o sin
    observación y origen (por defecto, lo hecho por el sistema; también lo del Excel). «Separar por» obra, comprobante, rubro,
    proveedor, empresa o mes, con la cantidad y la suma de cada grupo.
  - **En morado** lo que Contabilidad resuelve con Logística fuera del sistema: la alerta de la retención de 4ta y la detracción por
    revisar. Ahí anota cómo se resolvió (es la misma observación de Retenciones y de Por revisar), para decidir después cómo se sube
    a Soluflex. Las órdenes mezcladas no van en morado (están en Por revisar › Mezcladas).
  - **Soluflex** (migración `prod1_soluflex_origen`) separa lo **subido desde el ERP** (y qué día), lo que **ya estaba**, lo que
    quedó **por confirmar** (cruzado solo por el monto) y, de lo que no está, **el motivo** de la última revisión, o que ya está
    resuelto («Ya resuelto al …»; subirlo se decide aparte); lo que no se ha revisado dice «Sin evaluar para subir». En las pestañas de Soluflex la lista se
    separa así sola, y hay un filtro «Soluflex».
  - Es una foto, no una conexión: `comprobante_soluflex` (voucher, mes, día de subida o motivo) y `soluflex_cortes` (hasta qué día se miró cada
    empresa) solo los lee Contabilidad y solo los escribe la carga por SQL, que se arma fuera del repo desde las exportaciones
    (`Soluflex Analisis/scripts/marcar_en_erp.py`, cruza empresa, RUC, serie y número; reemplaza todo lo marcado). Lo registrado
    allá después del corte aparece como que no está hasta la siguiente carga.
- **Detracción** (SPOT; migración `prod1_items_detraccion`, `src/lib/detraccion.ts`): la define **Contabilidad en el ítem**, para
  todas las obras: «Lleva» (código SPOT y %), «No lleva» o **sin definir** (los que ya estaban; cuenta como que no lleva). Dos ítems
  con el mismo código tienen siempre el mismo %: al cambiarlo en uno cambia en todos. Solo la llevan las facturas (OC y OS) de **más**
  de S/ 700 (700 exactos no; el mínimo lo sigue poniendo Gerencia en Obras; transporte de bienes, abajo); un recibo por honorarios nunca. **Va al sol** (de .50
  para arriba sube). La base la hace cumplir: si no corresponde no acepta ninguna; si corresponde, no puede ser 0 (Logística puede
  ajustar el monto al de la factura). Gerencia ya no marca detracciones por obra: la tabla `detracciones` queda solo como historia.
  - **Transporte de bienes (027)** (migración `prod1_detraccion_transporte`): una factura cuyas líneas son **todas 027** lleva
    detracción desde **más de S/ 400** (R.S. 073-2006/SUNAT, art. 2.1; su comprobante no puede incluir otras operaciones). Una que
    junta flete con otra cosa sigue el mínimo de Obras. El valor referencial (D.S. 020-2021-MTC), cuando es mayor que el importe,
    no se calcula: Logística puede ajustar el monto.
  - **No se mezcla al crear la orden:** una orden nueva lleva **un solo código, o ninguno** (los que no llevan y los sin definir van
    juntos), sea cual sea su comprobante. En Nueva OC / OS los incompatibles se desactivan («Tiene otro código de detracción: va en
    otra orden») y la base lo rechaza, diciendo qué ítem tiene que definir Contabilidad. Una factura tampoco junta **órdenes
    distintas** con distinta detracción. No se revisan las cargas del Excel, los históricos ni la OS de retenciones.
  - **Las órdenes que ya existen pueden quedar mezcladas** (migración `prod1_detraccion_conviven`, decisión de José Luis del
    04/12/2026): si Contabilidad define después sus ítems con distinta detracción, siguen como están, se facturan juntas y la
    detracción se calcula por línea (cada parte con su %, sobre el total de la factura). Contabilidad las ve en
    **Por revisar › Mezcladas** (vista `v_ordenes_mezcladas`): cada orden con su factura o recibo y sus ítems por detracción, con su
    monto; primero las que pueden llevar detracción y, entre ellas, las hechas en la app y las que faltan pagar. Es solo para verlas. Las históricas ya pagadas no entran.
  - **Cuando Contabilidad define, cambia o quita** una detracción, cada factura vigente de más de S/ 700 (de más de S/ 400 si es solo de transporte) sigue su caso (siempre se
    avisa a Logística):

    | La factura | Qué pasa |
    |---|---|
    | Aún no registrada | Se calcula sola al registrarla |
    | Sin pagar (en Guía / Contrato o en Tesorería) | Se recalcula, la orden sale de Tesorería (no se anula) y queda **por revisar de Logística** |
    | Sin pagar y queda mezclando códigos | No se anula: igual que la anterior si cambia el monto. La orden sale en **Mezcladas** |
    | Con algún pago, contabilizada o de órdenes ya pagadas | No se toca: va a **Contabilidad › Por revisar** |
    | Histórica ya pagada | Nada |

  - **Antes de guardar se confirma** (migración `prod1_detraccion_confirmar`): si el cambio les cambia la detracción a facturas sin
    pagar (también al aprobar un ítem con un código en uso y otro %), la base no guarda nada hasta que Contabilidad lo confirme
    viendo la lista («¿Guardar el cambio?»); si entre tanto cambió, vuelve a preguntar.
  - **Sugerida** (`src/lib/sugerencia-detraccion.ts`): a cada ítem sin definir se le sugiere una por su descripción y su rubro (mano
    de obra → 030 · 4 %; materiales → sin detracción, salvo arena y piedra 009, madera 008 y yeso o cal 039; alquileres 019, acarreos
    021, guardianía y limpieza 022, fletes 027…), con los % de la orientación de SUNAT (`CODIGOS_SPOT`) o el que el código ya tenga.
    Lo que no deja claro si es venta o servicio queda **sin sugerencia**. No define nada: se ve en la lista y en el filtro
    «Sugerencia», y llega lleno a la hoja «Detracción» (si lo marcado comparte sugerencia) y al aprobar un pedido.
  - **Plantilla de Excel** (Contabilidad › Ítems, «Sin definir» y «Todos»; `src/lib/plantilla-items.ts`; migración
    `prod1_detraccion_lote`): «Plantilla Excel» baja lo que se ve con sus filtros, lleno con lo definido o lo sugerido (SI / NO,
    código y, solo si es distinto, %); una fila en blanco no cambia nada. «Cargar Excel» primero muestra qué cambiaría, por grupo.
    Una fila mala (o un código con dos %) rechaza el archivo entero diciendo cuál; lo que cambió en la app después de descargar no
    se pisa. Se guarda **todo a la vez o nada** (`definir_detraccion_lote`), con la misma confirmación de facturas.
    `definir_detraccion` pasa por la misma función. La cuenta contable no va en la plantilla.
  - **Revisión de Logística** (bloque en la orden; «Revisar detracción» en la lista): detracción antes y ahora (editable), lo que se
    le pagará y el mensaje de WhatsApp. **«Confirmar envío»** (`confirmar_detraccion`) la devuelve sola a Tesorería; **«Volver a
    Facturar»** anula la factura si el proveedor emite otra. Mientras tanto la base no deja enviarla ni pagarla. Si la factura se
    corrige, la revisión muestra el monto que quedó.
  - **Por revisar** (`/contabilidad/por-revisar`, pestañas Pendientes, Revisadas y Mezcladas): en las facturas con pagos, la
    detracción registrada y la que correspondería (o que quedó mezclada).
    Contabilidad la marca revisada con una observación; no cambia el pago.
  - **Depositar** la detracción no está en prod 1.
- **OS de mano de obra:** Logística las crea directo, como una OS de subcontrato (sin avances,
  valorizaciones ni retenciones). El seguimiento de mano de obra usa el mismo recorrido que el de
  los subcontratos.
- **Recepción: la registra Logística** (migración `prod1_recepcion_logistica`), en la orden «Enviada» (estado EN_ENTREGA): por ítem,
  lo que llegó, con foto opcional y observación (con observación, aviso a Logística y Operaciones). Cuando llega todo lo pedido, la
  orden pasa a «Recibida». Una orden pasa a «Enviada» cuando Logística confirma que envió la constancia de pago al proveedor
  («Confirmar envío»: abrir WhatsApp o compartir no lo prueba). El mensaje nombra la factura, no el N° de la orden, que es de
  control interno. El contrato de una OS igual: «Enviado» solo con su «Confirmar envío». En el futuro la registrarán los residentes,
  que tendrán que subir foto; ese rol aún no está en prod 1.
- **Logística › OC / OS:** una pestaña por estado, con nombres cortos y en dos filas para que se vean
  todas a 360 px (Borrador, Cotizando, Facturar, Guía en OC o Contrato en OS, Tesorería, Pagada / Enviada, Recibida (las del
  Excel y el MVP), Anulada, Todas). En «Guía» / «Contrato» (facturadas) cada fila dice lo que falta: «Subir guía» o
  «Firmar contrato».
- **Lo que no se debe pagar lo dice:** con la guía faltante, una suspensión de 4ta por aprobar o rechazada, o una nueva retención
  sin avisar, la base rechaza el pago y Tesorería ve **«No pagar»** con el motivo: en la lista «Por pagar» (en todos los diseños,
  antes de que alguien haga la transferencia), arriba de la orden y junto al botón, que queda deshabilitado
  (`src/lib/no-pagar.ts`).
- **Pago completo:** Tesorería paga siempre la orden entera (todo su saldo): el monto viene fijo y
  `pagar_documento` rechaza un pago parcial. Una orden vieja con pago parcial se paga por lo que le falta.
  El total de la orden muestra la detracción y la retención (Logística y Tesorería), para que lo pagado
  menor que el total no parezca un error.
  **Voucher en uno o más archivos** (migración `prod1_vouchers_varios`): Tesorería sube una o varias imágenes o PDF (el voucher
  en varias fotos, o voucher y constancia), hasta 10, y quita las que no van antes de aprobar. `pagar_documento` registra el
  primero y los demás (`p_vouchers_extra`) en la misma transacción que el pago: todos de la carpeta del pago de esa orden, ya
  subidos y sin repetir; si el pago falla, la pantalla borra los subidos.
- **Adicionales:** Gerencia los agrega directo en la obra (bloque «Adicionales», con el presupuesto ya
  publicado), sin la solicitud de Operaciones del MVP (RPC `agregar_adicional`). Un adicional es un grupo de
  partidas con el siguiente N° de la obra («ADIC n»); puede repetir el ítem y la etapa de una regular. Logística
  recibe un aviso que abre Nueva OC u OS. Toda partida adicional lleva la marca «Adicional N»
  (`MarcaAdicional`): editor y avance de Gerencia, presupuesto de Tesorería, Nueva OC y los ítems de una orden.
- **Solicitudes de adicionales** (migración `prod1_solicitudes_adicional`, `/logistica/adicionales` y `/gerencia/adicionales`):
  Logística pide un adicional («Pedir adicional»: obra con el presupuesto publicado y sin cerrar, partidas con etapa, ítem,
  cantidad y P.U., y el motivo; `pedir_adicional`, las mismas reglas que `agregar_adicional`). A Gerencia le llega el aviso
  y lo aprueba o lo rechaza con su motivo, uno por uno o «Aprobar todas» las por aprobar de lo filtrado (estado, obra, quién
  lo pidió, orden y buscador por ítem, obra o motivo). Al aprobarse, cada solicitud es el siguiente «Adicional N» de su obra
  (`resolver_adicionales` llama a `agregar_adicional`, con su aviso a Logística), en el orden en que se pidieron; cada una por
  separado: si una ya no se puede (otra persona la resolvió, la obra se cerró), las demás siguen y la pantalla dice cuál y
  por qué. Tablas propias (`adicional_solicitudes`, `adicional_solicitud_partidas`): las leen Logística y Gerencia, no
  Operaciones (llevan precios); la `solicitudes` del MVP (una partida por solicitud) no se usa. Gerencia también sigue
  agregando adicionales directo en la obra.
- **Consulta de una orden** (`/consulta/orden/…`, la que abre Gerencia): la misma pantalla que el pago de
  Tesorería (`vistaOrden` en `src/app/tesoreria/pago/vista-orden.tsx`, común a las dos), sin el formulario de
  pago ni las acciones: datos y estado, ítems con sus diseños, total con detracción y retención, presupuesto,
  factura con su archivo, PDF de la orden, contrato, guía de remisión, pagos con voucher, rechazos y entregas.
  Para eso Gerencia lee guías, pagos, rechazos, facturas y vouchers (antes solo Logística, Contabilidad y
  Tesorería). El Jefe de Contabilidad también la consulta. El Jefe de Operaciones no entra a la consulta.
- **Sugerencias:** un botón en el encabezado de todas las pantallas (va en `TopBar`, porque varias no llevan menú de usuario), para
  todos los roles: error, mejora o preferencia de diseño, con hasta 5 capturas (también se pegan en la computadora) y, solas, la
  pantalla y el link desde donde se escribe. Al Admin le llega un aviso y las ve en Admin › Sugerencias, con un enlace a esa
  pantalla. Tabla `sugerencias` y bucket `sugerencias`: solo las lee el servidor; cada uno sube a su carpeta y se escribe por
  `enviar_sugerencia`, que solo acepta archivos propios.
- **Usuarios (solo el Admin):** crea cuentas (nombres y apellidos, correo, rol de prod 1, DNI y celular), cambia nombres,
  apellidos, correo, rol, DNI y celular, restablece la contraseña (genera otra temporal),
  desactiva y reactiva. Lo hace el servidor con la clave secreta (`src/lib/supabase/admin.ts`); el registro
  público sigue apagado. Una cuenta desactivada queda baneada: no entra, no renueva su sesión y la base deja
  de darle datos al instante (`rol_actual` / `rol_en` la tratan como sin perfil). El Admin no puede
  desactivarse ni quitarse el rol. Cada usuario cambia su contraseña desde su menú («Cambiar contraseña»).
  Un cambio de rol rige en la base al instante; en las pantallas, al renovarse su sesión (hasta 1 h).
  - **Entregar el acceso** (al crear la cuenta, o después desde su ficha), de una de dos formas; se ve una sola vez,
    para **enviarlo por WhatsApp** a su celular (abre WhatsApp con el mensaje escrito, el Admin lo envía),
    **compartirlo** con el menú del teléfono (WhatsApp, Telegram, correo, SMS…) o copiarlo:
    - **Link de acceso** (por defecto; migración `prod1_bienvenida`, `src/lib/bienvenida.ts`): sirve **una sola vez** y
      vence a los 7 días. Al abrirlo (`/bienvenida/<token>`, sin sesión), el usuario completa sus datos —nombres,
      apellidos, DNI (obligatorio en Gerencia) y celular, **solo esa vez**; después solo los cambia el Admin— y crea su
      contraseña; entra directo y, si el teléfono puede, se le ofrece la huella. La base guarda solo el hash del token y
      lo usa de una vez (`bienvenida_completar`). Generar otro link o una contraseña temporal invalida el anterior;
      hasta usarlo, la cuenta no tiene contraseña.
    - **Contraseña temporal**: el mensaje lleva la dirección de la app, el correo y la contraseña.
  - **Nombres y apellidos van por separado** (`perfiles.nombres`, `perfiles.apellidos`; migración
    `prod1_nombres_apellidos`); `perfiles.nombre` es el completo, que muestra la app, y lo arma la base (trigger). Los
    apellidos son opcionales al crear la cuenta: con el link los completa el usuario.
  - El celular (como el DNI) va en `perfil_privado`: solo lo lee el servidor. Se guarda con el código del país (un
    número de 9 dígitos que empieza con 9 lleva el 51).
- **Rehacer un presupuesto como adicionales** (San Pedro 1 y Adolfo King, mano de obra, 20/11/2026): lo pendiente se baja con
  `guardar_partidas`: la partida sin ninguna orden se quita y la que tiene compras queda en lo comprado (no puede quedar debajo).
  El saldo se sube como un adicional por obra (`agregar_adicional`). Presupuesto, Seguimiento y Nueva OC / OS no muestran una
  partida en 0 sin nada comprado; el editor de Gerencia sí.
- **Presupuesto de la obra (Gerencia):** buscador por ítem y «Filtros» (requerimiento: regular o cada adicional,
  varias etapas, rubro y con o sin P.U.), en la pantalla, sin recargar (`FiltrosHoja` con `local`); las
  partidas nuevas o cambiadas siempre se ven. Las adicionales llevan una franja a la izquierda y dicen
  «Adicional N» (no «ADIC N»), en la grilla y en el celular; el Seguimiento también las marca.
- **Empresas (solo el Admin, Admin › Empresas):** razón social, RUC (11 dígitos), dirección fiscal y quién firma
  sus contratos (un usuario de Gerencia; sin elegir, el gerente con la firma más reciente). El contrato usa la
  razón social, el domicilio y el firmante de la empresa de la orden (`representanteContratos(empresaId)`).
- **Auditoría (solo el Admin, Admin › Auditoría):** todo cambio de la base queda en `audit_log` (trigger
  `fn_audit` en todas las tablas del negocio salvo el propio registro, avisos, push, accesos al link y datos
  demo): quién, cuándo, tabla, registro (su clave primaria) y qué cambió. Lo que el servidor hace con la clave
  secreta (cuentas, firma, DNI) queda a nombre de quien lo hizo (`createAdminClient(actor)` → `x-actor`). La app
  registra además las sesiones —inicio, intento fallido, cierre y cambio de contraseña, con IP y dispositivo— y
  las acciones de cuentas del Admin (`src/lib/auditoria.ts`). Pantalla con pestañas Sesiones / Cambios, filtros
  (usuario, fecha, acción, qué) y CSV. «Sistema» = sin usuario (SQL directo o el proveedor desde su link). Las
  cargas masivas (Excel, seeds) no se auditan (`app.skip_audit`).
- **Exportar Excel** (menú de Logística, Tesorería, Gerencia y Admin; `src/lib/excel-libro.ts`): el mismo `CONTROL DE COSTOS`
  .xlsm con lo que se registró en la app, con sus fórmulas, macros y hojas, y Excel recalcula al abrirlo. No se arma uno nuevo: se
  toma el original (la plantilla, bucket privado `excel`; tiene RUCs y cuentas reales, no va en el repo) y se escriben solo las
  celdas de datos: es lo inverso de `scripts/extract_excel.py`. Entran las órdenes con precios confirmados en adelante (no las
  anuladas), los ítems, proveedores, obras y partidas nuevos y, en las del Excel, lo que cambió (precios, comprobante y pago
  registrados en la app). Una partida quitada en la app deja su fila de GASTOPROG vacía, como las preparadas sin usar (no se
  borra la fila; los códigos salen de la auditoría, que guarda la fila borrada). La línea N de la carga es la N-ésima fila válida de GASTOEJEC: **la plantilla debe ser el mismo archivo
  con el que se generó `excel.sql`** (`npm run excel:plantilla -- <ruta>`). Si una hoja se llena (partidas 10,000, compras 15,951,
  proveedores 500, obras 50), lo dice. Los RUC van como número y el texto de un ítem como lo tiene ITEMS (con sus espacios): si no, las búsquedas del libro (BUSCARV
  de PROVEED e ITEMS) no los encuentran y dan #N/D. Revisado abriéndolo en Excel (`tests/audit/excel-recalc.ps1`, local): sin errores salvo 30
  `#REF!` que ya trae la hoja FILTRO del original. Pesa más de lo que una respuesta del servidor permite: se guarda y se baja con un enlace
  de 2 minutos. Queda en la auditoría. El Jefe y el Ingeniero de Operaciones no lo tienen (lleva lo financiero).
- **Ítems:** Gerencia y Logística los **piden** (Gerencia › Ítems y Logística › Ítems, la misma lista; `pedir_item`) y existen recién
  cuando **Contabilidad los aprueba** poniendo la **cuenta contable** (clase 9, obligatoria) y la **detracción** (Lleva / No lleva);
  la base ya no deja crearlos directo. Si lo rechaza, con motivo, quien lo pidió lo corrige y reenvía, o lo descarta («Pedidos a
  Contabilidad», `item_solicitudes`). La tolerancia de sobreprecio la pone solo Gerencia: la de un pedido de Logística es 0, también en
  la base. Logística sigue clasificando el tipo de material o la especialidad.
  - **Contabilidad › Ítems** (`/contabilidad/items`): «Por aprobar», «Sin definir» (con su contador) y «Todos»; se pueden marcar
    varios y ponerles la cuenta o la detracción de una vez. Los códigos ya usados muestran su %.
  Al escribir la descripción, la hoja muestra los ítems ya existentes con nombre parecido (sin importar
  mayúsculas, tildes ni el orden de las palabras; `src/lib/parecidos.ts`), también los pedidos que esperan; con uno igual no deja
  pedirlo.
- **Requerimientos:** no existen. En el seguimiento, «Por requerir» pasa a «Por comprar» (o «Por
  contratar») y desaparece «Requerido sin comprar».
- **Tesorería › Pagos:** arriba, la misma fila del presupuesto: empresa por su logo, obra (fuera de
  Filtros) y Filtros. Filtros como el del presupuesto: botón con cuántos hay activos y una hoja con
  orden, fecha, monto, proveedor y varias etapas a la vez.
- **Diseños (botón junto a la campana, componente `SelectorDiseno`, con una miniatura por opción):**
  - Listas de Pagos y de OC / OS de Logística, 10 vistas: Lista (la de antes), Compacta, Tarjetas,
    Tabla, Mosaico, y agrupadas Por obra, Por proveedor, Por fecha, Por etapa, Por monto y, solo en
    Pagos, Por empresa (cada grupo con su cantidad y su suma de todo lo filtrado; `grupoDe` /
    `totalesPorGrupo` en `src/lib/diseno.ts`). **Por etapa:** una orden sale en cada etapa que toca, con
    lo que pide en ella (y «de S/ total» si toca varias); en Pagos el saldo o lo pagado se reparte entre
    sus etapas según lo que pide en cada una, así las sumas cuadran con la de la sección.
    En la misma hoja, «Fijar filtros arriba» deja filtros, pestañas y buscador bajo la barra.
  - Sin datos redundantes: en Logística cada pestaña ya es un estado, así que la fila solo lo dice en «Todas» o
    si avisa algo (sobreprecio, la guía o el contrato que falta, anulada); con una obra elegida arriba, las filas
    no la repiten (Logística y Pagos; en «Por proveedor» va la fecha en su lugar). Los agrupados no repiten lo
    que ya dice el grupo.
  - Detalle de una orden (Logística y pago de Tesorería), 10 vistas de los ítems (`ItemsOrden`): Lista
    (la de antes), Compacta, Tabla, Tarjetas, Por etapa, Con avance, Precios, Por importe, Mosaico y
    Resumen. En Logística, mientras se editan los precios, siempre la lista (tiene los campos de P.U.).
  - Se recuerda por pantalla en cookies (`prod1_diseno_<pantalla>`, `prod1_fijar_<pantalla>`).
- **Logística › OC / OS:** arriba, como en Tesorería, el selector de obra (sin empresa) y «Filtros»
  con cuántos hay activos; la hoja (`FiltrosHoja`, la misma de Pagos) tiene orden, estado, fecha, monto,
  proveedor, varias etapas, varios tipos de material y sobreprecio. El buscador va bajo las pestañas.
- **Cambiar el presupuesto y las órdenes** (migración `prod1_precios_fijos`): en cotización la orden sigue al presupuesto. Desde
  que se aprueban los precios queda fijo con qué P.U. y tolerancia se comparó (`oc_items.precio_fijado_at`, `pu_fijado`,
  `tol_fijada`; lo hace un disparador al salir de EMITIDA) y cambiar el presupuesto ya no la mueve; si vuelve a cotización (rechazo
  por precios), se suelta. En los dos casos Logística recibe un aviso en esa orden («Cambió el presupuesto de la OC N: rige para su
  cotización» o «… sus precios no cambian», con el ítem y los dos precios). Las anuladas no avisan. En el Excel exportado una línea
  así va como sobreprecio aprobado, para que sus fórmulas no la dejen en cero.
- **Tolerancia de las OS:** las nuevas no tienen (cualquier precio sobre el presupuesto es sobreprecio). Las históricas usan la
  del ítem, como el Excel (migración `prod1_tolerancia_historicos`; al recargar, `prod1_historico.sql`).
- **Buscadores de las listas** (`SearchBox`, los 10 de la app): lo borrado no vuelve. El proxy no restaura la vista guardada si el
  pedido viene de esa misma vista (`Referer`), y el campo ignora la URL de lo que él mismo mandó, que en una lista lenta llega tarde.
- **Buscador de OC / OS:** por N°, proveedor, obra o **ítem** (sin importar tildes ni mayúsculas; «cemento sol» halla «CEMENTO
  PORTLAND SOL»). El ítem es la columna `items_busqueda` de `v_ordenes`, una subconsulta que solo se calcula si el filtro la usa:
  medido por la API, pasa de 4-6 ms a 11-16 ms. No usar una función por fila: era 15 a 40 veces más lenta. Al rehacer una vista,
  repetir `with (security_invoker = true)`: `create or replace` lo quita y la vista deja de aplicar las reglas de cada rol.
- **Borrador de Nueva OC / OS:** lo avanzado (obra, ítems, proveedor, comprobante, fecha, guía, garantía) queda en el dispositivo,
  por usuario y tipo (`src/lib/borrador-orden.ts`, 14 días): al salir, retroceder o cerrar la app y volver a Nueva sigue como
  estaba. Se borra al emitir la orden o al quitar todos los ítems. **«Guardar borrador»** lo pasa a la cuenta (`orden_borradores`,
  cada uno ve los suyos, desde cualquier dispositivo) y deja empezar otra: varios a la vez, en la pestaña «Borrador» de OC / OS.
  Todavía no son órdenes: no tienen N° (se pone al emitir), no cuentan contra el saldo y no se auditan. Se borra al emitirlo.
- **Nueva OC / OS:** sin desplegables de «Ordenar por» ni de «Regular o adicional» (siempre por etapa);
  las partidas adicionales llevan la etiqueta «Adicional N».
- **Avisos** (campana; `notificar`, solo a las cuentas activas del rol):
  - Logística: cotización recibida (a la orden), rechazo de Tesorería (a la orden), adicional agregado o aprobado (a Nueva
    OC / OS), adicional pedido y rechazado (a sus solicitudes), precio del presupuesto cambiado (a cada orden con esa partida);
  - Gerencia: adicional pedido por Logística (a Adicionales, para aprobarlo);
  - Tesorería: **orden nueva por pagar** («Nueva OC N por pagar · obra», con el proveedor) y orden reenviada corregida
    (al pago); OS con precios distintos al presupuesto;
  - Contabilidad: suspensión de 4ta por aprobar (a Suspensiones), ítem pedido (a Ítems) y facturas con pagos afectadas por un
    cambio de detracción (a Por revisar);
  - quien pidió un ítem: aprobado o rechazado (a sus ítems);
  - cambio de detracción: Logística (a cada orden afectada) y Tesorería (si una orden salió de Tesorería);
  - Logística: cambió una retención de 4ta, por avisar al proveedor (a la orden);
  - suspensión de 4ta aprobada: a Tesorería (al pago, si espera una sola orden) y a Logística (al proveedor); rechazada: a
    Logística, con el motivo;
  - Jefe e Ingeniero de Operaciones: presupuesto publicado (a su seguimiento).

  La campana cuenta los sin leer sin recargar (Realtime); al abrir Avisos quedan leídos. Cada aviso sale también como
  notificación push si el teléfono la activó.

  **Cada uno elige sus avisos** (Avisos › «Elegir avisos»; migración `prod1_preferencias_avisos`, `src/lib/avisos.ts`):
  por evento, «Avisar» (campana) y «Al celular» (push, solo si avisa). Los de su rol llegan por defecto, con celular;
  el Admin y Gerencia pueden sumarse a cualquier evento de los demás (por área), que arranca apagado y, al sumarse, sin
  celular: así no se les llena el teléfono. Solo se guarda lo que cambió del defecto.
- **Cambiar el proveedor de una OS** (sugerencia de Logística; menú de la orden, `cambiar_proveedor_orden`): hasta que se le envía el
  contrato al maestro (en Cotizando o Facturar, sin contrato enviado ni firmado y sin comprobante). El link del anterior deja de
  servir; en cotización, los precios vuelven al presupuesto y la cotización queda por enviar al nuevo. El comprobante pasa al
  habitual del nuevo proveedor (recibo o factura).
- **Anular una OC u OS** (Logística o Gerencia, menú de la orden): mientras no se mandó a Tesorería (Cotizando, Facturar, Guía /
  Contrato, también tras un rechazo) y sin pagos. Su factura o recibo se anula con ella (si no está contabilizado ni cubre otras
  órdenes) y su N° se puede registrar de nuevo en la orden correcta: la unicidad de los comprobantes solo cuenta los vigentes.
- **Varias personas a la vez:** lo resuelve la base. Pagar, rechazar, enviar a Tesorería, registrar la factura, confirmar
  precios y anular bloquean la orden y revisan su estado: si dos actúan a la vez, la segunda espera y, si la orden ya
  cambió, recibe el error (un solo pago; o el pago o el rechazo; la cotización del proveedor, una vez). Las pantallas no
  se actualizan solas (salvo el detalle de una orden en Logística): lo de otro se ve al recargar o al intentar actuar.
  Las listas ordenan con un desempate único (obra y N°, o el id): lo del Excel comparte fecha y hora de carga.
- **Rendimiento:** las filas de las listas (Pagos, OC / OS) no precargan su detalle (`prefetch={false}`):
  al abrir una lista eran decenas de peticiones que en el celular competían con lo que se ve; el
  detalle se pide al tocarlo. En Pagos, la lista y los totales se consultan a la vez.
- **Por qué no se puede enviar un formulario:** junto al botón deshabilitado, «Falta: …» dice qué falta y se va quitando
  (`Faltan`, en `components/ui`). Un campo vacío no muestra un valor de ejemplo que parezca lleno (la serie del comprobante).
- **Montos y precios siempre con «S/»** (`soles()` y `solesPu()` en `src/lib/format.ts`).
- **El bloque «Presupuesto» de una orden** arranca plegado y recuerda, por pantalla, si se dejó abierto.
- **Proveedor en Nueva OC / OS, en acordeones:** cada proveedor que ya vendió trae una flecha que despliega los
  ítems elegidos con el P.U. de su última orden con precio y la fecha, o «No lo vendió», y se elige desde ahí
  («Elegir») o tocando su nombre (`detalle` de `SearchSheet`).
- **Nueva OC sugiere primero a quien ya vendió el ítem.** Ojo con la API: corta cada respuesta en 1000
  filas (`max_rows`), y un `.limit()` mayor no lo cambia; lo que pueda pasar de 1000 se trae con `todas()`
  (`src/lib/paginar.ts`). El historial de ventas se perdía así y los ítems quedaban sin proveedor.
- **Empresa y obra compartidas entre Pagos y Presupuesto:** al elegirlas en una, el navegador las guarda
  (`prod1_empresa_obra`) y las pone en la vista guardada de la otra (`prod1_vistas`); el proxy la abre
  ya con las mismas. No se hace en el proxy: ahí contarían los prefetch de Next, que piden vistas viejas.
  Si Pagos está en «Todas las obras», el presupuesto toma la empresa y conserva su obra.
- **Demos de Tesorería y Logística** (`db:demo-tesoreria` arma las dos; las dos con mano de obra):
  - «DEMO TESORERÍA Y LOGÍSTICA (MVP)»: todo como en el MVP (guía emitida por Contabilidad, entregas con
    fotos y cantidades recibidas).
  - «DEMO TESORERÍA Y LOGÍSTICA (PROD 1)»: solo lo que se llena en prod 1 (guía registrada por Logística,
    sin entregas ni fotos, sin caso «recibida»).
- El proveedor siempre completa la orden; no hay entregas incompletas.
- El ahorro en servicios se resuelve al cierre de obra; no se contempla en prod 1.
- **Datos:** el Excel de Logística es la fuente de verdad. Los **datos históricos** (del Excel, les pueden
  faltar cosas) se distinguen de los **normales** (los que se generan en prod 1) con la columna
  `historico` de órdenes, comprobantes y pagos: la pone la carga (`supabase/seed/prod1_historico.sql`) y
  todo lo que se crea en la app nace normal. Las entregas del Excel van marcadas como «Histórico» y los
  archivos simulados de las demos se registran en `datos_demo`.
  - Los históricos son **permisivos con los archivos**: una OS histórica no espera el contrato firmado ni una
    OC histórica la guía para ir a Tesorería; su comprobante o su pago sin archivo dice «Histórico · sin
    archivo» (no la imagen simulada) y su factura se puede registrar sin archivo. La orden muestra «Origen:
    Histórico (Excel)».
  - Los normales exigen el archivo de la factura al registrarla.
- **Hora de Lima:** la base trabaja en `America/Lima` (migración `prod1_zona_lima`): «hoy» es el día de
  Lima también de noche.
- **Cuenta sin perfil:** va a «Sin acceso» (antes la app la trataba como Logística).
- **Seguridad (auditoría del 05/11/2026, migración `prod1_seguridad`):**
  - Para la base solo existen los roles de prod 1: `rol_actual()` / `rol_en()` tratan a Residente y RRHH como sin perfil
    (no leen nada ni pasan ningún RPC). Contabilidad entró después (`prod1_suspension_aprobacion`). El Jefe de Operaciones no pasa
    ninguna función que escriba y de los archivos solo ve las fotos de las entregas.
  - El token del link de cotización solo lo ve Logística (`token_cotizacion_de` en `v_ordenes` / `v_por_pagar`).
    `ordenes_compra` se lee **por columnas**: una columna nueva necesita su `grant select (…)`.
  - Logística solo cambia `tipo_material` de un ítem (no su tolerancia de sobreprecio).
  - Lo que se hace con la clave secreta (Admin, Empresas, firma, huella) mira el rol vigente en la base
    (`requireSesionVigente`): un Admin desactivado pierde el panel al instante. Nadie se reactiva a sí mismo.
  - **Contraseñas fuera de Supabase Auth** (migración `prod1_credenciales`): cada una vive en `credenciales` (bcrypt),
    que solo lee el servidor; en `auth.users` queda siempre una al azar (un trigger reemplaza toda contraseña que le
    llegue a Auth). Así no sirve probar contraseñas directo contra la API de Supabase (con la clave pública, sin pasar
    por los límites de la app), ni cambiarla con un token robado (`PUT /auth/v1/user`: Auth lo acepta, pero no es la
    que vale). El servidor verifica la contraseña (`ingreso_valido`, que tarda lo mismo exista o no la cuenta) y abre
    la sesión con un enlace mágico de un solo uso, generado y canjeado ahí mismo, como la huella
    (`src/lib/sesion-servidor.ts`). Alta, restablecimiento y cambio: `fijar_contrasena` (cierra las demás sesiones).
  - **Login: intentos** (`ingreso_intentar`, migración `prod1_ingreso_atomico`; atómico: contar, verificar y registrar van
    juntos, con un bloqueo por cuenta). Intentos fallidos en 10 minutos, y espera hasta que el más viejo los cumpla
    (aun con la contraseña correcta; la cuenta regresiva en el botón):
    - **3 por IP y cuenta**: los fallos de un tercero solo lo hacen esperar a él; el dueño entra desde otra IP;
    - **10 por IP** (todas las cuentas): no deja afuera a toda una oficina por los errores de uno;
    - **20 por cuenta desde dispositivos no conocidos** (un ataque repartido en muchas IP). No frena a los
      **dispositivos conocidos**, donde la cuenta ya entró antes (cookie firmada `prod1_conocido`, httpOnly,
      `src/lib/dispositivo-conocido.ts`): nadie deja afuera al dueño sabiendo su correo; esos solo cuentan sus propios
      fallos (3). La huella tampoco pasa por estos topes.

    Sin CAPTCHA (con las contraseñas fuera de Auth no hace falta). Auth no manda correos (hook `send_email` →
    `hook_sin_correo`): ni códigos ni recuperación que se puedan pedir y adivinar; los enlaces de las sesiones los
    genera y canjea el servidor (códigos de 10 caracteres, 5 minutos).
  - «Cerrar sesión» cierra solo la de ese dispositivo. Una sesión cerrada no da nada aunque su token siga vigente.
  - `/sb` (local) no reenvía las cookies a Supabase: no las usa y, con más de 8 KB (en localhost llegan también las del MVP), su
    puerta de entrada responde «Bad request» a todo. Pide la contraseña de la demo y solo deja pasar la clave pública; sin esa contraseña no pasa ningún
    POST salvo las dos rutas públicas (`/cotizar/<token>/enviar`, `/acceso/entrar`).
  - **Túnel: dado de baja** (04/11/2026). No se vuelve a abrir: para probar en el celular, la URL de Vercel.
  - Cabeceras: sin incrustar en otro sitio, `nosniff`, `Referrer-Policy`; los XML / SVG de `/sb` en sandbox.
  - El precio de una cotización debe ser mayor que 0. Los tokens falsos ya no bloquean los links reales.
  - El CSV de la auditoría no lleva fórmulas.
  - Re-auditoría (migración `prod1_seguridad_2`): las rutas de archivos no admiten `..`, `//`, `\` ni `%` (el link
    entregaba cualquier archivo); precios de cotización solo números válidos; sin la contraseña de la demo no pasa
    ninguna server action (el envío del proveedor y la contraseña de la demo son rutas: `/cotizar/<token>/enviar`,
    `/acceso/entrar`); el contrato del link va sin la imagen de la firma; huellas solo para el servidor y desafíos
    limitados por IP; los intentos de login ya bloqueados no se registran. Ítems: auditados en todo cambio.
  - Re-auditoría contra producción (migración `prod1_seguridad_3`):
    - el bloqueo con huella, también en la base (arriba);
    - **archivos por rol y carpeta**: facturas (`comprobantes`) Logística; en `documentos`, `pagos/` Tesorería y
      `guias/`, `proveedores/` y `<obra>/<orden>/` Logística; lo demás (firmas, entregas, demos) solo el servidor;
    - el **Jefe de Operaciones** no lee lo financiero (facturas, pagos, retenciones, detracciones, contactos y personas):
      solo lo de su seguimiento;
    - **contraseñas**: con letras y números; cambiar la propia pide la actual (con un tope de 5 intentos en 10 minutos, y
      queda en la auditoría «Cambio de contraseña fallido»);
    - la cookie de sesión va solo por HTTPS en producción y `SameSite=Lax`;
    - el bundle no lleva la lista de usuarios locales ni su contraseña (`NEXT_PUBLIC_USUARIOS_LOCALES` fija al
      compilar); `/acceso` no existe sin contraseña de demo;
    - sin `TRUNCATE` / `TRIGGER` / `REFERENCES` para anon y las sesiones; el envío del proveedor no devuelve errores
      crudos de Postgres.
- **Login:** sol / luna arriba a la derecha (claro u oscuro, el mismo tema del menú).
- **Huella (passkey, WebAuthn):** cada usuario la activa por dispositivo desde su menú › Huella (ahí ve y quita
  sus dispositivos). En la app instalada (PWA) se ofrece una vez si el teléfono tiene huella o rostro. Con ella:
  - **entra sin contraseña:** el login la pide solo al abrirse (no si cerró sesión a propósito) y tiene «Entrar
    con huella»; el servidor verifica la firma y abre la sesión con un enlace mágico de un solo uso;
  - **la app se bloquea** cada vez que se abre (y al volver de otra app tras más de 1 minuto fuera) y se
    desbloquea con la huella; «Usar contraseña» cierra la sesión. Se abre apenas el teléfono acepta la huella y
    el servidor la verifica después (si la rechaza, vuelve a bloquear). Mientras carga la app recién abierta, la
    pantalla no se muestra (`BLOQUEO_SCRIPT`, `src/lib/bloqueo.ts`).
  - **el servidor y la base hacen cumplir el bloqueo** (`src/lib/bloqueo-servidor.ts`, proxy, tabla
    `sesiones_bloqueo`): la sesión abierta en un dispositivo con la huella (al activarla, al entrar con ella o con
    contraseña en ese dispositivo) queda en la base con su «desbloqueado hasta», que se renueva con los pedidos y un
    latido cada minuto mientras la app está a la vista, y vence a los 3 minutos sin actividad. Vencido:
    - el proxy no entrega ninguna pantalla: redirige a `/desbloquear` (y un pedido que no es una pantalla recibe 401);
    - la base trata a la sesión como sin perfil (`rol_actual()` / `rol_en()`): ni tablas, ni RPC, ni archivos, ni
      realtime, aunque se use su token directo contra la API.

    Desactivar JavaScript, ver el código, borrar las cookies, inventar el `Origin` (la huella se busca en el dominio
    al que llegó el pedido) o cerrar la sesión en Auth no se lo salta: las cookies firmadas (httpOnly) solo
    evitan preguntarle a la base en cada pedido. Solo el servidor desbloquea, tras verificar la huella. Desbloquear y
    cerrar sesión van por rutas (`/desbloquear/opciones`, `/desbloquear/verificar`, `/login/salir`) que funcionan con
    la pantalla bloqueada; `/desbloquear?volver=` solo vuelve a una ruta de la app (nunca a otro dominio).

  Si otra persona entra con contraseña en ese dispositivo, la huella deja de ofrecerse. Una huella quitada desde
  otro dispositivo deja de ofrecerse al fallar. Las credenciales (`huellas`, solo la clave pública) y los
  desafíos de un solo uso (`huella_desafios`, 5 min) solo los lee el servidor. Valen solo en el dominio en que se
  activaron: al cambiar de dominio, cada uno la activa de nuevo. Auditoría: «Inició sesión · con huella»,
  «Desbloqueó con huella», intentos fallidos, y cada alta o baja de una huella (`src/lib/huella.ts`).
- **Barra de navegación de Android** (atrás, inicio, tareas) en la app instalada: la pinta Chrome con el
  `theme_color` del manifiesto, que no puede seguir el tema; va oscura (con íconos blancos) en los dos temas. La
  barra de arriba sí sigue el tema (`meta theme-color`, `BarrasSistema`). Las apps ya instaladas toman el color
  cuando Chrome actualiza la app (o al reinstalarla).

### Heredado del MVP (ya implementado)

- **Detracciones:** en el MVP las marca Gerencia por obra; en prod 1 las define Contabilidad en el ítem (ver «Detracción»).
  Tesorería paga el total menos retención y detracción; la detracción solo queda registrada (en el MVP la paga Contabilidad).
- **Rechazo de Tesorería** (prod 1): Tesorería elige **qué hay que corregir** y la orden vuelve solo hasta ahí
  (antes, siempre a «Cotizando», y había que reconfirmar precios que estaban bien). El motivo es obligatorio.

  | Corregir | Vuelve a | Logística |
  |---|---|---|
  | Datos o documentos (por defecto) | «Guía / Contrato», con su factura | corrige y toca «Reenviar a Tesorería» (con «Qué se corrigió») |
  | La factura | «Facturar», con sus precios (la factura se anula) | registra la nueva: va sola a Tesorería |
  | Los precios | «Cotizando» (la factura se anula, el link se renueva) | revisa los precios y registra la factura nueva |

  Si la factura no se puede anular (tiene pagos, ya está contabilizada o cubre varias órdenes), solo se puede
  pedir corregir datos o documentos, y se dice por qué. Mientras esté por corregir, la orden dice «Rechazada»
  en la lista de Logística (en cualquier pestaña) y «Rechazada, por corregir» en su detalle, con el motivo
  arriba. Al volver, Tesorería recibe un aviso y la ve «Reenviada» en Por pagar y, en la orden, qué se
  corrigió. El historial (Logística y Tesorería) guarda cada rechazo: cuándo, quién, qué corregir, el motivo,
  las facturas anuladas y el reenvío (cuándo, quién y la nota). RPC `rechazar_documento` (con `p_correccion`) y
  `reenviar_a_tesoreria`; el reenvío lo registra `enviar_a_tesoreria`.
- **Guía:** una por orden, y arranca con «el proveedor con su unidad», que es lo más común.
- **Logística** ve plegadas todas las etapas anteriores de la orden: constancia de pago, vouchers y
  rechazos.
- Las **cuentas bancarias de proveedores** las leen Logística, Tesorería y Gerencia; Operaciones no.
- **Tesorería › Presupuesto:**
  - pestañas Material / Mano de obra / Subcontrato;
  - filtros de empresa (por logos), de obra, de varias etapas a la vez y de pago (Por pagar,
    Pagado parcial, Pagado completo, Sin pagar);
  - subtotales por etapa y el total de lo filtrado fijo abajo.

## Pendientes para producción

- **Paso a producción** (Vercel + Supabase en la nube + repo propio): ver `docs/produccion.md`. Ya quedan
  por variables de entorno los botones de acceso rápido (`NEXT_PUBLIC_USUARIOS_LOCALES`), la contraseña de
  la demo (`DEMO_ACCESO`) y la conexión directa del navegador con
  Supabase sin `/sb` (`NEXT_PUBLIC_SUPABASE_DIRECTO=1`); en local siguen como antes hasta el paso.
- **Quién firma por cada empresa:** ya se elige en Admin › Empresas (sin elegir, el gerente con la firma más
  reciente); falta que respondan si es uno por empresa. Desde el 09/11 el contrato lleva su firma pero no su nombre ni su
  DNI; los gerentes suben su firma («Mi firma») en su momento.
- **Detracciones y retenciones de 4ta:** se registran; su pago (Contabilidad) aún no está en prod 1.
- **Subido el 04/12/2026** (`prod1_suspension_aprobacion`, `prod1_retenciones_aviso`, `prod1_valorizacion` y
  `prod1_items_detraccion`, con su código y la cuenta del Jefe de Contabilidad). Se ensayó antes sobre una copia de producción; al
  aplicarlas ninguna factura se anuló ni salió ninguna orden de Tesorería, y un recibo sin pagar recuperó su retención (queda por
  avisar al proveedor). Pendiente de las personas:
  - Contabilidad: activó su cuenta y resolvió las 6 suspensiones el 04/12/2026. Falta confirmar el código de ARENA GRUESA y GRAVILLA
    (009 Arena y piedra, 10 %, puesto ese día por pedido del Admin; ya no queda ningún ítem que lleve sin código); definir la
    detracción del resto del catálogo («Sin definir», sin detracción); revisar las 2 facturas ya pagadas de «Por revisar».
  - Contabilidad: revisar las sugerencias y definir el catálogo (plantilla de Excel); ver «Mezcladas».
  - Logística: avisar la retención que volvió; las 47 suspensiones sin PDF ya no aplican hasta que se suba.
  - Por confirmar: si el Admin también aprueba suspensiones e ítems (hoy puede) y si la cuenta contable (clase 9) es obligatoria al
    aprobar un ítem (hoy lo es).
- **Subido el 04/12/2026, tarde** (`prod1_detraccion_lote` y `prod1_detraccion_conviven`): sugerencias, plantilla de Excel y órdenes
  existentes que conviven con distinta detracción. No se definió ningún ítem: las sugerencias las acepta Contabilidad.
- **Subido el 07/12/2026, tarde:** `prod1_soluflex_origen` (subido desde el ERP o ya estaba, y el motivo de lo que falta), con su carga.
- **Subido el 07/12/2026:** Contabilidad › Registro (`prod1_registro_contable`) con la primera carga de Soluflex, y el «No pagar»
  con su motivo en Tesorería.
- **Subido el 04/12/2026:** `prod1_detraccion_transporte` (mínimo de S/ 400 para las facturas solo de transporte).
- **Subido y revertido el 04/12/2026:** `prod1_pago_con_aviso` y `prod1_pago_avisa_logistica` dejaban pagar con la guía faltante, la
  suspensión de 4ta sin aprobar o la nueva retención sin avisar. **Una orden con eso pendiente no se paga:** `prod1_pago_bloqueado`
  devolvió los tres bloqueos el mismo día; en el rato que estuvo abierto no se registró ningún pago.
- **Al traer el módulo de Contabilidad completo (rama `contabilidad`):** esta migración tiene fecha posterior a las de la rama y su
  `rol_prod1` pisa el de la rama (no incluye al Asistente, que no habrá). Llamar `fn_cierre_mvp_contabilidad(false)`, quitar el
  disparador `notificaciones_sin_pantalla` y ampliar las rutas de Contabilidad en `src/lib/prod1.ts` y en la navegación. Los nombres de
  `prod1_retenciones_aviso` no chocan con los de la rama (revisado el 03/12/2026). Lo de Soluflex va en `comprobante_soluflex` porque
  la rama ya define `comprobantes.soluflex_voucher`: al traerla, pasar esos datos. La rama agrega `items.detraccion_codigo` sin
  `if not exists` (aquí ya existe): hacerlo condicional. Su `codigos_detraccion` lee la tabla `detracciones`: no borrarla.
- **Observaciones de datos:**
  - El Excel trae una OC 1000139 de Virgen del Mar que en Soluflex LO es la OC 100139 (error de tipeo); se deja como en el Excel.
    Desde el 17/11/2026 ya no mueve la numeración (ver «N° de orden»).
  - Suspensiones de 4ta cruzadas por nombre, por confirmar: dos proveedores con código interno (`ZAMANTACRED`, `ASEVENT`) y un RUC que
    está en el proveedor «PROVISIONAL DE LOGISTICA CONTOGURIZ».
  - Las OS 100494 (Mercedes A) y 100496 (Mercedes B) del Excel son ítems «RETENCION 5%» sin pagar, del 15/05/2026: por decidir si se
    pagan, porque la OS de retenciones de esas obras devolvería también ese dinero.
  - Las líneas de mano de obra a otros porcentajes del presupuesto (0.855, 0.8938, 0.665, 0.9025) son otros precios, no retención.

## Entorno (separado del MVP)

| | MVP | Prod 1 |
|---|---|---|
| Carpeta | `C:\Code\Projects\ERP\MVP\MVP-1` | `C:\Code\Projects\ERP\PROD1` |
| Supabase (`project_id`) | `erp-mvp1`, puertos 54xxx | `erp-prod1`, puertos 55xxx (API 55321, DB 55322, Studio 55323, correo 55324) |
| Next | `:3000` | `:3100` (`npm start` / `npm run dev` ya usan `-p 3100`) |
| Cookies | `sb-erp-auth-token`, `erp_*` | `sb-prod1-auth-token`, `prod1_*`. En localhost las cookies no se separan por puerto; sin esto, las sesiones de los dos chocarían. |

Los dos pueden correr a la vez.

- **Reinicio de datos:** `npx supabase db reset` (carga también `usuarios_locales.sql`, solo local), `ERP_PASS=erp12345 npm run db:demos`
  y la plantilla del export (`npm run excel:plantilla -- <ruta>`). Las pruebas leen datos de las demos al cargarse: sin ellas la
  suite dice «0 pruebas». `db:demos` (`scripts/demos-locales.sh`) cambia por un rato las funciones de rol por las del MVP, porque
  las demos usan cuentas que en prod 1 no entran, y siempre las restaura al terminar.
- **Excel nuevo:** `python -I scripts/extract_excel.py <ruta>.xlsm supabase/seed/excel.sql`, reinicio de datos y su plantilla.
- **Pruebas:** `ERP_DEMO=… ERP_PASS=erp12345 npx playwright test` contra `:3100`. La base de las pruebas es
  `supabase_db_erp-prod1`. `tests/e2e/flujo.spec.ts` recorre el flujo entero solo por las pantallas (sin seeds;
  SQL solo para comprobar y limpiar): obra, presupuesto, proveedor, OC con guía y OS con recibo por honorarios,
  link del proveedor, factura, rechazo y reenvío, pago, constancia, consulta, seguimiento y auditoría.
- **Recorrido en producción:** `npm run test:prod` (`scripts/recorrido-prod.mjs`) corre ese mismo `flujo.spec.ts` contra
  `hogarian-erp.vercel.app` y la base de la nube, con obras, proveedores e ítems «E2E» nuevos y cuentas temporales
  `e2e.<rol>@hogarian.test` (contraseña al azar, nunca las reales). Limpia aunque falle y compara las filas de todas las
  tablas con las de antes. Si se corta, `npm run test:prod -- --limpiar`. Los usuarios reales pueden ver avisos en la
  campana mientras corre (y push, si tienen el celular activado): conviene correrlo sin nadie trabajando.
- **Build:** `npm run build`. Luego hay que matar el `next start` de prod 1 (el del puerto 3100, no el del
  MVP) y comprobar que un chunk CSS o JS responda 200.
