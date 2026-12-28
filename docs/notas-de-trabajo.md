# Notas de trabajo

Lo que se aprendió trabajando con Claude en este repo y no está en `docs/plan.md` ni en `docs/arquitectura.md`. Sirve para seguir desde otro equipo o en una conversación nueva.

## Cómo trabajar

- Responde siempre en español; código y commits en inglés (ver `CLAUDE.md`).
- Cada pedido nuevo del usuario se agrega como fase y tareas al final de `docs/plan.md` (con «Pedido por el usuario»), y se implementa como las demás: tests, `npm run typecheck`, `npm run lint`, `npm test`, criterio «Listo», casilla marcada con su línea de notas y un commit por tarea. No hacer push: lo hace el usuario.
- Si un pedido cambia una regla de `docs/arquitectura.md`, se anota en el mismo commit y se le avisa al usuario en el informe final.
- El informe final al usuario: qué cambió y cómo se usa, qué se verificó y cómo, y qué falta probar (sobre todo lo que solo se probó con servicios simulados).

## Detalles del código que cuestan tiempo

- Después de cambiar `packages/shared` hay que compilarlo (`npm run build -w packages/shared`) para que el servidor lo vea en sus tests.
- Formato: `npx prettier --write <archivos>` antes de `npm run lint`.
- `api()` de la PWA siempre pasa `method` (`'GET'` por defecto): en los tests con `fetch` falso, se separan las peticiones con `method !== 'GET'`.
- Cada ruta nueva del servidor necesita su regla en `ROUTE_POLICIES` (`apps/server/src/auth/access.ts`); sin ella el servidor no arranca.
- Un modal que se abre dentro de un formulario usa `components/Modal.tsx` (portal) y su propio `<form>` debe hacer `event.stopPropagation()` en el submit.
- Proyecto de varios repos (F18): la carpeta del proyecto no es un repo y cada repo vive en `<slug>/<carpeta>/`. Nunca asumas que el primer repo es la raíz: usa `WorkspaceRepo.path` (`''` solo en proyectos de un repo). Un proyecto de un repo pasa al nuevo esquema al agregarle el segundo (`workspace.convert`) y los del esquema anterior al arrancar (`workspace.resume`).
- En el sandbox de Claude Code `npm install` falla al compilar `better-sqlite3`; con `npm install --ignore-scripts --cache <carpeta temporal>` basta (esa versión trae el binario). Después `git checkout package-lock.json`.
- `api()` de la PWA serializa `body` con `JSON.stringify`: pásale el objeto, no un string (un string se enviaría doble y el servidor lo vería como texto).
- Inicio de sesión con Claude (F19): el token vive en `process.env.CLAUDE_CODE_OAUTH_TOKEN` (lo escribe `claude/auth.ts`) y el runner lo lee en cada turno; para borrar una variable de `process.env` usa `Reflect.deleteProperty` (asignar `undefined` guarda el texto `"undefined"`).
- Coolify (F20): `deploy/coolifyAdmin.ts` se escribió de memoria sobre la API v4 y **no se verificó contra una instancia**. En la primera prueba real, si Coolify rechaza algún campo (responde 422 con la lista), se corrige ahí y en `test/coolifyDeploy.test.ts`. Coolify rechaza campos que no conoce, por eso el cuerpo que se envía es el mínimo.
- Cursor sin API key (F23): `cursor/login.ts` se parece a `claude/login.ts` pero sin código que pegar. El inicio de sesión y los turnos **deben** compartir `cursorHomeEnv` (los `XDG_*`); si se cambian en uno, la sesión se guarda donde el otro no mira. `fake-cursor-login.mjs` es lo que se supuso, no una captura.
- Cursor (F22): `cursorParser.ts`, `cursorRunner.ts` y el instalador de la imagen se escribieron de la documentación de `cursor-agent` **sin poder probarlos contra uno real**. En la primera prueba, comprueba en este orden: el formato de `--output-format stream-json` (eventos y nombres de herramientas), los flags `-p`, `--force`, `--resume`, `--model`, `cursor-agent status`, que los directorios XDG de `~/.cursor` sean los que usa, y el paso `INSTALL_CURSOR=1` del `Dockerfile`. El fixture `apps/server/test/fixtures/cursor-*.jsonl` es lo que se supuso, no una captura.
- Editor de archivos (F26): CodeMirror 6 vive solo en `files/CodeEditor.tsx` (carga diferida) y cada lenguaje es su propio paquete en `files/cmLanguages.ts`; si agregas uno, instálalo con `npm install -w @devpod/web` **y deja el cambio en `package-lock.json`** (el `Dockerfile` usa `npm ci`). En los tests de `FileView` el editor se simula con un `<textarea>` (`vi.mock('./files/CodeEditor.js')`); `codeEditor.test.tsx` monta el real. El guardado va por la cola del proyecto (`ProjectFiles.write`): un guardado nunca corre durante un turno. **Sin verificar:** el editor en un navegador real y con el teclado del celular.
- Barra de símbolos (F27): en los tests del editor real (`symbolBar.test.tsx`) hay que simular `HTMLElement.prototype.focus`: happy-dom dispara `selectionchange` dentro de la actualización de CodeMirror cuando el editor tiene el foco («Calls to EditorView.update are not allowed…»); en un navegador no ocurre. Sin verificar en un celular real: la posición sobre el teclado (`visualViewport`) en Android e iOS.
- Crear, mover y borrar (F28): `ProjectFiles` comparte `inSlot` entre guardar, crear, mover y borrar, y las rutas nuevas se resuelven con `placeOf` (carpeta existente más cercana, comprobada como una lectura). Cualquier operación nueva de escritura debe pasar por ahí y por `entryPath`. Las carpetas protegidas se leen de la base en cada llamada. **Sin verificar:** el flujo en un navegador real y en el celular, y los permisos de archivos en el volumen real del pod.
- Dictado (F29): `hooks/useDictation.ts` usa la Web Speech API del navegador, que no existe en Node ni en happy-dom: `dictation.test.tsx` la simula con una clase (`webkitSpeechRecognition`) y temporizadores falsos. **Sin verificar en navegador real:** el idioma, las pausas que cada navegador espera, y la PWA instalada en iOS.
- Rollback (F30): `deploy/rollback.ts` + la tabla `deploy_pins`. Una app de Coolify fijada a un commit no sigue su rama: todo camino que despliegue después (Publicar, `createPublishDeployer`) debe quitar la fijación primero. **Sin verificar contra Coolify** `PATCH /applications/{uuid}` con `git_commit_sha` ni que un deploy lo respete (primera prueba real: rollback a un commit anterior y comprobar que el deploy construye ese commit).
- Cursor atascado (F31): el runner vigila el turno (`todoStallMs`, `idleMs`, `afterResultMs`, `checkMs`). `fake-cursor-agent.mjs` tiene `TODOSTALL` (se atasca en `updateTodos`) y `HANGEND` (responde y no sale). La causa real del atasco con `updateTodos` **sigue sin conocerse**: hace falta un turno atascado con `cursor-agent` real (proceso vivo, stderr, últimos eventos).
- Base de datos del proyecto (F32): `database/service.ts` abre una conexión por operación y la cierra; el conector real (`postgres.ts`) está aparte para que las pruebas pasen una sesión falsa. **La seguridad de lectura depende de `BEGIN READ ONLY` + protocolo extendido (cursor)**: no cambies a `client.query(text)` sin valores, que usa el protocolo simple y admite varias sentencias. `pg-cursor` pide `rowMode: 'array'` para que las filas vengan como arreglos. Sin verificar: todo contra un PostgreSQL real, y la red del pod con la de Coolify.
- Escritura en la base de datos (F33): hay **dos caminos** en `database/service.ts`: lo que lee va por `session.read` (conexión con `default_transaction_read_only=on`, `BEGIN READ ONLY`) y lo que cambia datos por `session.write` (conexión sin esa opción, `BEGIN` + `COMMIT` o `ROLLBACK`), solo con `read_only = 0`, admin y `commit`. La clasificación está en `guard.ts` (`classify`) y se repite en la PWA (`files/sqlKind.ts`) solo para pedir confirmación: el servidor decide. No metas escrituras por el camino de lectura. Sin verificar contra Postgres real.
- Test inestable conocido: en `apps/web/src/components.test.tsx`, «asks again while building and follows deploy_status» falla a veces con la máquina cargada; pasa al repetirlo.

## Probar en el navegador sin servicios reales

1. `npm run build`.
2. Levantar el servidor compilado en `127.0.0.1:3999` con una base y carpetas temporales:
   `APP_PASSWORD=<clave> MASTER_KEY=<64 hex> DATABASE_PATH=<tmp>/db.sqlite PROJECTS_ROOT=<tmp>/projects WORKSPACE_ROOT=<tmp> WEB_DIST=apps/web/dist PORT=3999 HOST=127.0.0.1 node apps/server/dist/index.js`
3. Para simular GitHub, agregar `--import <archivo>.mjs` con un script que reemplaza `globalThis.fetch` para `api.github.com` y `github.com` (responder `/user`, `/user/repos?page=N`, `POST /user/repos`, `/orgs/<org>/repos` y `/repos/<owner>/<name>`), y deja pasar lo demás.
4. Recorrer la PWA con Playwright y Chromium a 390 px (celular, `isMobile`) y 1440 px, mirar las capturas y revisar que ningún token aparezca en el log del servidor.
5. Detener solo el servidor que se levantó.

## Pendiente

- Fase 24 (asistente de Coolify): falta F24-04. Sin verificar: que Coolify acepte `dockerfile_location` y `docker_compose_location` al crear la app (si no, devuelve 422 con el campo). La «Developer view» de Coolify se interpretó como el editor de texto `.env`; las variables de preview de Coolify no están.
- Fase 23 (Cursor sin API key): falta F23-03, la prueba real del inicio de sesión. Sin verificar: que `cursor-agent login` imprima el enlace y termine solo al aprobar sin navegador, que guarde la sesión en un archivo bajo `XDG_CONFIG_HOME` (dentro de `~/.cursor`) y no en el llavero, y los términos de uso de tu plan. Los pasos F23-04 (agentes y orquestaciones) y F23-05 (Spec-Driven) esperan esa prueba.
- Fase 22 (Cursor): falta F22-05, la prueba real. Sin verificar: todo el contrato con `cursor-agent`, el instalador, y el aislamiento con bubblewrap real (`cursorSandbox.test.ts` se omite en este entorno; corre en el pod y en una máquina con namespaces).
- Fase 21 (crear el repo si no existe): falta F21-03, probarlo con un token real (en tu cuenta y en una organización). Sin verificar: cuánto tarda GitHub en mostrar un repo recién creado (se reintenta 5 veces, 800 ms).
- Fase 20 (crear la app en Coolify): falta F20-04. Sin verificar: los nombres de campos de la API de Coolify (`private-github-app`, `private-deploy-key`, `/security/keys`, `/databases/<tipo>`, `internal_db_url`, `/deploy?uuid=`), los permisos que exige cada uno y que `GET /github-apps` exista en tu versión. Tampoco se probó el asistente en el navegador.
- Fase 19 (iniciar sesión con Claude desde la app): falta F19-05. Sin verificar: que el helper `claude-pty.py` quede root-owned en la imagen construida, y un inicio de sesión real de punta a punta (se probó solo hasta el enlace; el resto con un CLI falso).
- Fase 18 (repos a la misma altura): falta F18-07, convertir un proyecto real en el pod. Sin verificar con el CLI real: que Claude cargue `.claude/rules/devpod-workspace.md` y `CLAUDE.md` desde una carpeta sin git y que `--resume` siga la misma sesión tras convertir (el `cwd` no cambia, así que debería).
- Fase 6 está en espera por decisión del usuario.
- Fases 16 y 17 (tokens guardados, crear repos): falta la prueba con un token real de GitHub en el pod. Sin confirmar con GitHub: que crear repos con un token fine-grained exija «All repositories».
- Se ofreció una fase de respaldos (backups) de la base y los proyectos; el usuario no respondió. No empezarla sin su visto bueno.
