# Insumos · App de pedidos

App web instalable (PWA) para los pedidos de insumos de los edificios. Una sola app con ingreso por DNI y clave:

- **Encargado:** carga y confirma el pedido de su edificio (también sin señal: se guarda en el teléfono y se envía cuando vuelve).
- **Administración:** tablero, consolidado, histórico, cotizaciones, base de datos (productos, edificios, encargados, usuarios y claves) y registro de cambios. También puede hacer el pedido de la oficina.

Los datos viven en **Supabase** (base de datos + ingreso). La app se publica en **GitHub Pages**.

## Puesta en marcha de la base (una sola vez)

1. Supabase → **SQL Editor** → pegar y correr `sql/01-esquema.sql` (tablas, reglas de acceso y registro de cambios).
2. Pegar y correr el archivo **privado** de datos iniciales (edificios, productos, período y personas). No está en el repositorio porque tiene DNI y teléfonos.
3. Supabase → Authentication → Sign In / Providers: **desactivar "Allow new users to sign up"** (los usuarios los crea la oficina desde la app) y dejar **"Confirm email" desactivado**.

La clave inicial de cada persona son los últimos 4 números de su DNI. Cada uno la puede cambiar desde la app; la oficina la puede restablecer.

## Seguridad

- `config.js` tiene la dirección del proyecto y la clave *publishable*, que es pública por diseño. La seguridad la ponen las reglas (RLS) de `sql/01-esquema.sql`: cada encargado ve y edita solo el pedido de su edificio; DNI y teléfonos solo los ve la Administración.
- Nunca poner en el repositorio la clave *secret/service_role*, la contraseña de la base ni planillas con datos personales (`.gitignore` bloquea `.xlsx` y `.csv`).

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | Estructura y estilos. |
| `inicio.js` | Ingreso y carga de datos desde Supabase. |
| `app.js` | Pantallas y lógica. |
| `config.js` | Conexión a Supabase. |
| `sql/01-esquema.sql` | Esquema de la base, reglas de acceso, registro y funciones de usuarios. |
| `sw.js`, `manifest.webmanifest`, `icons/` | Instalación en el teléfono y uso sin conexión. Al cambiar archivos, subir `VERSION` en `sw.js`. |
| `vendor/` | Librerías: Supabase JS 2.119.2 y JSZip 3.10.1 (MIT). |

## Pendiente (etapa 2)

- Histórico con los pedidos reales de períodos cerrados (hoy muestra datos de ejemplo).
- Cotizaciones, decisiones sobre pedidos especiales y "pedido efectuado" guardados en la base (hoy quedan en la computadora de quien los carga).
- Alta y cierre de períodos desde la app.

## Probarla en la computadora

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```
