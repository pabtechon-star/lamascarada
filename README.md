# Vampiro: La Mascarada — Ficha Digital de Coterie

Aplicación web interactiva en español que digitaliza las **seis páginas completas** de la ficha oficial de Coterie de *Vampiro: La Mascarada*, conservando la estética editorial gótica (papel gris envejecido, salpicaduras rojas carmesí, tipografía serif, títulos en bordó oscuro, divisores ornamentales góticos, indicadores de 5 círculos y marcos fotográficos con marcas de imprenta).

## Estructura del proyecto

```
├── index.html               # Estructura semántica de las 6 páginas, barra de navegación, modales y lightbox
├── css/
│   ├── styles.css           # Diseño editorial gótico responsivo (escritorio, tablet y móvil)
│   └── print.css            # Estilos exactos A4 para impresión y exportación a PDF (6 páginas)
├── js/
│   ├── config.js            # Lectura segura de SUPABASE_URL y SUPABASE_ANON_KEY desde variables de entorno
│   ├── env.js               # Generado automáticamente desde .env (ignorado por Git)
│   ├── sheet-schema.js      # Esquema normalizado de la ficha, validación y clonación
│   ├── local-store.js       # Persistencia local de respaldo con IndexedDB
│   ├── supabase-client.js   # Integración Supabase: Auth, PostgreSQL, Storage y Realtime
│   ├── ui-components.js     # Círculos de nivel (0–5), marcos de imagen, lightbox, toasts y confirmación
│   └── app.js               # Controlador principal, autoguardado, multi-coterie, exportación e importación JSON
├── scripts/
│   ├── dev-server.js        # Servidor local sin dependencias que inyecta /js/env.js desde .env
│   └── generate-env.js      # Genera js/env.js desde .env o process.env para despliegue
├── .env.example             # Plantilla de variables de entorno (sin credenciales reales)
├── .gitignore               # Excluye .env y js/env.js del repositorio
├── package.json             # Scripts npm run dev y npm run build (sin dependencias)
├── assets/
│   ├── cover-art.svg        # Ilustración artística vectorial de portada
│   └── header-splatter.svg  # Textura de salpicaduras rojas para cabeceras (páginas 2–6)
└── supabase/
    ├── schema.sql                             # Esquema base completo (tablas, RLS, Storage, Realtime)
    └── migrations/
        └── 002_collaborative_coteries.sql     # Migración segura: integrantes (máx. 6), invitaciones con hash y RPCs atómicos
```

## Páginas incluidas (fieles al PDF)

1. **Portada**: composición artística gótica, logotipo *Vampiro: La Mascarada*, título *Coterie* en trazo rojo manuscrito, Ankh, divisor ornamental, insignias editoriales y botón para entrar a la ficha.
2. **Coterie y Dominio**: `Nombre`, `Tipo`, `Objetivo(s)` y los tres dominios independientes (`Chasse`, `Lien` y `Portillon`) con nivel 0–5 y descripción.
3. **Ventajas, Defectos, Trasfondos y Otros Rasgos**: dos columnas con 5 líneas cada una (`Ventajas` y `Defectos`, niveles 0–5 y `Detalles`), cuadrícula 3×3 de **9 Trasfondos** con nivel 0–5 y líneas de detalle, y área amplia para `Otros Rasgos`.
4. **Fotos de Dominio**: distribución fiel al PDF de **8 espacios fotográficos** (`3 + 3 + 2`: dos filas de 3 fotos y una fila inferior de 2 fotos panorámicas) con subida, vista previa, reemplazo, eliminación, ampliación (lightbox) y líneas de descripción.
5. **Vástagos**: 5 bloques numerados (`1` a `5`) con marco de retrato, campos (`Nombre`, `Clan`, `Apodo`, `Título`, `Generación`, `Jugador`) y `Opinión sobre los demás` (`X → Y:`).
6. **Notas**: hoja amplia en blanco de escritura libre con autoguardado.

> **Nota sobre la página 4 (Fotos de Dominio):** en el PDF original la página 4 contiene **8 espacios** distribuidos en **3 + 3 + 2**, por lo que se reprodujo esa distribución exacta del documento en lugar de una cuadrícula de 2×3.

## Configuración de Supabase mediante `.env`

La conexión con Supabase se realiza **exclusivamente de forma interna** mediante variables de entorno. El usuario final no introduce credenciales en la interfaz.

1. Crea un proyecto en [Supabase](https://supabase.com/).
2. Abre **SQL Editor** en tu proyecto y ejecuta todo el contenido de [`supabase/schema.sql`](supabase/schema.sql). Esto creará:
   - Tablas: `profiles`, `coteries`, `domains`, `advantages`, `flaws`, `backgrounds`, `kindred`, `kindred_opinions`, `domain_photos`, `notes`.
   - Triggers de `updated_at` y creación automática de perfil al registrarse.
   - Políticas **Row Level Security (RLS)** en todas las tablas privadas.
   - Bucket privado de Storage `coterie-media` con políticas RLS por usuario.
   - Publicación de **Supabase Realtime** para sincronización en vivo.
3. Copia [`.env.example`](.env.example) como `.env` y completa las dos variables públicas:
   ```env
   SUPABASE_URL=https://tu-proyecto.supabase.co
   SUPABASE_ANON_KEY=tu_clave_publica_anon_o_publishable
   ```
   - Utiliza **únicamente** la clave pública (`anon` / `publishable`). Nunca uses ni expongas `service_role` ni `sb_secret_`.
   - El archivo `.env` y el generado `js/env.js` están incluidos en `.gitignore` para no subirse a Git.
4. En **desarrollo local**, inicia el servidor incluido (sin dependencias externas):
   ```bash
   npm run dev
   ```
   El servidor sirve `/js/env.js` dinámicamente leyendo `.env` (bloquea el acceso directo a `.env`, `scripts/` y `supabase/`).
5. En **producción** (Netlify, Vercel, Cloudflare Pages, GitHub Pages), define `SUPABASE_URL` y `SUPABASE_ANON_KEY` en las variables de entorno del proveedor y ejecuta como comando de compilación:
   ```bash
   npm run build
   ```
   Esto genera `js/env.js` con las dos variables públicas (y falla de inmediato si detecta una clave `service_role`).

## Respaldo local (IndexedDB)

Si faltan variables de entorno o falla la conexión con Supabase, la aplicación muestra un mensaje de error técnico comprensible (sin exponer credenciales) y conserva el guardado local en **IndexedDB** del navegador para no perder información.

## Despliegue

El proyecto es 100 % estático (HTML5, CSS3, JavaScript), listo para desplegarse sin compilación en **GitHub Pages**, **Netlify**, **Vercel** o **Cloudflare Pages**.
