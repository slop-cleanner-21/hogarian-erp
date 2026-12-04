-- Lo que antes impedía registrar un pago pasa a ser un aviso (decisión de José Luis): que no se pueda registrar no significa que
-- no se pague. Tesorería ve la guía que falta, la suspensión de 4ta sin aprobar o la nueva retención sin avisar, y decide.
-- La revisión de una detracción que cambió sigue igual: esa orden sale de Tesorería.
drop trigger pago_aplicaciones_exige_guia on public.pago_aplicaciones;
drop trigger pago_aplicaciones_espera_suspension on public.pago_aplicaciones;
drop trigger pago_aplicaciones_espera_aviso on public.pago_aplicaciones;
drop function public.fn_pago_exige_guia();
drop function public.fn_pago_espera_suspension();
drop function public.fn_pago_espera_aviso_retencion();
