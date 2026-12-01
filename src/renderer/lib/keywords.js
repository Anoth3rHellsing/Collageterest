// Extracción de temas a partir de títulos y descripciones de los pines.

const STOPWORDS = new Set(
  `a al algo algunas algunos ante antes como con contra cual cuando de del desde donde dos el ella ellas ellos en entre era es esa ese eso esta este esto estos fue ha hay la las le les lo los mas más me mi mis muy no nos o otra otro para pero por porque que qué se sea ser si sí sin sobre su sus también te tu tus un una uno unos y ya yo
  the a an and or of for in on at to from by with without is are was were be been this that these those it its as into your you our we my me i not no so if than then but about over under more most new best top how what why when where which who free via amp & | - — – · • · x vs
  pin pins pinterest idea ideas inspiration inspiración inspo board tablero image images imagen imágenes photo foto design diseño designs diseños follow click see more saved here www com http https html jpg png`
    .split(/\s+/)
    .filter(Boolean)
);

/** Taxonomía de patrones UX/UI. Cada entrada: id, etiqueta y expresiones que la activan. */
export const UI_PATTERNS = [
  { id: 'dashboard', label: 'Dashboard / analítica', group: 'Tipo de producto', re: /dashboards?|analytics|anal[ií]tica|admin panel|panel de control|kpi|saas/i },
  { id: 'mobile', label: 'App móvil', group: 'Plataforma', re: /\b(mobile|m[oó]vil|ios|android|iphone|app ui|app design|smartphone)\b/i },
  { id: 'web', label: 'Web / landing page', group: 'Plataforma', re: /landing|website|web ?design|homepage|home page|p[aá]gina web|hero section|web ui/i },
  { id: 'ecommerce', label: 'E-commerce', group: 'Tipo de producto', re: /e-?commerce|shop|tienda|checkout|cart|carrito|product page|ficha de producto/i },
  { id: 'onboarding', label: 'Onboarding', group: 'Flujo', re: /onboarding|welcome screen|walkthrough|bienvenida/i },
  { id: 'auth', label: 'Login / registro', group: 'Flujo', re: /\b(login|log in|sign ?in|sign ?up|register|registro|auth)\b/i },
  { id: 'forms', label: 'Formularios', group: 'Componentes', re: /\bforms?\b|formulario|input field|inputs/i },
  { id: 'navigation', label: 'Navegación', group: 'Componentes', re: /navigation|navbar|nav bar|men[uú]|sidebar|tab bar|navegaci[oó]n/i },
  { id: 'cards', label: 'Cards', group: 'Componentes', re: /\bcards?\b|tarjetas?/i },
  { id: 'dataviz', label: 'Visualización de datos', group: 'Componentes', re: /charts?|graphs?|data ?vi[sz]|infograph|gr[aá]ficos?/i },
  { id: 'icons', label: 'Iconografía', group: 'Componentes', re: /\bicons?\b|iconograf|iconos?/i },
  { id: 'typography', label: 'Tipografía', group: 'Fundamentos', re: /typograph|tipograf|fonts?|lettering|typeface|fuentes?/i },
  { id: 'color', label: 'Paletas de color', group: 'Fundamentos', re: /palette|paleta|color scheme|colou?r combination|esquema de color/i },
  { id: 'designsystem', label: 'Design system', group: 'Fundamentos', re: /design system|ui kit|style ?guide|gu[ií]a de estilo|components library|tokens/i },
  { id: 'darkmode', label: 'Dark mode', group: 'Estilo visual', re: /dark ?mode|dark ui|dark theme|modo oscuro|tema oscuro/i },
  { id: 'minimal', label: 'Minimalismo', group: 'Estilo visual', re: /minimal|minimalis|clean|simple|limpio/i },
  { id: 'glass', label: 'Glassmorphism', group: 'Estilo visual', re: /glass ?morph|frosted|glass ui|cristal/i },
  { id: 'neumorph', label: 'Neumorphism', group: 'Estilo visual', re: /neu ?morph|soft ui/i },
  { id: 'brutalism', label: 'Brutalismo', group: 'Estilo visual', re: /brutal/i },
  { id: 'bento', label: 'Bento grid', group: 'Estilo visual', re: /bento/i },
  { id: 'gradient', label: 'Degradados', group: 'Estilo visual', re: /gradient|degradad/i },
  { id: '3d', label: '3D', group: 'Estilo visual', re: /\b3d\b|three ?d|render|blender|isometric|isom[eé]tric/i },
  { id: 'illustration', label: 'Ilustración', group: 'Estilo visual', re: /illustrat|ilustraci/i },
  { id: 'retro', label: 'Retro / Y2K', group: 'Estilo visual', re: /retro|vintage|y2k|90s|80s|nostalg/i },
  { id: 'motion', label: 'Motion / microinteracciones', group: 'Interacción', re: /animation|animaci[oó]n|motion|micro-?interaction|microinteracci|lottie|gif/i },
  { id: 'accessibility', label: 'Accesibilidad', group: 'Interacción', re: /accessib|accesib|a11y|wcag|contrast/i },
  { id: 'branding', label: 'Branding / identidad', group: 'Marca', re: /brand|branding|logo|identidad|identity|marca/i },
  { id: 'packaging', label: 'Packaging', group: 'Marca', re: /packag|empaque|envase/i },
  { id: 'photography', label: 'Fotografía', group: 'Marca', re: /photograph|fotograf/i },
  { id: 'saas', label: 'SaaS / B2B', group: 'Tipo de producto', re: /\bsaas\b|b2b|crm|fintech|banking|banca/i },
  { id: 'wellness', label: 'Salud / bienestar', group: 'Tipo de producto', re: /health|salud|fitness|wellness|meditat|bienestar/i },
];

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}#+\s-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[-#]+|[-#]+$/g, ''))
    .filter((t) => t.length > 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/** Palabras y bigramas más frecuentes (contados una vez por pin). */
export function topKeywords(texts, limit = 15) {
  const counts = new Map();
  for (const text of texts) {
    const toks = tokenize(text);
    const seen = new Set();
    toks.forEach((t, i) => {
      seen.add(t);
      if (i < toks.length - 1) seen.add(`${t} ${toks[i + 1]}`);
    });
    seen.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
  }
  const entries = [...counts.entries()].filter(([t, c]) => c >= 2 || (texts.length < 6 && c >= 1 && !t.includes(' ')));
  // un bigrama que aparece tanto como su unigrama lo sustituye
  const result = entries
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .filter(([t, c], _i, arr) => {
      if (t.includes(' ')) return c >= 2;
      return !arr.some(([t2, c2]) => t2.includes(' ') && t2.split(' ').includes(t) && c2 >= c);
    });
  return result.slice(0, limit).map(([term, count]) => ({ term, count }));
}

/** Detecta patrones UX/UI y devuelve su frecuencia (número de pines que los mencionan). */
export function detectPatterns(texts) {
  const res = UI_PATTERNS.map((p) => ({ ...p, count: texts.filter((t) => p.re.test(t || '')).length }));
  return res
    .filter((p) => p.count > 0)
    .sort((a, b) => b.count - a.count)
    .map(({ id, label, group, count }) => ({ id, label, group, count, share: texts.length ? count / texts.length : 0 }));
}
