-- =====================================================================================
-- Henju's · v26b · Loggro paso 2: mandar los pedidos de henjus.com a Loggro · 1 dic 2026
-- Requisitos: v26a (loggro_mapa con 131 de 131 empatados) y la función «loggro-pedido» desplegada
--   (sin verificación de JWT, igual que gaia-aviso: la llama la base y ella misma lee el pedido).
-- Qué hace:
--   1. Agrega a «pedidos» las columnas del envío a Loggro (no cambia ninguna columna que ya exista).
--   2. Crea el disparador «hj_loggro_pedido»: cuando un pedido pasa a «preparacion» (En preparación) o a «anulado»,
--      llama a la función con el número del pedido. La función decide si manda, cancela o no hace nada.
-- No toca el sistema de puntos (gaia-aviso y su disparador siguen igual) ni la billetera.
-- OJO: desde que corras esto, cada pedido que pase a «En preparación» se manda a Loggro. Córrelo con el local cerrado
-- y haz primero la prueba de Henjus_supabase_v26c_loggro_prueba.sql.
-- Para apagarlo sin borrar nada:  alter table pedidos disable trigger hj_loggro_pedido;
-- Para deshacer todo: al final de este archivo.
-- =====================================================================================
create extension if not exists pg_net;

alter table pedidos add column if not exists loggro_estado  text;         -- enviando | enviado | error | cancelando | cancelado | cancelado_parcial | no_enviado
alter table pedidos add column if not exists loggro_detalle text;         -- el motivo del error o el resumen
alter table pedidos add column if not exists loggro_grupo   text;         -- la cuenta (group) de Loggro donde quedó
alter table pedidos add column if not exists loggro_ids     jsonb;        -- los _id de los renglones creados en Loggro
alter table pedidos add column if not exists loggro_envio   jsonb;        -- lo enviado y lo que respondió Loggro (y la cancelación)
alter table pedidos add column if not exists loggro_intento timestamptz;  -- último intento
alter table pedidos add column if not exists loggro_enviado timestamptz;  -- cuándo quedó en Loggro (para unir cuentas de < 4 h)
create index if not exists pedidos_loggro_mesa_idx on pedidos (mesa, loggro_enviado desc) where loggro_estado = 'enviado';

create or replace function hj_loggro_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado is distinct from old.estado and new.estado in ('preparacion', 'anulado') then
    perform net.http_post(
      url := 'https://<proyecto>.supabase.co/functions/v1/loggro-pedido',
      body := jsonb_build_object('id', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 60000);
  end if;
  return new;
end $$;
revoke all on function hj_loggro_pedido() from public, anon, authenticated;

drop trigger if exists hj_loggro_pedido on pedidos;
create trigger hj_loggro_pedido after update of estado on pedidos
  for each row execute function hj_loggro_pedido();

-- Ver los últimos envíos (solo lee)
