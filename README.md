# Henju's · menú, pedidos y fidelización para un restaurante de comidas rápidas

**En vivo:** [henjus.com](https://henjus.com) · Hecho por [GAIA Studio](https://gaiastudio.com.co) (Santa Marta, Colombia)

> Repositorio vitrina. El código de producción es privado; aquí hay capturas, la arquitectura y
> fragmentos seleccionados, sin llaves ni datos de clientes. Las capturas del panel usan el modo demo
> con pedidos inventados.

<p>
  <img src="capturas/menu-inicio.png" width="260" alt="Inicio del menú de Henju's en el celular">
  <img src="capturas/menu-categoria.png" width="260" alt="Categoría Hamburguesas con personalización del plato">
  <img src="capturas/juegos-y-monedas.png" width="260" alt="Juegos, monedas y racha">
</p>

## El problema

Henju's es un restaurante de comidas rápidas en Santa Marta (desde 2008). Los pedidos llegan por
varios lados (la mesa, WhatsApp, el mesero) y todos tienen que terminar en el POS (Loggro). Digitar
cada pedido dos veces trae errores y demoras en hora pico, y no había una forma de premiar a los
clientes que vuelven.

## La solución

Una app web (sin descargar nada) con dos caras:

- **El menú** para el cliente: entra por el QR de su mesa, por el enlace de WhatsApp o desde Google.
- **El panel** para el dueño y los meseros: pedidos en tiempo real, mesas, menú, reportes y fidelización.

Cada pedido que pasa a cocina se manda solo a Loggro, y cada pedido pagado suma **Puntos GAIA**, una
billetera compartida entre varios negocios que también vive en Apple Wallet y Google Wallet.

## Funciones

| | |
|---|---|
| **Menú y pedidos** | 79 productos en 16 categorías, personalización del plato (quitar o agregar ingredientes con precio), promos por horario (2x1 o %), sugerencias al pedir, modo oscuro. Pedido desde la mesa (QR verificado), a domicilio o para recoger. |
| **Panel del mesero** | Mesas, pedidos con aviso por voz, tomar pedidos desde el panel, llamado a la mesa. Cada mesero entra con su PIN; el dueño controla qué ve cada uno. |
| **Envío automático a Loggro** | Al pasar un pedido a «En preparación» un disparador de Postgres llama a una Edge Function que lo crea en Loggro POS (mesa, platos, adiciones, notas y domicilio), compara el total y, si se anula, lo cancela allá. Nunca manda dos veces el mismo pedido. |
| **Puntos GAIA** | Puntos por cada compra pagada, por reseña, cumpleaños e invitar a un amigo. Si el cliente aún no tiene cuenta, los puntos quedan guardados para cuando la cree. Si el pedido se anula, se descuentan. |
| **Tarjeta en Wallet** | El cliente agrega su tarjeta GAIA a Apple Wallet o Google Wallet (vía PassNinja); el saldo se actualiza solo cada vez que gana o gasta. |
| **Seguimiento del pedido** | El cliente ve en su celular en qué va su pedido, sin preguntar al mesero. |
| **Reseñas** | Opiniones con estrellas; el dueño aprueba cuáles se publican y el cliente gana monedas por opinar. |
| **Reporte del día** | Vendido, por cobrar, ticket promedio, lo más pedido, ventas por mesero y de dónde llegan los pedidos. |
| **Extras** | 4 juegos con Top 10 semanal y monedas, «El más vendido», «Hoy te recomendamos», pagos en línea con Wompi listos para encender. |

<p>
  <img src="capturas/panel-pedidos.png" width="780" alt="Panel: pedidos de hoy (modo demo)">
  <img src="capturas/panel-reporte.png" width="780" alt="Panel: reporte de ventas (modo demo)">
</p>

## Arquitectura

```mermaid
flowchart LR
  subgraph Cliente
    M["Menú henjus.com<br/>(HTML + JS, PWA)"]
  end
  subgraph Local
    P["Panel del restaurante<br/>dueño y meseros"]
  end
  subgraph Supabase
    DB[("Postgres<br/>RLS + funciones RPC")]
    T{{"Disparadores<br/>pg_net"}}
    F1["Edge Function<br/>loggro-pedido"]
    F2["Edge Function<br/>gaia-aviso"]
    F3["Edge Functions<br/>wompi-pago / wompi-evento"]
  end
  L["Loggro POS<br/>(API PirPos)"]
  G["API Puntos GAIA<br/>gaiastudio.com.co"]
  W["PassNinja<br/>Apple / Google Wallet"]
  WO["Wompi<br/>pagos"]

  M -- "pedido, reseña, perfil" --> DB
  P -- "estados, menú, ajustes" --> DB
  DB --> T
  T -- "pasa a «En preparación»" --> F1 --> L
  T -- "queda pagado / anulado" --> F2 --> G --> W
  M -. "pago en línea" .-> F3 <--> WO
```

- **Frontend:** HTML, CSS y JavaScript sin framework, servido desde Hostinger con service worker.
- **Datos:** Supabase (Postgres). La llave pública solo puede *leer* menú, ajustes y Top 10; todo lo
  que escribe pasa por funciones RPC con sesión (cliente con PIN, mesero con PIN, dueño con clave).
- **Integraciones:** Edge Functions en Deno que leen el pedido ellas mismas (no confían en lo que les
  manden), así que llamarlas a mano no regala puntos ni duplica pedidos.
- **Despliegue:** por SSH, siempre con copia del servidor y archivo SQL para deshacer cada cambio.

## Código seleccionado

| Archivo | Qué muestra |
|---|---|
| [`codigo/disparador-loggro.sql`](codigo/disparador-loggro.sql) | Disparador de Postgres que llama a la Edge Function al cambiar el estado del pedido. |
| [`codigo/loggro-pedido-extracto.ts`](codigo/loggro-pedido-extracto.ts) | Diseño de la integración con Loggro: estados, reintentos, cuentas por mesa. |
| [`codigo/gaia-aviso.ts`](codigo/gaia-aviso.ts) | Aviso a la red de Puntos GAIA cuando un pedido queda pagado o se anula. |
| [`codigo/wompi-evento.ts`](codigo/wompi-evento.ts) | Webhook de Wompi con verificación de firma SHA-256. |

Todas las llaves se leen de los *secrets* de Supabase (`Deno.env`); ninguna está en el código.

## Resultados

- En línea desde noviembre de 2026 en [henjus.com](https://henjus.com), mejorada versión por versión
  (v14 a v29), cada una con copia de seguridad y archivo para deshacer.
- Los 131 productos y adiciones del menú quedaron emparejados con su producto en Loggro: el pedido llega
  a caja sin volver a digitarlo.
- 20 mesas con QR propio verificado.
- Los clientes acumulan puntos que sirven en todos los negocios de la red GAIA, no solo en Henju's.

## Tecnologías

`HTML/CSS/JS` · `Supabase` · `PostgreSQL` · `Edge Functions (Deno/TypeScript)` · `pg_net` ·
`Loggro POS API` · `PassNinja (Apple/Google Wallet)` · `Wompi` · `Hostinger`

---

**English summary:** Web app for Henju's, a fast-food restaurant in Santa Marta, Colombia: QR table
ordering, delivery via WhatsApp, a staff panel with live orders and daily reports, automatic order
push to the Loggro POS through Postgres triggers and Supabase Edge Functions, and a shared loyalty
wallet (GAIA Points) with Apple/Google Wallet passes via PassNinja. Live at [henjus.com](https://henjus.com).
Production code is private; this repo holds screenshots, architecture and selected snippets.
