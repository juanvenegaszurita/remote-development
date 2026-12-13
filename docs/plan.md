# Plan de trabajo

Cada tarea tiene un ID, lo que hay que hacer y cómo se comprueba que está lista. Se hacen en orden; las fases 0 a 2 son el MVP.

## Fase 0: el pod a mano

Objetivo: un contenedor en Coolify donde `claude -p` edita un repo con la suscripción y consulta Graphify.

- [x] **F0-01 Monorepo base.** npm workspaces (`apps/server`, `apps/web`, `packages/shared`), TypeScript estricto, ESLint, Prettier, Vitest. *Listo:* `npm run typecheck` y `npm test` pasan en vacío.
  - *Notas:* `apps/web` aún sin React/Vite (llegan en F1-10); Prettier ignora los `.md` y `.claude/` del kit.
- [x] **F0-02 Dockerfile del pod.** Base Debian slim con Node 22, Claude Code CLI en versión fijada, Python 3.10+, `graphifyy`, uv, `specify-cli` en versión fijada, git, openssh-client, ripgrep, jq. Usuario `dev` sin root. *Listo:* `claude --version`, `graphify --help` y `specify --help` responden dentro del contenedor.
  - *Notas:* base `node:22.24.0-trixie-slim` porque graphifyy 0.9.129 pide Python ≥ 3.11.5 (bookworm trae 3.11.2). Fijados: Claude Code 2.1.332, Spec Kit v1.5.0, graphifyy 0.9.129, uv 0.13.15. Se agregan bubblewrap y socat para el sandbox (F0-03). Spec Kit v1.5.0 usa `specify init . --integration claude` (ya no existe `--ai`) e instala skills `/speckit-specify`, `/speckit-plan`… con guion; arquitectura y F3-01 ya ajustadas.
- [x] **F0-03 Reglas del CLI.** `deploy/claude-settings.json` con permisos: permitir `Edit`, `Write`, `Bash(git status*)`, `Bash(git diff*)`, `Bash(git add*)`, `Bash(git commit*)`, `Bash(graphify *)`, tests y linters del proyecto; denegar `Bash(git push*)`, lectura fuera del proyecto y de `.env`. *Listo:* un `claude -p` que intenta `git push` aparece en `permission_denials`.
  - *Notas:* se instala como `/etc/claude-code/managed-settings.json`. Sandbox activo con `failIfUnavailable` y `enableWeakerNestedSandbox`; requiere `seccomp=unconfined` en el pod (F0-04). El sandbox niega leer `/workspace/projects`: en F0-05 y en el runner (F1-06) cada turno pasa `--settings '{"sandbox":{"filesystem":{"allowRead":["<carpeta del proyecto>"]}}}'`. Verificado en local con 2.1.332 y `--settings`: `git push` y `git -C . push` quedan en `permission_denials` y el remoto no cambia; la prueba con managed settings dentro del pod queda para F0-05.
- [x] **F0-04 docker-compose y entrypoint.** Volúmenes `/workspace` y `/home/dev/.claude`, puerto 3000, `security_opt: seccomp=unconfined` y `apparmor=unconfined`, variables del documento. El entrypoint configura git y arranca el server. *Listo:* `docker compose up` deja el contenedor sano.
  - *Notas:* el Dockerfile pasa a multi-stage con contexto en la raíz (`.dockerignore` excluye `.env*`, `.git` y `node_modules`). Para el healthcheck hay un server mínimo con `node:http` y `GET /api/health` (`apps/server/src/health.ts`), que Fastify reemplaza en F1-08. El entrypoint aborta si hay `ANTHROPIC_API_KEY`, avisa si falta `CLAUDE_CODE_OAUTH_TOKEN` y configura git sin credential helper; las migraciones se agregan en F1-01. `@devpod/shared` exporta tipos desde `src` y JS desde `dist`.
- [x] **F0-05 Prueba manual en Coolify.** Desplegar, cargar `CLAUDE_CODE_OAUTH_TOKEN` (de `claude setup-token`), clonar un repo de prueba a mano y correr `claude -p "explica este repo" --output-format stream-json --verbose`. *Listo:* respuesta correcta usando la suscripción (sin API key) y `graphify` construye el grafo.
  - *Notas:* verificado en Coolify el 13-12-2026 con `apiKeySource: none`, sandbox activo (Bash corre; los dotfiles sensibles aparecen tapados con `/dev/null`), Claude lee `graphify-out/` y `git push` queda en `permission_denials`. Hizo falta `security_opt: [seccomp=unconfined, apparmor=unconfined]` y no publicar el puerto en el host. Si el sandbox no arranca, `failIfUnavailable` no detiene el CLI: cada Bash falla con `bwrap: No permissions…` (fixture `explain-sandbox-unavailable.jsonl`); el runner (F1-06) debe detectarlo y avisar. Pendiente: capturar una corrida de edición como fixture para F1-05.

## Fase 1: proyectos y chat

Objetivo: crear proyectos con su repo y conversar con Claude desde escritorio y celular.

- [x] **F1-01 Base de datos.** SQLite con migraciones: `projects`, `credentials`, `sessions`, `messages`, `workflow_runs`, `publishes`. *Listo:* migración idempotente con test.
  - *Notas:* migraciones en `apps/server/src/db/migrations.ts` (SQL en el código, una transacción por migración, registro en `schema_migrations`). El entrypoint corre `db/migrate-cli.js` antes del server; base en `DATABASE_PATH` (por defecto `/workspace/data/devpod.sqlite`). better-sqlite3 13 se compila con node-gyp: el build stage instala python3, make y g++, que no quedan en la imagen final.
- [x] **F1-02 Vault.** `credentials/vault.ts` cifra y descifra con AES-256-GCM y `MASTER_KEY`. *Listo:* tests de ida y vuelta y de clave incorrecta.
  - *Notas:* `MASTER_KEY` son 32 bytes en base64 (`openssl rand -base64 32`) o hex. El `projectId` va como dato autenticado (AAD): un token copiado a otro proyecto no descifra. La clave vive en un campo privado `#key` y no aparece en `inspect` ni `JSON`. Falta exigir `MASTER_KEY` al arrancar: se valida en `config.ts` (F1-08).
- [x] **F1-03 Rutas seguras.** `projects/paths.ts` con slug validado y rechazo de `..`, symlinks y rutas absolutas. *Listo:* tests de casos maliciosos.
  - *Notas:* `createProjectPaths(root)` con `projectDir` y `resolveInProject`; además `slugify` para F1-04. Los symlinks se rechazan cuando su destino real sale de la carpeta del proyecto (también para archivos que aún no existen, vía el ancestro existente más cercano) o cuando la carpeta del proyecto es un symlink; un symlink que apunta dentro del mismo proyecto se acepta. No se decodifica nada (`%2e%2e` es un nombre literal).
- [ ] **F1-04 Alta de proyecto.** `POST /api/projects`: valida el token contra la API de GitHub (permiso de push), clona o hace `git init` + primer commit, instala Graphify y genera el grafo. *Listo:* un repo vacío y uno con código quedan listos.
  - *Notas:* implementado y probado con remotos git locales (uno vacío y uno con código), GitHub simulado y graphify simulado; en el pod, la API real de GitHub rechaza un token falso con `invalid_token`. Llegan Fastify, zod, `config.ts` (exige `MASTER_KEY` al arrancar) y `GET /api/projects`. **Falta la verificación real** con un repo vacío y uno con código en GitHub antes de marcar la casilla. Ojo: hasta F1-09 la API no tiene login; no desplegar en un dominio público.
- [x] **F1-05 Parser de stream-json.** `agent/parser.ts` convierte cada línea en eventos tipados (`text_delta`, `tool_use`, `permission_denied`, `turn_result`, `api_retry`). *Listo:* tests con fixtures `.jsonl` reales capturados en F0-05.
  - *Notas:* eventos en `packages/shared/src/events.ts` (zod). Además de los cinco del plan, el parser emite `session_init`, `tool_result`, `sandbox_unavailable` y `rate_limit`. `StreamParser` es por turno y nunca lanza: las líneas inválidas quedan en `warnings`. `LineBuffer` arma líneas desde trozos de stdout (probado con trozos de 7 bytes que parten caracteres UTF-8). `Write` y `api_retry` se prueban con líneas sintéticas porque aún falta capturar una corrida de edición.
- [x] **F1-06 Runner y cola.** `agent/runner.ts` hace spawn de `claude -p` con `cwd` del proyecto y entorno limpio (sin tokens de GitHub ni `ANTHROPIC_API_KEY`); `agent/queue.ts` mantiene una cola por proyecto; stop con SIGINT. *Listo:* dos proyectos en paralelo y dos mensajes seguidos en el mismo proyecto se encolan.
  - *Notas:* el mensaje va por stdin. El entorno es una lista permitida (`CLAUDE_ENV_ALLOWLIST`); `ANTHROPIC_API_KEY` queda prohibida aunque se agregue. Stop: SIGINT al grupo de procesos, luego SIGTERM (10 s) y SIGKILL (5 s más); turnos de más de 30 min se detienen; si aparece `sandbox_unavailable` el turno se corta. Probado con un `claude` falso (fixtures reales, señales, caídas) y con el CLI real 2.1.332: un mensaje que empieza con `-p --bare` llega como texto y `--resume` mantiene el contexto.
- [x] **F1-07 Sesiones.** Guardar `session_id` del primer `turn_result` y usar `--resume` en los siguientes. *Listo:* Claude recuerda el contexto entre turnos.
  - Notas: el `claude_session_id` se lee al ejecutar el turno (no al encolarlo), así un segundo mensaje encolado reanuda la conversación del primero. Si el CLI responde "No conversation found", se borra el id, se guarda un aviso `conversation_reset` y el turno se repite sin `--resume`. El historial guarda mensajes `text`, `tool` (con su resultado), `notice` y `turn_end`. Rutas: `POST/GET /api/projects/:id/sessions`, `GET /api/sessions/:id/messages`, `POST /api/sessions/:id/stop`. Los eventos en vivo (`turn_queued`, `turn_started`, `stream`, `message`, `turn_finished`) quedan listos para el WebSocket de F1-08.
- [x] **F1-08 WebSocket.** Canal por sesión con los eventos de `packages/shared`. *Listo:* el texto llega en streaming al navegador.
  - Notas: `GET /api/sessions/:id/ws` con `ws` (sin plugin de Fastify). Primer frame `snapshot` (historial + turno en curso); los eventos del CLI van en un sobre `stream` con `turnId`; `turn_finished` no lleva stderr. La PWA manda `user_message` y `stop`. Ping cada 30 s, cierre a los 4 MB de atraso y frames de más de ~600 KB rechazados. El control de acceso del upgrade queda para F1-09. Verificado con un cliente `ws` real: el texto llega mientras el CLI sigue corriendo.
- [x] **F1-09 Acceso.** Login con `APP_PASSWORD` y cookie segura, o validación de la cabecera de Cloudflare Access si hay `CF_ACCESS_AUD`. *Listo:* sin sesión, toda ruta responde 401.
  - Notas: nueva variable `CF_ACCESS_TEAM_DOMAIN` (sin ella no se puede validar el JWT de Access); el servidor no arranca sin capa de acceso y, con las dos, exige ambas. `/api/health` queda pública para el healthcheck de Docker. Tabla `auth_sessions` (migración 3) con HMAC del token. Límite global de 10 logins fallidos cada 15 min. Chequeo de `Origin` en peticiones no GET y en el WebSocket. Cuando F1-10 sirva la PWA, sus archivos estáticos y la pantalla de login deberán quedar fuera del control (no contienen datos). Verificado en el pod: sin cookie, `/api/projects`, `/api/auth/me`, rutas desconocidas y el WebSocket responden 401.
- [x] **F1-10 PWA: layouts.** `DesktopLayout` (proyectos | chat | cambios) y `MobileLayout` (lista de proyectos y pestañas Chat, Cambios, Preview). *Listo:* se ve bien a 390 px y a 1440 px.
  - Notas: Vite 8 + React 19 + Tailwind 4. Incluye la pantalla de login (o aviso de Cloudflare Access), la lista real de proyectos y los marcos de Chat, Cambios y Preview, que llenan F1-11, F1-12 y la fase 2 (Publicar y Nuevo proyecto quedan deshabilitados). El servidor sirve `apps/web/dist` (variable opcional `WEB_DIST`) y la imagen la compila. `npm run dev` levanta server (tsx, lee `.env`) y Vite con proxy de `/api` y WebSocket. Verificado con Chrome sin interfaz contra el servidor real: login, lista, pestañas, Atrás y paso entre layouts, sin desborde horizontal a 390 px ni a 1440 px.
- [x] **F1-11 PWA: proyectos.** Lista, formulario Nuevo proyecto (nombre, link de GitHub, token, UUID de Coolify, modo de flujo) y errores claros. *Listo:* alta completa desde el celular.
  - Notas: ruta `#/new` (pantalla completa en el celular, columna central en escritorio). Validación en el navegador con el mismo `createProjectInputSchema`; el servidor agrega `field` a sus errores (`apiErrorSchema`) para mostrarlos junto al campo. La rama de preview va en Opciones avanzadas. Al crear se abre el proyecto en "Clonando" y la lista se refresca cada 3 s mientras haya uno clonando; el detalle del error se ve en la lista. Verificado a 390 px en Chrome sin interfaz con el servicio real y GitHub y clonado simulados: errores locales, token rechazado, sin permiso de push, nombre repetido, alta exitosa que pasa a Listo sola y clonado fallido. Falta la prueba con GitHub real (la misma de F1-04). Pendiente de diseño: un proyecto en error ocupa su nombre y no hay cómo borrarlo ni reintentarlo (`DELETE /api/projects/:id` está en la arquitectura pero en ninguna tarea).
- [ ] **F1-12 PWA: chat.** `ChatStream` con markdown, `ToolCard` para herramientas y avisos de permiso denegado, botón Detener. *Listo:* conversación de varios turnos desde ambos dispositivos.
- [ ] **F1-13 Instalable.** Manifest, íconos y service worker. *Listo:* se instala en la pantalla de inicio del celular.

## Fase 2: diff y publicar

Objetivo: ver los cambios y subirlos al repo del proyecto para que Coolify los despliegue.

- [ ] **F2-01 Diff.** `git/diff.ts` con status, numstat y diff por archivo, incluidos archivos nuevos. Evento `diff_updated` al terminar cada turno. *Listo:* tests sobre un repo temporal.
- [ ] **F2-02 Panel de cambios.** `DiffViewer` lado a lado en escritorio y unificado en celular. *Listo:* se leen bien diffs de 500 líneas en el celular.
- [ ] **F2-03 Descartar.** `POST /api/projects/:id/discard` con confirmación en la interfaz. *Listo:* el working tree vuelve a limpio.
- [ ] **F2-04 Publicar.** Commit con mensaje sugerido por Claude y editable, push a la rama de preview con `GIT_ASKPASS` y el token del proyecto. *Listo:* el commit aparece en GitHub y el token no aparece en logs.
- [ ] **F2-05 Estado del deploy.** `deploy/coolify.ts` consulta el último deploy de la app del proyecto; evento `deploy_status` y link a la preview. *Listo:* la PWA muestra building, running o failed.
- [ ] **F2-06 Prueba de punta a punta.** Pedir un cambio desde el celular, revisarlo, publicarlo y abrir la preview. *Listo:* funciona sin tocar el computador.

## Fase 3: Spec-Driven

- [ ] **F3-01** `specify init --here --force --non-interactive --integration claude --script sh` al elegir el modo Spec-Driven, con versión fijada; comprobar que crea `.claude/skills/speckit-*`.
- [ ] **F3-02** `workflows/engine.ts`: máquina de estados por feature (fase actual, aprobar, repetir) en `workflow_runs`.
- [ ] **F3-03** `devpod.workflow.json` por proyecto con las fases y sus comandos; valores por defecto para Spec Kit.
- [ ] **F3-04** Rutas de `/api/workflows/*` del documento de arquitectura.
- [ ] **F3-05** `PhaseStepper` y `SpecViewer` en la PWA, con Aprobar y Pedir cambios.
- [ ] **F3-06** Implementación tarea por tarea con un commit por tarea.

## Fase 4: comodidad

- [ ] Historial de publicaciones, rebuild de Graphify tras publicar, notificaciones push al terminar un turno, flujos propios con comandos de `.claude/commands/`, aviso de vencimiento del token OAuth.

## Fase 5: aislamiento y equipo

- [ ] Un contenedor por proyecto, PR automático de la rama de la feature a `main`, una preview por feature.
