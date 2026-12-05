# La Lista — sistema real de turnos de karaoke (especificación)

App web para un bar de karaoke. Cada mesa tiene un QR propio; los clientes piden canciones desde el celular,
ven la lista y cuánto les falta, y pueden pagar $2.000 por puesto para adelantar (se carga a la cuenta de la mesa
cuando el DJ aprueba). El DJ maneja la lista desde su panel. Una pantalla de TV muestra quién canta y quién sigue.
Todo en español (Colombia, tono cercano, sin emojis).

## Despliegue objetivo
- **Vercel** (sin framework): archivos estáticos en la raíz del proyecto + UNA función serverless `api/k.js`.
- **Postgres** (Neon, conectado desde el panel de Vercel → Storage). URL en `process.env.DATABASE_URL` o `process.env.POSTGRES_URL`.
  Usar el paquete `pg` (node-postgres). SSL: si la URL contiene `sslmode=require` o `neon.tech`, usar `ssl:{rejectUnauthorized:false}`; si es localhost, sin SSL.
- `server.js`: servidor Node local (sin dependencias extra salvo `pg`) que sirve los estáticos y enruta `/api/k` al mismo handler. Sirve para pruebas locales y para desplegar en Render/Railway si no se usa Vercel. Puerto `process.env.PORT || 3000`.
- `package.json` con `"type":"module"`, dependencia `pg`, script `"start":"node server.js"`, `"engines":{"node":">=18"}`.
- Las tablas se crean solas en la primera petición (`CREATE TABLE IF NOT EXISTS`), sin pasos manuales de SQL.

## Estructura de archivos
```
api/k.js          handler Vercel: export default async function handler(req,res)
lib/db.js         pool pg + migración idempotente + helper tx(fn) con pg_advisory_xact_lock(424242)
lib/cola.js       lógica pura de la cola (sin DB) — exportada y con tests
lib/acciones.js   cada acción de la API
server.js         servidor local
test/cola.test.js tests de la lógica pura (node --test)
test/api.test.js  tests de integración contra Postgres local (node --test)
index.html        vista Mesa (cliente)
dj.html           panel del DJ
tv.html           pantalla de TV
qr.html           hoja imprimible de QR por mesa (solo DJ)
assets/style.css  estilos compartidos
assets/api.js     helper fetch + polling compartido
vercel.json       (solo si hace falta)
README.md         guía de despliegue paso a paso, pensada para hacerlo desde el celular
```

## Base de datos
```sql
ajustes(id int primary key default 1 check (id=1), nombre text not null default 'La Lista',
        pin_hash text, precio int not null default 2000, max_pend int not null default 5,
        bloqueadas int not null default 2, max_saltos int not null default 3,
        min_por_cancion int not null default 5, num_mesas int not null default 15,
        noche int not null default 1, version bigint not null default 1)
mesas(num int primary key, token text unique not null)          -- token: 10 chars aleatorios [a-z0-9]
canciones(id serial primary key, noche int not null, mesa int not null, titulo text not null, artista text not null default '',
          estado text not null check (estado in ('cola','cantando','cantada','quitada')),
          pos int, saltada int not null default 0, no_show int not null default 0,
          creada timestamptz not null default now(), terminada timestamptz)
adelantos(id serial primary key, noche int not null, cancion_id int not null, mesa int not null,
          desde int not null, hasta int not null, precio int not null,
          estado text not null check (estado in ('pendiente','aprobado','rechazado')),
          cobrado int not null default 0, creado timestamptz not null default now())
```
- Al migrar: insertar fila de ajustes si no existe; asegurar que existan mesas 1..num_mesas con token.
- `pos` es el índice 0-based dentro de la cola (`estado='cola'`) de la noche actual; se renumera tras cada cambio.
- Toda mutación corre en una transacción con `pg_advisory_xact_lock(424242)` y hace `version = version + 1`.

## Lógica de la cola (lib/cola.js, funciones puras sobre arrays de objetos {id, mesa, saltada, ...})
- `insertarJusto(cola, cancion)` → índice donde va. Turnos intercalados: si la mesa ya tiene k canciones en cola,
  la nueva es de "ronda" r=k+1; se inserta después del último elemento cuya ronda (su número de orden dentro de su mesa) sea ≤ r.
  ```js
  const cnt={};let at=0;const r=cola.filter(x=>x.mesa===c.mesa).length+1;
  cola.forEach((x,i)=>{cnt[x.mesa]=(cnt[x.mesa]||0)+1;if(cnt[x.mesa]<=r)at=i+1});
  cola.splice(at,0,c); return at;
  ```
- `minDestino(cola, i, bloqueadas, maxSaltos)` → índice más alto (menor número) al que puede subir la canción i:
  `let t=i; while(t-1>=bloqueadas && cola[t-1].saltada<maxSaltos) t--; return t;`
- `mover(cola, i, t)` → mueve i a t (t<i) y suma `saltada++` a cada canción que quedó saltada (las que estaban en [t, i-1]).
- `espera(i, hayCantando, minPorCancion)` = `(hayCantando?2:0) + i*minPorCancion` minutos (lo calcula el frontend también).

## API — `/api/k`
- Todas las respuestas son JSON. Éxito: `{ok:true, ...}`. Error: HTTP 400 (o 401 PIN malo, 500 interno) con `{ok:false, error:"mensaje claro en español"}`.
- GET para `estado`; POST (JSON body) para todo lo demás. Campo `a` = acción (en query para GET, en body para POST).
- Headers: `Cache-Control: no-store`.
- Validaciones: título 1–80 chars, artista 0–60 chars (trim). Token de mesa inválido → error "Este QR no es válido. Pídele al DJ uno nuevo."

### Objeto canción (público)
`{id, mesa, titulo, artista, saltada}`

### Públicas
- `GET /api/k?a=estado&m=<token opcional>&v=<version opcional>`
  - Si `v` == versión actual → `{ok:true, same:true, v}`.
  - Si no → `{ok:true, v, nombre, precio, maxPend, bloqueadas, maxSaltos, minPorCancion,
     mesa: <num o null si no hay token válido>, ahora: <canción o null>, cola:[canción...] (en orden),
     hechas:[últimas 3 cantadas, la más antigua primero], esperandoDJ:[ids de canciones de esta mesa con adelanto pendiente]}`
  - Token inválido NO es error en `estado`: devuelve `mesa:null`.
- `POST {a:'pedir', m, titulo, artista}` → valida mesa y máx `max_pend` canciones en cola por mesa
  (error: "Tu mesa ya tiene 5 canciones esperando. Cuando suene una, pueden pedir otra.").
  Inserta con `insertarJusto`. NO arranca sola: aunque no haya nadie cantando, la canción queda en cola y el DJ la llama.
  Responde `{ok:true, id, pos (1-based), duplicada:boolean}` (duplicada = mismo título normalizado — minúsculas, sin tildes, trim — ya en cola o cantando esa noche).
- `POST {a:'adelantar', m, id, hasta}` (`hasta` = índice 0-based destino) → la canción debe ser de la mesa, estar en cola,
  sin adelanto pendiente, `hasta >= minDestino` y `hasta < i`. Crea adelanto `pendiente` con `precio=(i-hasta)*ajustes.precio`. Responde `{ok:true, precio}`.
- `POST {a:'cancelar', m, id}` → la mesa saca su propia canción de la cola (estado 'quitada'); rechaza adelantos pendientes de esa canción.

### DJ (todas llevan `pin` en el body; PIN malo → 401 "PIN incorrecto"; tras un fallo esperar 800 ms antes de responder)
- `dj_login {pin}` → si no hay `pin_hash`, lo crea (PIN de 4 a 8 dígitos, error si no cumple) y responde `{ok:true, creado:true}`; si hay, verifica. Hash con `crypto.scrypt` + salt aleatorio, guardado como `salt:hash` hex. Si existe `process.env.DJ_PIN`, ese PIN siempre es válido.
- `dj_estado {pin, v}` → igual que `estado` (sin mesa) más: `reqs:[{id, cancionId, mesa, desde, hasta, precio, titulo}]` (pendientes, más antiguos primero),
  `cuentas:[{mesa, n, total}]` (adelantos aprobados de la noche, ordenado por mesa), `total`, `cantadas` (número de la noche), `numMesas`. Soporta `same:true` igual que `estado`.
- `dj_siguiente` → la canción 'cantando' pasa a 'cantada' (terminada=now()); la primera de la cola pasa a 'cantando'. Si no había cantando, solo llama la primera.
- `dj_no_aparecio` → la que está cantando: `no_show++`; si `no_show<2` vuelve a la cola en el índice `min(3, largoCola_sin_ella)` (contado después de sacar la siguiente que pasa a cantar); si no, 'quitada'. La primera de la cola pasa a 'cantando'.
- `dj_quitar {id}` → 'quitada' (de cola o cantando); rechaza sus adelantos pendientes.
- `dj_aprobar {id}` → recalcula: i = índice actual; `t=max(hasta, minDestino(i))`; si `t<i`: `mover`, `cobrado=(i-t)*precio`, estado 'aprobado'; si no se puede, 'rechazado' y error "Ya no se puede adelantar esa canción".
- `dj_rechazar {id}`.
- `dj_nueva_noche` → `noche++`; pendientes de la noche anterior → 'rechazado'. (Lo viejo se queda en la DB, filtrado por noche.)
- `dj_ajustes {nombre?, precio?, numMesas?, nuevoPin?}` → valida (nombre 1–40, precio 0–100000 múltiplo de 100, numMesas 1–60, nuevoPin 4–8 dígitos); crea tokens para mesas nuevas.
- `dj_mesas` → `{ok:true, mesas:[{num, token}]}` (1..num_mesas).
- `dj_nuevo_token {num}` → regenera el token de esa mesa (el QR viejo deja de servir).

## Frontend (diseño ya hecho: copiar el estilo de /home/user/karaoke/index.html)
Mismo look: toldo de rayas coral/crema, hojas de palma, fondo verde selva, ficha de turno amarilla,
hoja de cuaderno con letra a mano (Shrikhand / Gochi Hand / Archivo), canciones cantadas tachadas.
El nombre del local sale de `nombre` (ajustes), NO está fijo en el HTML.
Polling: `estado` cada 3 s (DJ cada 2 s) usando `v` para no redibujar si no cambió; pausar cuando `document.hidden`; reintentar en silencio si falla la red y mostrar un aviso pequeño "Sin conexión, reintentando…".
- **index.html (Mesa)**: lee `?m=token` → guarda en localStorage (`ll-mesa`) y limpia la URL con `history.replaceState`. Sin token válido: muestra la lista igual y una ficha "Escanea el QR de tu mesa para pedir canción" (formulario oculto). Con mesa: ficha con "Mesa N", tu turno #, minutos aprox., "x de 5 esperando"; formulario "¿Qué vas a cantar?"; hoja con hechas (tachadas), la que suena, y la cola; canciones propias resaltadas con botones "Adelantar" (si i>bloqueadas y minDestino<i y no está esperandoDJ) y "Sacar". Hoja inferior para adelantar con ▲▼, precio en vivo, reglas, "Pedirle al DJ". Si la mesa está cantando: "¡Al micrófono!".
- **dj.html**: pantalla de PIN (si es la primera vez: "Crea el PIN del DJ"); PIN en sessionStorage. Panel: "Ahora canta" con Buscar en YouTube (`https://www.youtube.com/results?search_query=<titulo artista karaoke>` en `<a target=_blank>`), "Terminó, siguiente", "No apareció"; pedidos de adelanto con Aprobar/No; la hoja con "quitar" por canción (confirmación de dos toques); cuentas de la noche y total; enlaces a TV y a QR; ajustes (nombre del local, precio por puesto, número de mesas, cambiar PIN); "Empezar noche nueva" con confirmación de dos toques. Errores visibles en un aviso, nunca alert().
- **tv.html**: pantalla grande: "Ahora canta" enorme, "Prepárate, mesa N: título", las próximas 6 en la hoja, y "Escanea el QR de tu mesa". Sin controles.
- **qr.html**: pide el PIN (o usa el de sessionStorage), llama `dj_mesas`, dibuja una tarjeta por mesa con su QR (librería qrcodejs desde cdnjs: `https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js`) que apunta a `location.origin + '/?m=' + token`, el nombre del local, "Mesa N" y "Escanéame para pedir tu canción". CSS de impresión: 6 por hoja A4/carta, sin el toldo ni botones. Botón "Imprimir" (window.print).
- Todo texto que venga del servidor se escapa (textContent o escape de & < > " ').
- Móvil primero; 44px mínimo en botones; inputs 16px+.
