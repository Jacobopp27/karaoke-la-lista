# La Lista · Karaoke

Turnos de karaoke por QR. Cada mesa escanea su QR, pide canciones, ve la lista y cuánto le falta, y puede pagar
por adelantar su canción (se carga a la cuenta de la mesa cuando el DJ aprueba). El DJ maneja todo desde su panel
y el TV muestra quién canta y quién sigue.

| Página | Para quién | Dirección |
|---|---|---|
| Mesa | Clientes (llegan por el QR) | `/` |
| Panel del DJ | DJ (con PIN) | `/dj` |
| Pantalla | TV del local | `/tv` |
| QR de mesas | DJ, para imprimir | `/qr` |

## Reglas
- Máximo 5 canciones esperando por mesa.
- Las mesas se turnan: aunque una mesa pida 5, no suenan todas seguidas si hay otras mesas esperando.
- Adelantar cuesta $2.000 por cada puesto que se salta (el precio se cambia en Ajustes).
- Las 2 próximas canciones no se pueden saltar, y a una canción no la pueden saltar más de 3 veces.
- Si la mesa no aparece, su canción baja 3 puestos; la segunda vez se borra.
- "Empezar noche nueva" limpia la lista y las cuentas (lo viejo queda guardado en la base de datos).

## Ponerlo en línea (se puede hacer todo desde el celular)

1. **Vercel:** entra a [vercel.com](https://vercel.com) con tu cuenta de GitHub → **Add New… → Project** →
   importa `karaoke-la-lista` → **Deploy**. No hay que configurar nada.
2. **Base de datos:** dentro del proyecto en Vercel → pestaña **Storage** → **Create Database** → **Neon (Postgres)**
   → plan gratis → **Connect** al proyecto (deja marcados todos los entornos). Esto crea la variable `DATABASE_URL`.
3. **Volver a desplegar:** pestaña **Deployments** → en el último, menú **⋯** → **Redeploy**.
   (Las variables nuevas solo se aplican en un despliegue nuevo.)
4. **Crear el PIN del DJ:** abre `https://TU-PROYECTO.vercel.app/dj` y escribe un PIN de 4 a 8 números.
   El primer PIN que se escriba queda como PIN del DJ, así que hazlo apenas despliegues.
5. **Ajustes:** en el panel del DJ pon el nombre del local, el precio por puesto y el número de mesas.
6. **QR:** desde el panel entra a **QR de mesas** → **Imprimir**. Cada QR solo sirve para su mesa.
   Si uno se pierde o alguien lo fotografía, toca **Nuevo QR** en esa mesa y el viejo deja de servir.
7. **TV:** abre `https://TU-PROYECTO.vercel.app/tv` en el navegador del TV y toca **Pantalla completa**.

Opcional: en Vercel → Settings → Environment Variables puedes crear `DJ_PIN` como PIN de respaldo
(siempre funciona, aunque se olvide el otro).

## Para programadores
- Sin framework: HTML/CSS/JS estáticos + una función serverless (`api/k.js`) + Postgres (`pg`).
- Las tablas se crean solas en la primera petición.
- Local: `DATABASE_URL=postgres://... npm run dev` → http://localhost:3000
- Pruebas: `DATABASE_URL=postgres://... npm test` (32 pruebas: lógica de la cola y API completa).
- Especificación completa en `SPEC.md`.
