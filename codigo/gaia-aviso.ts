// Henju's · función «gaia-aviso» (versión para el sistema de puntos GAIA nuevo, gaiastudio.com.co/api).
// Le avisa a GAIA que un pedido hecho con el perfil del cliente quedó pagado, para que sume sus Puntos GAIA.
// La llama la base de datos (disparador hj_gaia_aviso, de la v13) cuando cambia el estado de un pedido.
// Lee el pedido ella misma: no confía en lo que le manden, así que llamarla a mano no regala puntos.
//
// Secretos (Supabase → Edge Functions → Secrets). Los pone Nava; nunca van en una página:
//   GAIA_COMERCIO  identificador de Henju's en GAIA (el que sale en red.gaiastudio.com.co, p. ej. «henjus»)
//   GAIA_LLAVE     código de conexión de Henju's (GAIA-…). Se crea en red.gaiastudio.com.co → Henju's → Conexión.
//   GAIA_URL       (opcional) dirección de GAIA; si no está, usa la del sitio real.
//
// Qué se envía: el número del pedido, el valor de los platos (sin domicilio) y el celular del socio, porque
// así es como GAIA reconoce al cliente. Si el cliente aún no tiene cuenta GAIA, GAIA guarda los puntos y se
// los entrega cuando la cree con ese celular. No se envían nombres ni direcciones.
// Anulaciones (Términos v1.0, sección 4): si el pedido se anula, se le avisa a GAIA (acción pedido_anulado) y GAIA
// descuenta los puntos que generó, o borra los pendientes si el cliente aún no tenía cuenta. Queda «anulacion:hecha».
// La versión anterior (avisos firmados a la demo) queda en el historial de git.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const GAIA_URL = Deno.env.get("GAIA_URL") || "https://gaiastudio.com.co/api/index.php?a=pedido_pagado";
const COMERCIO = (Deno.env.get("GAIA_COMERCIO") ?? "").trim();
const LLAVE = (Deno.env.get("GAIA_LLAVE") ?? "").trim();

const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { "Content-Type": "application/json" } });

/** Celular colombiano de 10 números (3xxxxxxxxx), sin el 57 de adelante. Vacío si no sirve. */
function celular(t: unknown): string {
  let d = String(t ?? "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("57")) d = d.slice(2);
  return /^3\d{9}$/.test(d) ? d : "";
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return responder({ error: "metodo" }, 405);
  if (!GAIA_URL.startsWith("https://") || !COMERCIO || !LLAVE) return responder({ error: "sin_configurar" }, 503);

  let id = "";
  try { id = String((await req.json()).id ?? ""); } catch { /* cuerpo malo */ }
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return responder({ error: "id" }, 400);

  const { data: p } = await db.from("pedidos").select("id, estado, total, domicilio, socio_id, telefono, gaia_estado").eq("id", id).maybeSingle();
  if (!p || !p.socio_id) return responder({ ok: true, nada: true });

  const ya = String(p.gaia_estado ?? "");
  const compraHecha = ya.startsWith("compra:") && !ya.endsWith(":error");
  const marcar = async (cambios: Record<string, unknown>) =>
    await db.from("pedidos").update({ ...cambios, gaia_intento: new Date().toISOString() }).eq("id", p.id);

  if (p.estado === "anulado") {
    // Términos v1.0 (sección 4): si un pedido se anula o se devuelve, se descuentan los puntos que generó.
    // Solo se avisa si GAIA recibió el pedido (otorgado, pendiente o repetido). Si falla, queda «anulacion:error» y se reintenta.
    const avisado = ["compra:otorgado", "compra:pendiente", "compra:repetido"].includes(ya);
    if (!avisado && !ya.startsWith("anulacion:error")) return responder({ ok: true, nada: true });
    let a: Record<string, unknown> = {};
    let bienA = false;
    try {
      const r = await fetch(GAIA_URL.replace("a=pedido_pagado", "a=pedido_anulado"), {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-GAIA": "1" },
        body: JSON.stringify({ negocio: COMERCIO, clave: LLAVE, pedido: String(p.id) }),
        signal: AbortSignal.timeout(10000),
      });
      a = await r.json().catch(() => ({}));
      bienA = r.ok && a.ok === true;
    } catch { /* GAIA no respondió */ }
    const estadoA = bienA ? "anulacion:hecha" : "anulacion:error";
    const cambiosA: Record<string, unknown> = { gaia_estado: estadoA };
    if (bienA && Number.isFinite(Number(a.puntos))) cambiosA.gaia_puntos = 0;
    await marcar(cambiosA);
    return responder({ ok: bienA, estado: estadoA }, bienA ? 200 : 502);
  }
  if (p.estado !== "pagado" || compraHecha || ya.startsWith("anulacion:")) return responder({ ok: true, ya: true });

  // los puntos se calculan sobre los platos: sin el valor del domicilio (igual que lo que muestra el menú)
  const valor = Math.max(0, Math.round((Number(p.total) || 0) - (Number(p.domicilio) || 0)));
  if (valor < 1000) {
    await marcar({ gaia_estado: "compra:sin_puntos", gaia_puntos: 0 });
    return responder({ ok: true, estado: "compra:sin_puntos" });
  }

  // El celular del perfil (club); si no está, el del pedido.
  const { data: socio } = await db.from("club").select("telefono").eq("id", p.socio_id).maybeSingle();
  const cel = celular(socio?.telefono) || celular(p.telefono);
  if (!cel) {
    await marcar({ gaia_estado: "compra:sin_celular" });
    return responder({ ok: true, estado: "compra:sin_celular" });
  }

  let d: Record<string, unknown> = {};
  let bien = false;
  try {
    const r = await fetch(GAIA_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-GAIA": "1" },
      body: JSON.stringify({ negocio: COMERCIO, clave: LLAVE, pedido: String(p.id), valor, cliente: cel }),
      signal: AbortSignal.timeout(10000),
    });
    d = await r.json().catch(() => ({}));
    bien = r.ok && d.ok === true;
  } catch { /* GAIA no respondió */ }

  // otorgado: el cliente ya tenía cuenta · pendiente: GAIA guarda los puntos para cuando la cree · repetido: ya estaba
  const estado = !bien ? "compra:error" : d.pendiente ? "compra:pendiente" : d.repetido ? "compra:repetido" : "compra:otorgado";
  const cambios: Record<string, unknown> = { gaia_estado: estado };
  if (bien && !d.repetido && Number.isFinite(Number(d.puntos))) cambios.gaia_puntos = Math.round(Number(d.puntos));
  await marcar(cambios);
  return responder({ ok: bien, estado }, bien ? 200 : 502);
});
