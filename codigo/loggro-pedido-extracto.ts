// Henju's · función «loggro-pedido»: manda a Loggro cada pedido de henjus.com cuando pasa a «En preparación», y lo
// cancela en Loggro si después se anula en el panel.
//
// La llama la base de datos con {id}: disparador hj_loggro_pedido (v26b) cuando cambia el estado de un pedido, y
// hj_loggro_pedido_nuevo (v26d) cuando un pedido NACE en «preparacion» (los que toma el mesero en el panel).
// Orígenes: «cliente» (QR de la mesa), «domicilio» (WhatsApp) y «mesero» (panel; ahí «p» es el precio de una unidad y,
// sin mesa, es para llevar → PARA LLEVAR 1). Cada plato se busca primero por id y op del renglón y, si no, por nombre.
// Lee el pedido ella misma: no confía en lo que le manden. Llamarla a mano con el id de un pedido solo repite lo que
// el disparador ya habría hecho, y nunca manda dos veces el mismo pedido.
//
// Qué hace con un pedido en «preparacion»:
//   1. Lo «toma» en la base (loggro_estado pasa a «enviando» solo si estaba vacío o en error sin nada creado en Loggro).
//   2. Busca la mesa y cada plato y adición en loggro_mapa. Si falta algo (por ejemplo la mesa), no manda nada y deja
//      loggro_estado = «error» con el motivo en loggro_detalle.
//   3. Cuenta (grupo de Loggro): solo se une a una cuenta abierta si esa cuenta la abrió henjus.com para la MISMA mesa
//      (está en loggro_grupo de otro pedido nuestro), hace menos de 4 horas, y en Loggro sigue con pedidos en «Espera».
//      Si no, abre una cuenta nueva. Domicilios y para recoger: siempre cuenta nueva.
//   4. POST /orders con los platos, sus adiciones (productsExtra) y notas. Domicilio: un renglón «Domicilio» con el valor
//      del domicilio de ese pedido como unit_price (producto de precio variable).
//   5. Compara el total que devuelve Loggro con el del pedido. Si no cuadra: loggro_estado = «error» (los renglones
//      creados quedan guardados en loggro_ids para poder cancelarlos).
// Qué hace con un pedido «anulado»: si se mandó a Loggro, cancela cada renglón con PUT /orders (registro completo,
// status «Cancelada»). Los renglones ya facturados (409) no se tocan y se reportan.
//
// Estados (columna pedidos.loggro_estado): null · enviando · enviado · error · cancelando · cancelado · cancelado_parcial
// · no_enviado (se anuló antes de mandarlo). El detalle va en loggro_detalle; lo enviado y lo recibido, en loggro_envio.
//
// API (developer.loggro.com): POST /login · GET /orders?tableId|group&status=Espera · POST /orders (crearpedidos)
// · GET /orders/{id} (consultarpedidoporid) · PUT /orders (actualizarpedido: cancelar).
// Secretos: LOGGRO_USUARIO, LOGGRO_CLAVE y (opcional) LOGGRO_URL, los mismos de loggro-catalogo y loggro-ajustes.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const API = (Deno.env.get("LOGGRO_URL") || "https://api.pirpos.com").replace(/\/$/, "");
const USUARIO = (Deno.env.get("LOGGRO_USUARIO") ?? "").trim();
const CLAVE = Deno.env.get("LOGGRO_CLAVE") ?? "";
const HORAS_CUENTA = 4;          // una cuenta de henjus.com se reutiliza solo si se abrió hace menos de esto
const TRABADO_MIN = 3;           // «enviando» por más de esto = la llamada anterior se cortó: se revisa y se reintenta

type Obj = Record<string, any>;
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { "Content-Type": "application/json" } });
const idDe = (v: unknown): string => (v && typeof v === "object" ? String((v as Obj)._id ?? "") : String(v ?? ""));
const junta = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ");
const clave = (t: unknown) => junta(t).toLowerCase();

let TOKEN = "";
async function loggro(metodo: string, ruta: string, cuerpo?: unknown): Promise<{ ok: boolean; estado: number; datos: any }> {
  const r = await fetch(API + ruta, {
    method: metodo,
    headers: { "Content-Type": "application/json", ...(TOKEN ? { Authorization: "Bearer " + TOKEN } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(25000),
  });
  const datos = await r.json().catch(() => null);
  return { ok: r.ok, estado: r.status, datos };
}
async function entrar() {
  const s = await loggro("POST", "/login", { email: USUARIO, password: CLAVE });
  TOKEN = String(s.datos?.tokenCurrent ?? "");
  if (!TOKEN) throw new Error("Loggro no devolvió la sesión (" + s.estado + ")");
}
/** Id nuevo de 24 caracteres (como los de Loggro) para abrir una cuenta. */
function grupoNuevo() {
  const t = Math.floor(Date.now() / 1000).toString(16).padStart(8, "0");
  return t + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** «$5.000» → 5000 */
const pesos = (t: string) => { const m = t.match(/\$\s*([\d.]+)/); return m ? Number(m[1].replace(/\./g, "")) : NaN; };
/** Cuántos renglones en «Espera» tiene una cuenta en Loggro. */
async function enEspera(grupo: string): Promise<number> {
  const r = await loggro("GET", `/orders?pagination=true&limit=1&status=Espera&group=${encodeURIComponent(grupo)}`);
  return r.ok ? Number(r.datos?.count ?? 0) : -1;
}
/** Los renglones que Loggro tiene en una cuenta (cualquier estado), para no crear dos veces. */
async function renglonesDe(grupo: string): Promise<Obj[]> {
  const r = await loggro("GET", `/orders?pagination=true&limit=200&group=${encodeURIComponent(grupo)}`);
  return r.ok && Array.isArray(r.datos?.data) ? r.datos.data : [];
}

// … (sigue: armar() traduce el pedido al formato de Loggro, enviar() lo crea y compara el total, cancelar() lo anula)
