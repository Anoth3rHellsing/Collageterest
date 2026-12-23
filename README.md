# Collageterest

App de escritorio (Windows y macOS) para convertir tableros de Pinterest en collages listos para presentar, pensada para el research de UX/UI. Analiza las referencias y te da recomendaciones automáticas de maqueta, formato, color y curación.

## Qué hace

- **Carga tableros de Pinterest** pegando la URL (también secciones y enlaces `pin.it`). Puedes combinar varios tableros e importar tus propias capturas arrastrándolas a la ventana.
- **Trabaja por tramos de pines**: escribe `50-120` y se carga solo del pin 50 al 120, en el orden del tablero. Con ‹ › pasas al tramo anterior o siguiente del mismo tamaño, y los pines que falten se cargan solos. Cada tramo recuerda sus descartes y su colocación a mano, y el nombre del archivo exportado incluye el tramo. También valen `1-20, 45` y `80-` (hasta el final).
- **Exporta el tablero entero por tramos**: en *Exportar → Tablero por tramos* eliges cuántos pines van en cada collage y se guardan todos en una carpeta (`Mi tablero 001-040.png`, `041-080`…), cargando los pines que falten. En «A mano» se respeta la colocación de los tramos que ya hayas visto así; los demás se componen solos. Nunca sobrescribe archivos y al terminar tu collage queda como estaba.
- **Formatos de salida**: A5–A1, Carta y Tabloide (a 72/150/300 ppp), slides 16:9 y 4:3, QHD, 4K, frames de Figma (desktop, laptop, tablet, mobile), tablero FigJam/Miro, Dribbble, Behance, Instagram, Story, Pin, LinkedIn y X. También tamaño personalizado en px, mm, cm o pulgadas.
- **8 maquetas**: Auto, Cuadrícula, Masonry, Filas justificadas, Mosaico con destacado, Bento, Moodboard y **A mano**.
- **Edición a mano con el ratón** (modo «A mano»; se activa al arrastrar cualquier imagen o al elegir esa maqueta):
  - arrastrar para mover, con imán a bordes y centros (<kbd>Alt</kbd> lo desactiva); la imagen arrastrada pasa al frente;
  - esquinas para escalar y círculo superior para girar (<kbd>Mayús</kbd>: pasos de 15°);
  - **recortar** con doble clic: arrastras la imagen dentro del marco, la rueda acerca o aleja y los tiradores recortan cada lado;
  - **quitar fondo con IA** en cualquier foto (personas, muebles, vehículos, productos…). Se ejecuta en tu equipo, sin conexión y sin enviar imágenes a ningún sitio. Con «Conservar» ajustas lo ceñido que queda el recorte. Para gráficos sobre fondo uniforme también está el método «Fondo liso», con tolerancia. El marco se ajusta a la silueta y la sombra sigue la forma;
  - **quitar el fondo a todas** las imágenes del collage de una vez, desde la Biblioteca, con progreso y cancelación;
  - voltear, traer al frente (<kbd>]</kbd>), enviar atrás (<kbd>[</kbd>), restablecer y quitar (<kbd>Supr</kbd>), también desde el clic derecho;
  - mover con las flechas (<kbd>Mayús</kbd>: 10 px), arrastrar miniaturas de la Biblioteca al lienzo y «Recolocar todo» partiendo de cualquier maqueta;
  - deshacer y rehacer (<kbd>Ctrl/Cmd+Z</kbd>, <kbd>Ctrl/Cmd+Mayús+Z</kbd>). La composición se guarda en el proyecto `.collage`. Puedes ajustar columnas, separación, márgenes, esquinas, marco polaroid, sombra, recorte o encaje, fondo, título, pies de foto, numeración, créditos y la tira de paleta.
- **Análisis automático** de cada imagen: paleta (k-means en espacio Lab), luminosidad, saturación, contraste, temperatura, espacio en blanco, densidad visual y hash perceptual.
- **Recomendaciones aplicables con un clic**:
  - maqueta y orientación según las proporciones de las imágenes;
  - formato demasiado pequeño o grande para el número de referencias;
  - duplicados, imágenes con poca resolución para el DPI elegido y outliers cromáticos;
  - ordenar por tono o por luminosidad, y un fondo armonizado con la paleta;
  - insights de research: tendencia dark, composiciones aireadas o densas, patrones UX/UI detectados en los títulos (dashboard, onboarding, mobile, e-commerce, glassmorphism, bento…), huecos en el benchmark y dirección visual poco definida.
- **Sistema de color propuesto**: paleta global, armonía cromática, roles (fondo, superficie, texto, primario, acento), pares accesibles WCAG y una sugerencia de tipografía.
- **Exportación**: PNG, JPG, WebP y PDF (con el tamaño físico de página), a 0,5×, 1× o 2×. También informe HTML o Markdown con el collage, los insights y los enlaces a cada pin, design tokens (JSON W3C y variables CSS) y copia al portapapeles para pegar en Figma o Miro.
- **Proyectos `.collage`** para guardar el trabajo y retomarlo. Las imágenes se guardan en caché local.

## Descargar los instaladores

Cada push a GitHub lanza el workflow **Build** (`.github/workflows/build.yml`), que:

1. ejecuta los tests y un smoke test de la app Electron;
2. genera en Windows `Collageterest-Setup-<versión>.exe` (instalador) y en macOS `Collageterest-<versión>-mac.dmg` (universal: Intel y Apple Silicon), y prueba cada app ya empaquetada.

**Releases:** en cada push a la rama principal, si todavía no está publicada la release `v<versión de package.json>`, el workflow sube los dos instaladores a un borrador y lo publica cuando están ambos. Para publicar una versión nueva, sube el número de `version` en `package.json`. También se puede lanzar a mano desde *Actions → Build → Run workflow* o empujando un tag `v*`.

## Actualizaciones

La app busca versiones nuevas al abrirse y cada 4 horas en las [releases](https://github.com/Anoth3rHellsing/Collageterest/releases) de este repositorio. Si hay una, aparece un botón verde arriba: no descarga nada hasta que lo pulsas. También puedes buscarla en *Ayuda → Buscar actualizaciones…*

- **Windows:** descarga, instala y reabre la app sola. Si no reinicias en el momento, se instala al cerrarla.
- **macOS:** descarga el `.dmg` y lo abre; el último paso (arrastrar la app a Aplicaciones y reemplazarla) es manual, porque la actualización automática de macOS exige una firma de Apple Developer.

En ambos casos se comprueba el SHA-512 de la descarga y se pregunta antes si hay cambios sin guardar. En cada compilación, la CI prueba una actualización real (`scripts/update-test.mjs`).

> **macOS:** la app no está firmada con un certificado de Apple Developer ni notarizada. La primera vez ábrela con clic derecho → *Abrir*. Si macOS dice que está dañada, ejecuta `xattr -cr /Applications/Collageterest.app`.
>
> **Windows:** SmartScreen puede avisar porque el ejecutable no está firmado: *Más información → Ejecutar de todas formas*.

## Desarrollo

Requisitos: Node.js 20 o superior.

```bash
npm install
npm start          # abre la app
npm run dev        # con DevTools
npm test           # tests unitarios (maquetas, color, recomendaciones, Pinterest, PDF)
npm run smoke      # arranca Electron, prueba análisis, maquetas y exportación, y se cierra
```

Para generar los instaladores en tu equipo:

```bash
npm run dist:win   # .exe (NSIS + portable); desde macOS/Linux necesita Wine
npm run dist:mac   # .dmg + .zip; solo funciona en macOS
```

## Cómo se obtienen los pines

| Modo | Qué carga | Requisitos |
|---|---|---|
| **Auto** | Intenta *Tablero completo* y, si falla, usa el RSS | — |
| **Tablero completo** | Todos los pines de un tablero o sección pública (hasta el límite que fijes) | Tablero público. Usa los endpoints web de Pinterest, que no están documentados y pueden cambiar. |
| **RSS** | Los ~25–50 pines más recientes | Tablero público. Es el modo más estable. |
| **API oficial** | Tus tableros, incluidos los privados | Un token de acceso de [developers.pinterest.com](https://developers.pinterest.com/apps/) con `boards:read` y `pins:read`. El token se guarda cifrado con el llavero del sistema. |

Usa el contenido de Pinterest para research interno y respeta los derechos de autor de las imágenes. El informe exportado incluye el enlace a cada pin para dar crédito a la fuente.

## Estructura

```
src/main/main.cjs        Proceso principal: ventana, menú, IPC, descargas con caché, protocolo app://
src/main/preload.cjs     API segura expuesta al renderer (contextIsolation + sandbox)
src/main/updater.cjs     Actualizaciones desde las releases de GitHub
src/main/pinterest.cjs   Lectura de tableros (web pública, RSS, API v5)
src/renderer/app.js      Interfaz, estado e historial
src/renderer/editor.js   Edición con el ratón sobre el lienzo
src/renderer/lib/        Lógica pura y testeable:
  formats.js             formatos, unidades y DPI
  layouts.js             algoritmos de maquetación
  freeform.js            geometría del modo «A mano» (escalar girado, recorte, imán)
  cutout.js              quitar fondo: aplicar la máscara de la IA y método de fondo liso
  segment.js             IA para separar objeto y fondo (segment-worker.js la ejecuta aparte)
  ranges.js              tramos de pines («50-120»)
  news.js                novedades de cada versión (se enseñan al actualizar)
  color.js               color (Lab, WCAG, k-means, dHash, armonías)
  keywords.js            palabras clave y taxonomía de patrones UX/UI
  recommend.js           motor de recomendaciones
  render.js              dibujo del collage en canvas
  exporters.js           PDF, informes y design tokens
models/                  modelo de IA (IS-Net, Apache-2.0) y su procedencia
test/                    tests con node:test
```
