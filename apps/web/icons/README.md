Fuentes de los íconos de la PWA. Los PNG de `public/icons/` se generan desde aquí (render con Chrome sin interfaz):

- `icon.svg` → `icon-192.png`, `icon-512.png` (purpose `any`, esquinas redondeadas y fondo transparente).
- `icon-full.svg` → `maskable-512.png` (purpose `maskable`) y `apple-touch-icon.png` (180 px, sin transparencia; iOS redondea las esquinas).
