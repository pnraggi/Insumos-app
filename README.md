# Insumos · App de pedidos

App web instalable (PWA) para los pedidos de insumos de los edificios: la carga del encargado desde el celular y las pantallas de la oficina (tablero, consolidado, histórico, cotizaciones y base de datos).

Sale del prototipo hecho como artefacto en claude.ai. **Sigue siendo un prototipo con datos de ejemplo**: los datos se guardan solo en el navegador de cada teléfono o computadora (no hay servidor todavía).

## Cómo publicarla (GitHub Pages)

1. En el repositorio: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Cada vez que se sube un cambio a `main`, se publica sola (pestaña **Actions**).
3. Queda en `https://<usuario>.github.io/<repositorio>/`.

## Cómo instalarla en el celular

- **Android (Chrome):** abrir el enlace → menú ⋮ → **Instalar app** (o "Agregar a la pantalla principal").
- **iPhone (Safari):** abrir el enlace → botón Compartir → **Agregar a inicio**.

Después de la primera apertura funciona también sin señal.

## Archivos

| Archivo | Qué es |
|---|---|
| `index.html` | La app completa (pantallas, estilos y lógica). |
| `datos.js` | Catálogo de artículos y padrón de edificios, generado desde la planilla. |
| `manifest.webmanifest`, `icons/` | Nombre, colores e íconos para instalarla. |
| `sw.js` | Permite abrirla sin conexión. Al cambiar archivos, subir `VERSION`. |
| `vendor/jszip.min.js` | Librería para generar los Excel (JSZip 3.10.1, licencia MIT). |

## Probarla en la computadora

```bash
python3 -m http.server 8000
# abrir http://localhost:8000
```

## Próximos pasos posibles

- Un servidor/base de datos compartida para que los pedidos de los encargados lleguen de verdad a la oficina.
- Ingreso con usuario por encargado y por oficina.
