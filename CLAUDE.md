# DevPod: estación de desarrollo con Claude desde el celular

App web (PWA, escritorio y celular) que controla Claude Code CLI dentro de un pod en Coolify. Cada proyecto tiene su repo de GitHub, su carpeta, su conversación y su app de preview. El diseño completo está en `docs/arquitectura.md` y el plan de trabajo en `docs/plan.md`: léelos antes de proponer cambios de estructura.

## Stack

- Monorepo con npm workspaces: `apps/server`, `apps/web`, `packages/shared`.
- Backend: Node 22, TypeScript estricto, Fastify, `ws`, better-sqlite3, zod.
- Frontend: React + Vite + Tailwind, diff2html, PWA con service worker.
- Pod: Dockerfile en `deploy/` con Claude Code CLI, Python 3.11.5+ y `graphifyy`, git, ripgrep, jq, uv, `specify-cli`, bubblewrap y socat. Versiones fijadas en `deploy/Dockerfile`.

## Reglas de diseño que no se negocian

- El backend lanza el CLI oficial: `claude -p --resume <session_id> --output-format stream-json --verbose --include-partial-messages --permission-mode acceptEdits --settings <allowRead del proyecto>`, con `cwd` = carpeta del proyecto y el mensaje por stdin (así un mensaje que empieza con `-` no se toma como flag). El entorno del proceso se arma con una lista permitida (`agent/runner.ts`).
- Autenticación con la suscripción por `CLAUDE_CODE_OAUTH_TOKEN`. Nunca usar `--bare` (no lee ese token ni carga skills) y nunca definir `ANTHROPIC_API_KEY` en el pod (en `-p` reemplaza a la suscripción).
- No usar el Agent SDK con login de claude.ai: el sistema es de uso personal y corre el CLI.
- Claude es el proveedor por omisión y el único que usan Spec-Driven, las orquestaciones, los agentes y los conectores. Cursor (`cursor-agent`) es un proveedor adicional solo para el chat de una conversación: corre dentro de bubblewrap, con un entorno de lista permitida que **nunca** incluye el token de Claude ni ningún secreto del pod (ver «Varios proveedores de IA» en `docs/arquitectura.md`).
- Todo lleva `projectId`. `projects/paths.ts` resuelve rutas solo dentro de `/workspace/projects/<slug>` y rechaza cualquier otra.
- Una cola de turnos por proyecto: un turno a la vez en el mismo proyecto; proyectos distintos en paralelo.
- Los tokens de GitHub se guardan cifrados (AES-256-GCM con `MASTER_KEY`) y solo se pasan a git durante clone, fetch y push vía `GIT_ASKPASS` (en el entorno de ese proceso git, nunca en la URL ni en `.git/config`). Nunca van al entorno del proceso `claude`, a logs ni al frontend.
- Claude no hace `git push`: lo bloquean las reglas del pod; solo el endpoint Publicar empuja.
- El diff sale de `git` (status, diff, numstat), no del stream del chat.
- Los eventos del stream se tipan en `packages/shared` y se validan con zod en ambos lados.

## Convenciones

- Código, nombres de archivos y commits en inglés; textos de la interfaz en español.
- Commits con Conventional Commits (`feat:`, `fix:`, `chore:`...), uno por tarea de `docs/plan.md`, citando su ID (por ejemplo `feat(server): runner de claude -p [F1-03]`).
- Sin `any` salvo en el borde del parser, con comentario.
- Tests con Vitest para `parser`, `paths`, `vault`, `queue` y `git`. Mocks del CLI con archivos `.jsonl` de ejemplo en `apps/server/test/fixtures/`.
- Mobile-first en la PWA; `lg:` activa el diseño de 3 columnas.

## Comandos

- `npm install` en la raíz.
- `npm run dev` levanta server y web.
- `npm test`, `npm run lint`, `npm run typecheck`.
- `docker compose up --build` prueba el pod en local (`docker-compose.override.yml` publica el puerto solo en `127.0.0.1:3000`; Coolify no lo usa).

## Cómo trabajar en este repo

- Lee también `docs/notas-de-trabajo.md`: forma de trabajar, detalles que cuestan tiempo, cómo probar en el navegador y lo pendiente. Actualízalo cuando aprendas algo así.
- Toma las tareas de `docs/plan.md` en orden. Al terminar una, marca su casilla y deja una línea de notas si cambió algo del diseño.
- Si una decisión contradice `docs/arquitectura.md`, detente y pregunta antes de implementarla; si se aprueba, actualiza el documento en el mismo commit.
- Cada push a `main` dispara `.github/workflows/release.yml` (F36-F38): sube la versión del front (`apps/web`) y/o del back (`apps/server`) según los commits, crea los tags `web-vX.Y.Z` y `server-vX.Y.Z` y pide el deploy a Coolify. Agrega a `main` un commit `chore(release)`: haz `git pull --rebase` antes de seguir. No edites a mano el `version` de esos `package.json`. Cuánto sube lo decide el tipo del commit (`feat` = minor, `fix` y demás = patch, `!` = major; `docs`, `test`, `style` y `ci` no suben nada): elígelo con ese criterio. Detalle en `doc/15-versiones-y-actualizaciones.md`.
- Antes de usar un flag nuevo del CLI de Claude Code o un comando de Spec Kit, verifica que existe en la versión instalada (`claude --help`, `specify --help`).
