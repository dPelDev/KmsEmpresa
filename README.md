# Km Empresa — Control de Kilómetros y Repostajes

Aplicación web progresiva (**PWA**) en castellano para llevar la contabilidad diaria de kilómetros y gastos de **Diésel** y **AdBlue** de un coche de empresa.

Funciona **sin conexión**, guarda todos los datos en tu dispositivo (`localStorage`), no requiere instalar programas ni servidores de pago, y permite exportar tus resúmenes a **CSV/Excel** e **imprimir / guardar en PDF**.

## Qué incluye

- **Resumen mensual**: kilómetros totales, gasto total de diésel, gasto total de AdBlue, total combinado, coste por km, consumo estimado (`L/100 km`) y gráficos en SVG.
- **Registro diario de kilómetros**: fecha, km de salida (se autocompleta con el último km de llegada), km de llegada, cálculo automático de km diarios, aviso si hay saltos en el odómetro y nota opcional de ruta.
- **Registro de repostajes (Diésel y AdBlue)**: importe total (€), litros y precio €/L opcionales (calcula automáticamente el tercer campo si rellenas dos), odómetro y estación/nota.
- **Informes mensuales y anuales**:
  - Exportación a **CSV/Excel** (con codificación UTF-8 con BOM y separador `;` y coma decimal para Excel en español).
  - **Imprimir / Guardar PDF** con cabecera de empresa/vehículo, totales y espacio para firmas.
- **Guardado automático reforzado**: los datos se guardan al instante en `localStorage` + copia espejo en `IndexedDB` (y recuerda el último mes abierto al cerrar y volver a abrir). En Chrome/Edge de PC también puedes vincular un archivo `.json` real en *Ajustes* (por ejemplo en Documentos u OneDrive) para que se actualice solo al guardar.
- **Copia de seguridad JSON**: descarga y restaura todos tus datos en cualquier momento desde *Ajustes*.
- **Modo claro / oscuro / automático**.

## Cómo probarla en tu PC

- **Opción rápida**: abre el archivo `index.html` directamente haciendo doble clic. (Funciona todo: registros, gráficos, CSV/Excel y PDF.)
- **Opción PWA completa** (con instalación y modo sin conexión): sirve la carpeta mediante `http://localhost` (por ejemplo con la extensión *Live Server* de VS Code, `python -m http.server`, o subiéndola gratis a Netlify / GitHub Pages / Vercel).

## Cómo instalarla en el móvil (como app)

Para que tu móvil la instale como app, súbela gratis a un alojamiento HTTPS estático (por ejemplo **GitHub Pages**, **Netlify Drop** o **Vercel**) arrastrando esta carpeta:

- **Android (Chrome)**: abre la URL → menú `⋮` → *Instalar aplicación* o *Añadir a pantalla de inicio*.
- **iPhone / iPad (Safari)**: abre la URL → botón *Compartir* → *Añadir a pantalla de inicio*.

> **Consejo**: como los datos se guardan de forma local en cada dispositivo, usa **Ajustes → Descargar copia de seguridad (.json)** al cierre de cada mes para tener un respaldo o pasar los datos a otro dispositivo.
