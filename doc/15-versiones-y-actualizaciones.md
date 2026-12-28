# 15. Versiones y actualizaciones

Cada vez que un cambio llega a la rama `main` de DevPod y se despliega, la app tiene una **versión nueva**. El **front** (la app web, `apps/web`) y el **back** (el servidor, `apps/server`) llevan **cada uno su propio número**, y cada versión queda marcada con un **tag** en git. Las personas que tienen la app abierta reciben la versión nueva solas y **no pueden seguir usando la anterior**.

> **Estado de esta función:** se construyó sin poder probarla contra GitHub Actions ni contra Coolify (el workflow y la llamada de deploy están sin ejecutar), y sin ver el service worker en un navegador real. La primera vez, mira la pestaña **Actions** de GitHub y usa [la lista de comprobación](#primera-vez-lista-de-comprobación).

## Cómo se numera

| | Front (`apps/web`) | Back (`apps/server`) |
| --- | --- | --- |
| Tag | `web-v1.4.2` | `server-v1.7.0` |
| Sube cuando cambia | `apps/web/` o `packages/shared/` | `apps/server/`, `packages/shared/` o `deploy/` (la imagen del pod) |
| Los dos suben con | `package.json`, `package-lock.json` y `tsconfig.base.json` de la raíz | |

El tamaño del salto sale de los **Conventional Commits** desde el último tag de esa parte:

| Commit | Sube |
| --- | --- |
| `feat(...)` | la **minor** (1.4.2 → 1.5.0) |
| `fix`, `perf`, `refactor`, `chore`, `build`… | la **patch** (1.4.2 → 1.4.3) |
| `tipo(...)!:` o `BREAKING CHANGE:` en el cuerpo | la **major** (1.4.2 → 2.0.0) |
| `docs`, `test`, `style`, `ci` | **nada** |

Si en un push ni el front ni el back cambiaron (por ejemplo solo `docs/`), **no hay versión nueva ni tag**; el despliegue se hace igual. La primera vez, cada parte que haya cambiado empieza en `1.0.0`.

Un cambio solo del back no obliga a nadie a actualizar la pantalla: la app se reconecta sola. Un cambio del front sí.

## Qué hace el workflow

`.github/workflows/release.yml` corre en cada push a `main`:

1. Instala, y corre `typecheck`, `lint` y las pruebas. Si algo falla, **no se despliega**.
2. `node scripts/release.mjs --apply` calcula las versiones, las escribe en los `package.json` (y en `package-lock.json`), hace el commit `chore(release): web 1.4.3, server 1.7.0 [skip ci]` y crea los tags.
3. Sube ese commit y los tags a `main`, de una sola vez.
4. Le pide a Coolify desplegar `main` por API.
5. Si configuraste `APP_URL`, espera a que `/api/version` diga el commit desplegado y falla si en 15 minutos no llega.

Puedes ver lo que publicaría, sin tocar nada: `node scripts/release.mjs`.

## Qué ve la gente

Cuando la app que tienen abierta es de una versión distinta de la que se sirve (la app lo pregunta al abrirse, al volver a primer plano, al volver la red y **cada minuto**; el servidor también rechaza con un error 426 a cualquier petición de una versión vieja), aparece una pantalla **«Hay una versión nueva»** que:

- cubre todo y **no se puede cerrar**; lo de abajo queda inactivo, ni con el teclado se llega;
- **se actualiza sola a los 5 segundos**, o antes con **Actualizar ahora**;
- **conserva lo que se estaba haciendo**: los cambios sin guardar del editor de archivos y el mensaje que se estaba escribiendo vuelven después de recargar (se guardan solo 10 minutos y una sola vez);
- si la recarga no trajo la versión nueva, no recarga otra vez sola: queda el botón.

La versión que se compara es la **del front**. «Distinta» es suficiente: si vuelves a una versión anterior desde Coolify, las personas también actualizan.

## Configurar (una vez)

1. **GitHub → Settings → Secrets and variables → Actions:**
   - Secretos: `COOLIFY_URL` (por ejemplo `https://coolify.tudominio.cl`), `COOLIFY_TOKEN` (un token de Coolify con permiso `deploy`) y `COOLIFY_APP_UUID` (el UUID de la app de DevPod).
   - Variable (opcional): `APP_URL`, la dirección de DevPod (por ejemplo `https://dev.tudominio.cl`), para que el workflow compruebe el deploy.
2. **Coolify → la app de DevPod → Webhooks:** **apaga el deploy automático** (*Auto Deploy*). El workflow lo reemplaza: si queda activo, Coolify construiría el commit **antes** de que exista el commit de versión y habría dos despliegues por push.
3. **GitHub → Settings → Actions → General → Workflow permissions:** «Read and write permissions».
4. Si `main` tiene **protección de rama**, el workflow no podrá subir el commit de versión: permite que `github-actions[bot]` lo salte, o quita la regla de «solo por pull request» para ese bot.

### Primera vez: lista de comprobación

- [ ] Haz un push a `main` y mira **Actions**: los pasos «Check», «Versions and tags» y «Deploy in Coolify» terminan en verde.
- [ ] En **Tags** de GitHub aparecen `web-v1.0.0` y `server-v1.0.0` (la primera vez), y `main` tiene un commit `chore(release)`.
- [ ] En Coolify hay **un** despliegue, de ese commit.
- [ ] `https://tu-dominio/api/version` responde las versiones y el commit corto.
- [ ] Con la app abierta en otra pestaña, haz un cambio de front y empuja a `main`: en uno o dos minutos aparece «Hay una versión nueva» y se actualiza.

## Cosas que cambian en tu forma de trabajar

- **El workflow agrega un commit a `main`** después de cada release. Antes de seguir trabajando (o de empujar otra vez), trae los cambios: `git pull --rebase`. Si empujas sin hacerlo, git te dirá que `main` avanzó.
- **No cambies a mano** el `version` de los `package.json` de `apps/web` y `apps/server`: lo escribe el workflow.
- Escribe los commits como Conventional Commits: de ellos sale cuánto sube la versión. Un cambio de documentación con `docs:` no crea versión.
- **Revertir un despliegue** (el Rollback de la preview es de otros proyectos; para DevPod mismo, vuelve a desplegar un commit anterior en Coolify): la app lo nota y los navegadores se actualizan a esa versión. Los números de versión no bajan: el siguiente release sigue desde el último tag.

## Problemas

Están en [Problemas comunes](12-problemas-comunes.md#versiones-y-actualizaciones).
