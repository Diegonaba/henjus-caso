// Henju's · función «wompi-evento» (mejora 3, APAGADA hasta que Nava ponga las llaves y WOMPI_ACTIVO=1).
// Recibe los avisos de Wompi («URL de eventos» del panel de Wompi) cuando cambia una transacción, revisa su firma y anota el
// resultado en el pedido. Si el pago quedó APROBADO y el valor coincide con el del pedido, marca el pago como verificado
// (pago_ok). NO cambia el estado del pedido: Loggro, gaia-aviso y los puntos siguen igual que con cualquier otro pago.
//
// Secretos (Supabase → Edge Functions → Secrets):
//   WOMPI_ACTIVO   «1» para encenderla (si no, responde 200 y no hace nada, para que Wompi no reintente sin fin).
//   WOMPI_EVENTOS  secreto de eventos de Wompi (prod_events_… ; en pruebas test_events_…).
// Desplegar con «Verify JWT» apagado: quien llama es Wompi, y la seguridad está en la firma del evento.
// Firma (documentación de Wompi): SHA256( valores de signature.properties tomados de event.data, en ese orden,
//   + event.timestamp + WOMPI_EVENTOS ) debe ser igual a signature.checksum.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ACTIVO = (Deno.env.get("WOMPI_ACTIVO") ?? "").trim() === "1";
const EVENTOS = (Deno.env.get("WOMPI_EVENTOS") ?? "").trim();

type Obj = Record<string, any>;
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { "Content-Type": "application/json" } });
const sha256 = async (t: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, "0")).join("");
const valorEn = (o: Obj, ruta: string) => ruta.split(".").reduce((x: any, k) => (x == null ? undefined : x[k]), o);

Deno.serve(async (req) => {
  if (req.method !== "POST") return responder({ error: "metodo" }, 405);
  if (!ACTIVO) return responder({ ok: true, apagado: true });
  if (!EVENTOS) return responder({ error: "sin_configurar" }, 503);

  let ev: Obj = {};
  try { ev = await req.json(); } catch { return responder({ error: "cuerpo" }, 400); }
  const props: string[] = Array.isArray(ev?.signature?.properties) ? ev.signature.properties : [];
  const recibida = String(ev?.signature?.checksum ?? "").toLowerCase();
  if (!props.length || !recibida || ev.timestamp == null || !ev.data) return responder({ error: "firma" }, 401);
  const calculada = await sha256(props.map((pr) => String(valorEn(ev.data, pr) ?? "")).join("") + String(ev.timestamp) + EVENTOS);
  if (calculada !== recibida) return responder({ error: "firma" }, 401);

  if (ev.event !== "transaction.updated") return responder({ ok: true, ignorado: ev.event });
  const tx: Obj = ev.data?.transaction ?? {};
  const referencia = String(tx.reference ?? "");
  if (!/^HJ-[A-Za-z0-9-]{1,64}$/.test(referencia)) return responder({ ok: true, ignorado: "referencia" });

  const { data: p } = await db.from("pedidos").select("id, total, pago_ok, wompi_estado").eq("wompi_ref", referencia).maybeSingle();
  if (!p) return responder({ ok: true, ignorado: "sin_pedido" });
  const estado = String(tx.status ?? "");                       // APPROVED | DECLINED | VOIDED | ERROR | PENDING
  const cuadra = Number(tx.amount_in_cents) === Math.round(Number(p.total) || 0) * 100 && String(tx.currency ?? "COP") === "COP";
  const cambios: Obj = { wompi_estado: estado && !cuadra && estado === "APPROVED" ? "APROBADO_VALOR_DISTINTO" : estado, wompi_tx: String(tx.id ?? "").slice(0, 80), wompi_en: new Date().toISOString() };
  if (estado === "APPROVED" && cuadra) { cambios.pago_ok = true; cambios.pago = "En línea (Wompi)"; }
  // un aprobado no se pisa con un estado posterior distinto (Wompi puede reenviar eventos viejos)
  if (p.wompi_estado === "APPROVED" && estado !== "APPROVED") return responder({ ok: true, ignorado: "ya_aprobado" });
  await db.from("pedidos").update(cambios).eq("id", p.id);
  return responder({ ok: true });
});
