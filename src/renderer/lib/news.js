// Novedades que se enseñan al actualizar. La primera entrada es siempre la versión de package.json (lo comprueba un test).
export const NEWS = [
  {
    version: '1.3.1',
    items: [
      ['Exporta el tablero entero por tramos', 'En Exportar, elige cuántos pines van en cada collage y se guardan todos en una carpeta, numerados en el orden del tablero.'],
      ['Quita el fondo a todas a la vez', 'En la Biblioteca, la IA recorta todas las imágenes del collage. Puedes cancelar cuando quieras y se deshace de una vez.'],
      ['Novedades al actualizar', 'Esta ventana. Vuelve a verla en Ayuda → Novedades de esta versión.'],
      ['Corregido', 'En «A mano», al pasar a un tramo que comparte pines con otro, las imágenes nuevas ya no se amontonan en el centro.'],
    ],
  },
  {
    version: '1.3.0',
    items: [['Actualizaciones automáticas', 'La app avisa sola cuando hay una versión nueva.']],
  },
];

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

/**
 * Entradas que enseñar al abrir. previous: última versión que se abrió (null si no consta).
 * returning: la app ya se había usado (la 1.3.0 y anteriores no guardaban su versión).
 */
export function newsSince(current, previous, returning, news = NEWS) {
  if (previous === current || (!previous && !returning)) return [];
  return news.filter((n) => !newer(n.version, current) && (previous ? newer(n.version, previous) : n.version === current));
}
