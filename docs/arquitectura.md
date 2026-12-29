# Arquitectura: estación de desarrollo con Claude desde el celular

Versión del 12 de diciembre de 2026.

## Objetivo

Un pod en Coolify ejecuta Claude Code sobre los repos de tus proyectos y una app web propia (PWA) lo controla desde el celular: chat, diff de cambios y botón para publicar a una rama de preview que Coolify despliega.

- **Sin API key:** el CLI oficial de Claude Code se autentica con la suscripción (token OAuth de `claude setup-token`), que un admin puede obtener desde la propia app (sección «Iniciar sesión con Claude desde la app») o pegar como secreto de Coolify.
- **Varios proveedores de IA:** Claude es el proveedor de siempre y el que usa todo por omisión; Cursor se suma como un segundo proveedor para el chat de una conversación (sección «Varios proveedores de IA»).
- **Sin Remote Control:** el backend lanza `claude -p` con salida `stream-json` y retoma la conversación con `--resume`.
- **Código local:** el repo, el grafo de Graphify (`graphify-out/`) y la ejecución viven en el servidor. El chat y el contexto que Claude lee viajan a Anthropic.
- **Uso personal:** una sola persona (tú) usa el sistema con su propia cuenta.

## Proyectos independientes

Cada proyecto tiene su carpeta, sus repos de GitHub (uno principal y, si quieres, otros como el front y el backend), sus tokens y su conversación; nada se comparte entre proyectos salvo el pod y tu login de Claude.

| Qué tiene cada proyecto | Dónde vive |
| --- | --- |
| Link del repo de GitHub (HTTPS) | Base de datos, tabla `projects` |
| Token de GitHub con permiso de escritura en ese repo (pegado para él o copiado de uno guardado) | Base de datos, cifrado con una clave maestra del pod |
| Código clonado, `CLAUDE.md`, `.claude/` y `graphify-out/` | `/workspace/projects/<slug>/` |
| Sesiones de chat y su `session_id` de Claude | Base de datos, ligadas al proyecto |
| Rama de preview y app de Coolify | Configuración del proyecto (UUID de la app) |
| Cola de turnos | Una por proyecto: dos proyectos pueden trabajar a la vez |

**Crear un proyecto desde la interfaz:**

1. Pulsas Nuevo proyecto, ingresas el nombre, eliges un token guardado y el repo de su lista, o lo creas en GitHub desde ahí mismo (o pegas un token y el link).
2. El backend valida el token contra la API de GitHub y verifica permiso de push (si el repo no existe y la persona pidió crearlo, lo crea primero: ver «Repos que no existen todavía»): la API confirma que el repo existe y que el usuario puede escribir, y una consulta a `info/refs?service=git-receive-pack` confirma que el token mismo tiene Contents de escritura (en tokens fine-grained la API informa el permiso del usuario, no el del token).
3. Clona el repo con el token vía `GIT_ASKPASS` (un repo vacío también se clona); si no tiene commits, crea un `README.md` y el primer commit en `main`.
4. Instala Graphify en el proyecto (`graphify install --project --platform claude`), lo commitea como `chore: set up Graphify for Claude Code` para que el diff parta limpio, excluye `graphify-out/` en `.git/info/exclude` y construye el primer grafo (`graphify update .`).

`POST /api/projects` responde 202 con el proyecto en estado `creating`; el clonado sigue en segundo plano y termina en `ready` o en `error` con el detalle en `status_detail`.
5. Opcional: indicas el UUID de la app de Coolify que despliega su rama `preview`.

**Subir el código:** el botón Publicar empuja al repo de ese proyecto con su propio token, que se pasa a git solo durante clone, fetch y push (`GIT_ASKPASS`, en el entorno de ese proceso git). Claude nunca ve el token ni puede empujar por su cuenta.

**Traer de GitHub:** si alguien sube commits a la rama de preview fuera del pod, Publicar se niega (solo fast-forward) y **Traer de GitHub (pull)**, en el menú Git de Cambios, los trae. Como en Publicar, la parte de red nunca corre en la carpeta del proyecto: un repo bare temporal hace el fetch desde la URL guardada en la base con el token por `GIT_ASKPASS`, la carpeta recibe los objetos de ese repo sin token y el servidor fija `origin/<rama>` al commit que trajo (comprobado). Si aquí no hay nada que falte en GitHub y no hay cambios sin commit, el servidor avanza la carpeta (fast-forward) y el diff parte de ese commit. Si los dos lados tienen commits, abre una conversación "Traer cambios de GitHub" donde Claude hace `git merge origin/<rama>` y resuelve los conflictos; el sandbox no sale a GitHub, así que Claude nunca hace `pull` ni `fetch`. Al terminar ese turno, si el commit de GitHub quedó en `HEAD`, el diff parte de él (lo fija el servidor con el commit que trajo, nunca con un ref que Claude pueda mover) y Publicar vuelve a ser fast-forward.

**Menú Git (F42):** la pestaña Cambios tiene un menú con los comandos de git, para cualquiera con acceso al proyecto (como Publicar). Actúa sobre un repo a la vez (el que se elige arriba) y todo corre en la cola del proyecto (409 mientras hay un turno): **Rama** (cambiar, crear, borrar), **Sincronizar** (actualizar ramas, traer con merge o rebase, subir normal o forzado) e **Historia** (rebase sobre otra rama, guardar cambios aparte y recuperarlos, deshacer el último commit). Las operaciones de red siguen el patrón de Publicar y Traer: un repo bare temporal habla con GitHub con el token por `GIT_ASKPASS` y la carpeta intercambia objetos con él sin token; el servidor fija `origin/<rama>` al commit comprobado. Las locales (cambiar de rama, rebase, stash, reset) las corre el servidor con el git endurecido de `openProjectGit` y piden una carpeta quieta (sin cambios pendientes ni un rebase o merge a medias). **Subir forzado** usa `--force-with-lease` contra el commit que esta carpeta leyó por última vez: si alguien subió algo después, o la rama nunca se leyó aquí, no se pisa (`push_stale`). Traer con **rebase** pone los commits locales encima de los de GitHub en el servidor; solo los conflictos van a una conversación nueva ("Rebase con conflictos") donde resuelve el proveedor que la persona eligió (Claude por omisión, o Cursor: es un chat, que es lo único que Cursor hace). `base_commit` solo se mueve con hechos de la rama de preview (traerla, rebasar sobre ella, subirla): cambiar de rama no lo toca, así que Cambios sigue midiendo contra lo último publicado.

**Varias conversaciones por proyecto:** cada proyecto puede tener varios chats, cada uno con su propia sesión de Claude (`--resume` con su id), y en la cabecera del chat se cambia de uno a otro, se crea, se renombra o se borra. Todos trabajan sobre la misma carpeta y comparten la cola del proyecto: si dos piden algo a la vez, el segundo turno espera al primero.

**Agentes globales:** en la pantalla Agentes se definen agentes (nombre, cuándo usarlo, instrucciones, herramientas y modelo) que sirven en todos los proyectos. Se guardan en la tabla `agents` y cada turno los recibe con `--agents <archivo>` (formato de subagentes de Claude Code, en un archivo temporal del turno con permisos 600 que se borra al terminar): Claude les delega con su herramienta `Agent` cuando la descripción encaja o cuando se lo pides. Las herramientas de un agente solo restringen: las reglas del pod y el sandbox se aplican igual. El nombre no cambia después de crearlo porque las orquestaciones lo usan.

**Orquestación con Mermaid:** una orquestación es un `flowchart` de Mermaid cuyos nodos son agentes globales: `id[agente: instrucción]`, `id[agente]` o el nombre del agente como id; las flechas (`-->`, `-->|texto|`, `a --> b & c`) marcan el orden. El parser está en `packages/shared` (el servidor y la PWA validan igual): cada nodo debe nombrar un agente que exista, no puede haber ciclos y son de 1 a 20 nodos. Al correrla en un proyecto, el servidor abre una conversación «Orquestación: <nombre>» y ejecuta un nodo por turno en orden topológico (empates por orden de aparición), cada uno como su agente (`--agent`) en una sesión nueva de Claude, porque con `--resume` el CLI conserva el agente con el que empezó la sesión. Cada paso recibe la tarea, su instrucción y el resumen final de los nodos que apuntan a él (con el texto de la flecha). Todos usan la cola del proyecto. Si un paso falla o se detiene, los siguientes no corren; hay una sola ejecución activa por proyecto, y un reinicio del servidor la marca como fallida. La PWA dibuja el diagrama con la librería `mermaid` (versión fijada, cargada solo al mostrar un diagrama, `securityLevel: 'strict'`) y lo colorea según el estado de cada paso.

**Varias personas, con un código por correo:** además de la contraseña (`APP_PASSWORD`), se entra como en Jira o Slack: escribes tu correo y te llega un código de 6 dígitos que vence en 10 minutos y sirve una vez. No hace falta crear una aplicación en Google ni en otro proveedor; el pod envía los correos con [Resend](https://resend.com), por su API HTTP (`POST https://api.resend.com/emails` con la clave en `Authorization`), no por SMTP, así que no importa si el hosting bloquea los puertos de correo. Solo reciben código los correos que un administrador invitó en la pantalla Personas, más los de `ADMIN_EMAILS`, que son administradores siempre; para cualquier otro correo la PWA responde lo mismo y no se envía nada, así que no sirve para averiguar quién tiene acceso. La contraseña sigue siendo un usuario más, «Acceso con contraseña» (`owner`), administrador; un pod solo con Cloudflare Access también entra como ese usuario. Todos los turnos siguen corriendo con la misma suscripción de Claude del pod (ver Riesgos).

**Proyectos por persona:** cada proyecto tiene dueño (quien lo creó; los anteriores a la fase 11 son de «Acceso con contraseña»). Un miembro ve sus proyectos y los que le compartieron; un administrador ve todos. El dueño o un administrador comparte el proyecto por correo con alguien que ya tenga acceso a DevPod (sección Compartir de Editar proyecto). Quien lo tiene compartido chatea, ve los cambios, publica y corre orquestaciones; solo el dueño o un administrador lo edita, lo archiva, cambia sus repos o lo comparte. Quitar el acceso cierra los chats abiertos de esa persona en ese proyecto. Los agentes y las orquestaciones son de todos: cualquiera los usa y solo los administradores los cambian. Cada notificación push llega a quienes tienen acceso al proyecto. Todos los proyectos comparten el pod, la carpeta `/workspace/projects` y el usuario del sistema: la separación entre personas la pone el backend, y la de un proyecto con otro, el sandbox de cada turno.

**Aislamiento:** cada turno corre el CLI con la carpeta del proyecto como directorio de trabajo y reglas que bloquean leer fuera de ella. Para un aislamiento total, la fase 5 pasa a un contenedor por proyecto.

## Flujos de trabajo: chat libre o Spec-Driven

Cada proyecto elige su modo al crearse: Chat libre (pedir cambios directo) o Spec-Driven, donde la app guía fases con aprobación entre una y otra usando GitHub Spec Kit.

**Al elegir Spec-Driven,** el backend corre `specify init --here --force --non-interactive --integration claude --script sh` en la carpeta del proyecto (Spec Kit v1.5.0). Eso instala las plantillas en `.specify/` y las skills de Claude Code en `.claude/skills/speckit-*`. El backend las invoca en modo `-p` por su nombre: `claude -p "/speckit-plan ..." --resume <id>`.

| Fase | Comando | Artefacto | Qué apruebas |
| --- | --- | --- | --- |
| Constitución (una vez) | `/speckit-constitution` | `constitution.md` | Principios del proyecto: estándares, testing, stack permitido |
| Especificación | `/speckit-specify` | `spec.md` | Qué se construye y por qué, sin decisiones técnicas |
| Aclaraciones (opcional) | `/speckit-clarify` | `spec.md` actualizado | Respuestas a las dudas que levanta Claude |
| Plan | `/speckit-plan` | `plan.md` | Arquitectura y stack; Claude consulta Graphify para respetar lo existente |
| Tareas | `/speckit-tasks` | `tasks.md` | Lista ordenada de tareas con su ID |
| Análisis (opcional) | `/speckit-analyze` | Informe en el chat | Coherencia entre `spec.md`, `plan.md` y `tasks.md`, sin cambiar archivos |
| Implementación | `/speckit-implement` | Código y commits | El diff de cada tarea |
| Convergencia (opcional) | `/speckit-converge` | `tasks.md` con tareas nuevas | Lo que falta construir según la spec, para volver a Implementación |

Los nombres de comandos y rutas cambian entre versiones de Spec Kit (hasta la 1.4 eran comandos `/speckit.*` con punto e `init --ai`): se fijan en la configuración del flujo, no en el código. `/speckit-checklist` queda disponible desde el chat, fuera del stepper.

**Reglas del flujo:**

- **Puertas de aprobación:** el backend no lanza la fase siguiente hasta que pulsas Aprobar. El estado vive en la tabla `workflow_runs`.
- **Pedir cambios:** escribes comentarios sobre el artefacto y el backend repite la misma fase con ellos.
- **Preguntas de Claude:** en `-p` no hay diálogo interactivo, así que las dudas de `/speckit-clarify` llegan como texto y las respondes en el chat.
- **Una rama por feature:** cada especificación tiene su rama, con el nombre de la carpeta que crea Spec Kit (`001-nombre`). El trabajo sigue en la carpeta del proyecto (Publicar no cambia de rama local; el menú Git sí puede, F42) y Publicar empuja el mismo commit a `preview` y a la rama de la feature en un solo push atómico, solo fast-forward.
- **Implementación por tarea:** puedes ejecutar todo `tasks.md` o una tarea a la vez, con un commit por tarea y su diff.
- **Flujos propios:** un archivo `devpod.workflow.json` en el proyecto define las fases y el comando de cada una, para usar comandos tuyos de `.claude/commands/` (o skills de `.claude/skills/`) en vez de Spec Kit. Al iniciar una feature el servidor comprueba que cada comando existe (en el proyecto o en `~/.claude` del pod) y, si no, la rechaza diciendo cuál falta. Ejemplo:

```json
{
  "phases": [
    { "id": "design", "name": "Diseño", "prompt": "/disenar {description}", "artifact": "docs/design.md" },
    { "id": "review", "name": "Revisión", "prompt": "/revisar-diseno", "optional": true },
    {
      "id": "build",
      "name": "Construcción",
      "prompt": "/construir",
      "artifact": "docs/tasks.md",
      "tasks": { "prompt": "/construir solo la tarea {task}", "file": "docs/tasks.md" }
    }
  ]
}
```

**En la interfaz:** el proyecto Spec-Driven muestra un stepper de fases y un panel Specs con el artefacto de la fase actual. En escritorio va en la columna derecha junto al diff; en el celular es una pestaña más.

## Diagrama de arquitectura

![Diagrama de arquitectura](arquitectura.png)

```mermaid
flowchart TB
  PWA["PWA en escritorio y celular<br/>Proyectos, chat, diff y Publicar"]
  ANT["API de Anthropic<br/>Tu suscripción (token OAuth)"]
  subgraph SRV["Servidor con Coolify"]
    ACC["Capa de acceso<br/>Tailscale o Cloudflare Access"]
    subgraph POD["Pod de desarrollo"]
      BE["Backend Node + TS<br/>REST + WebSocket, una cola por proyecto"]
      CLI["Claude Code CLI<br/>claude -p --resume, stream-json"]
      GR["Graphify<br/>graphify query"]
      WS[("Volumen /workspace/projects/&lt;proyecto&gt;<br/>repo, .claude/, CLAUDE.md, graphify-out/<br/>/workspace/data: SQLite")]
    end
    PREV["Apps de preview<br/>una por proyecto, rama preview"]
  end
  GH["Repos en GitHub<br/>uno por proyecto, con su token"]
  PWA -- HTTPS + WebSocket --> ACC --> BE
  BE -- lanza --> CLI
  CLI -- chat y contexto --> ANT
  CLI --> GR
  BE -- git diff y commit --> WS
  CLI -- lee y edita --> WS
  GR -- genera el grafo --> WS
  WS -- Publicar: push --> GH
  GH -- webhook --> PREV
```

El backend lanza el CLI dentro del pod; Claude edita el volumen y consulta Graphify, y solo el chat y el contexto viajan a Anthropic. Publicar empuja a `preview` y Coolify la despliega.

## Proyectos con varios repos (workspace)

Un proyecto puede agrupar varios repos que Claude trabaja juntos (por ejemplo la API y la web), con un solo chat, un solo grafo y un solo flujo Spec-Driven.

| Qué | Cómo |
| --- | --- |
| Carpetas | Un proyecto de **un repo** no cambia: el repo es `/workspace/projects/<slug>/`. Un proyecto de **varios repos** es una carpeta contenedora `/workspace/projects/<slug>/` **sin git propio**, con cada repo a la misma altura: `<slug>/<repo1>/`, `<slug>/<repo2>/`, cada uno con su `.git`. Ningún repo contiene a otro, así que no hay `.git/info/exclude` ni gitlinks. Claude corre con `cwd` = el contenedor (el mismo `cwd` de antes, así `--resume` sigue funcionando al convertir) y su sandbox abre solo esa carpeta. La carpeta de cada repo sale del nombre de su link (`folderFromRepoUrl`) y se puede cambiar al agregarlo |
| Datos | El primer repo del proyecto sigue en `projects` (repo, rama de preview, app de Coolify, `base_commit`, token en `credentials`) y los demás en `project_repos`, cada uno con su rol, rama de preview, app de Coolify, `base_commit` y su propio token cifrado (dato autenticado `<proyecto>:<repo>`). `projects.principal_folder` es la carpeta de ese primer repo dentro del contenedor (`NULL`: el proyecto es de un solo repo y el repo es la raíz). En disco no hay repo «principal»: es solo el primero, el que no se puede quitar |
| Contexto de Claude | DevPod escribe `.claude/rules/devpod-workspace.md` en el contenedor (nada lo versiona) con el mapa de repos: carpeta, rol, link y rama de preview, y las reglas de hacer `git` dentro de la carpeta del repo que cambió, de leer el `CLAUDE.md` de ese repo antes de trabajar en él (Claude solo carga el del `cwd`), que las specs cubren todos los repos y que nunca se hace push. Se eligió `.claude/rules/` y no `CLAUDE.local.md`; DevPod reconoce su archivo por una marca y nunca toca uno ajeno. Verificado con el CLI 2.1.332: los `.claude/rules/*.md` se cargan como memoria del proyecto. Con un solo repo el archivo no existe |
| Grafo | Uno solo, en `<slug>/graphify-out/` (`graphify update .` en el contenedor). Verificado con graphifyy: en una carpeta sin git con dos repos, el grafo incluye los archivos de ambos y respeta el `.gitignore` de cada repo (no entra a `node_modules`); no hace falta `.graphifyignore`. Como está fuera de cualquier repo, ningún Publicar lo toma. El skill se instala con `graphify install --project` en el contenedor |
| Specs | Spec Kit, `.specify/` y `specs/` viven en el contenedor y **no se versionan** (el contenedor no es un repo). La constitución, la spec, el plan y las tareas cubren todos los repos; cada tarea indica la carpeta del repo que cambia (lo pide `.claude/rules/devpod-workspace.md`). Los commits de las fases y de cada tarea van, con el mismo mensaje, en cada repo que cambió. La rama de la feature tiene el mismo nombre en todos los repos: Publicar la empuja en cada repo que publica |
| Tokens | Uno por repo, pegado o copiado de un token guardado de la persona (`github_token_id` recuerda cuál). Al agregar un repo se puede reusar el token del principal (un token fine-grained puede cubrir varios repos): igual se verifica el permiso de push contra el repo nuevo |
| Cambios y Publicar | El diff, Descartar y Publicar son por repo, cada uno contra su `base_commit` y con su token. Publicar empuja cada repo con cambios a su rama de preview (y a la rama de la feature) desde su propio repo temporal limpio; entre repos no hay push atómico: si uno falla, los demás quedan publicados y el reintento solo lleva lo pendiente |
| Quitar un repo | Solo sin turnos ni trabajos de git en curso. Su token se borra y su carpeta pasa a `/workspace/projects/.trash/<slug>/`, fuera de la carpeta del proyecto, así Claude deja de verla (`.trash` nunca es un slug válido) |
| Nombres reservados | La carpeta de un repo no puede existir ya en el contenedor ni llamarse `.git`, `.claude`, `.specify`, `specs`, `graphify-out` o `node_modules` (ni empezar con punto) |
| Conversión | Un proyecto de un repo pasa al contenedor al agregarle el segundo repo, y los proyectos que ya tenían repos adicionales anidados (el esquema anterior) pasan al arrancar el servidor. Es un trabajo en la cola del proyecto (sin turnos en curso): el contenido de la raíz, incluido el `.git`, se mueve a `<slug>/<carpeta del primer repo>/` y se borran los archivos que DevPod había escrito (`.graphifyignore`, reglas, líneas de `.git/info/exclude`, `graphify-out/`); luego se instala Graphify (y Spec Kit en proyectos Spec-Driven) en el contenedor, se escriben las reglas y se reconstruye el grafo. El `cwd` de Claude no cambia, así que la conversación sigue; lo que antes estaba en la raíz del repo (por ejemplo sus `specs/`) queda dentro de la carpeta del repo y Claude lo encuentra con el mapa de repos. Si el movimiento se interrumpe, la carpeta `.devpod-convert-*` indica dónde quedó y se reanuda al arrancar |

## Iniciar sesión con Claude desde la app

`claude setup-token` solo dibuja su pantalla si tiene una terminal, y no tiene un modo sin ella. El servidor la lanza dentro de una pseudo-terminal con `deploy/claude-pty.py` (Python 3, solo biblioteca estándar: el pod ya lo tiene por Graphify y Spec Kit, así que no hay módulo nativo que compilar). La terminal mide 2000 columnas para que el enlace y el token nunca se partan en dos líneas. En la imagen el script va en `/usr/local/libexec/devpod/claude-pty`, propiedad de root, igual que el askpass de git: el usuario que ejecuta `claude` no puede reemplazarlo.

| Paso | Qué pasa |
| --- | --- |
| 1. Empezar | Un admin pulsa «Iniciar sesión con Claude» (pantalla «Sesión de Claude», o el botón del aviso de vencimiento). El servidor lanza `claude setup-token` con el entorno de la lista permitida **sin** el token del pod ni `ANTHROPIC_API_KEY`, y `TERM=xterm-256color`. Solo uno a la vez |
| 2. Enlace | De la salida, sin los códigos ANSI (los espacios que el CLI dibuja como movimientos del cursor se convierten en espacios), el servidor toma el enlace `https://claude.ai/oauth/authorize?...`. Solo se ofrece si el servidor es de Claude o Anthropic. La PWA lo muestra como botón «Abrir Claude» |
| 3. Código | La persona inicia sesión en Claude, copia el código que se le muestra y lo pega en la app. El servidor valida su forma y lo escribe en la terminal. Si el CLI no termina en 90 s, falla; todo el proceso tiene un límite de 10 min |
| 4. Token | Cuando el CLI termina con estado 0, el servidor lee el token (`sk-ant-oat..`) de toda la salida: no antes, porque podría leer un trozo. Lo guarda cifrado con `MASTER_KEY` en `app_settings` (dato autenticado `claude_oauth_token`) con vencimiento a 365 días, lo pone en `CLAUDE_CODE_OAUTH_TOKEN` del proceso y borra la salida de la memoria. Los turnos y la sugerencia de mensaje de commit lo leen al empezar cada uno, así que no hace falta reiniciar |
| Prioridad | El token guardado desde la app gana a la variable del pod, porque es la decisión más reciente de una persona. «Olvidar la sesión guardada» lo borra y vuelve a la variable. Con otra `MASTER_KEY` el token guardado no se puede leer y se usa la variable |
| Sin token en pantallas ni logs | La API solo devuelve el estado y el enlace. El token y la salida del CLI no se registran ni se envían a la PWA |

El flujo depende de lo que dibuja el CLI (versión fijada en el Dockerfile): si una versión nueva cambia esa pantalla, el inicio de sesión desde la app puede fallar y queda el camino manual (`claude setup-token` y el secreto de Coolify). Las pruebas lo cubren con un CLI falso que imita la pantalla real y con el helper de verdad.

## Varios proveedores de IA

Una conversación corre en un **proveedor**: Claude (el de siempre, por omisión) o Cursor. Se elige al crearla y no cambia. Todo lo que ya existía sigue exactamente igual: las conversaciones anteriores son de Claude (`sessions.provider`, migración 18, con `DEFAULT 'claude'`), y Spec-Driven, las orquestaciones, la sugerencia del mensaje de commit y la propuesta de despliegue de Coolify siguen usando solo Claude.

> **Estado:** Cursor se construyó a partir de la documentación de su CLI (`cursor-agent`) y **no se pudo probar contra uno real**. El formato del flujo, los flags y la instalación son lo primero que hay que comprobar en la primera prueba. El resto (rutas, base de datos, pantallas) sí tiene pruebas con un CLI simulado.

| Qué | Cómo |
| --- | --- |
| Lo que hace cada uno | **Claude:** todo (agentes globales, orquestaciones, Spec-Driven, conectores MCP, pruebas con apps y navegador, panel de uso). **Cursor:** el chat y los archivos del proyecto. Sin agentes globales, orquestaciones, Spec-Driven, conectores, herramientas de prueba ni uso de la cuota (`PROVIDER_FEATURES` en `packages/shared`). Pedir un agente en una conversación de Cursor se rechaza con un aviso |
| Un solo contrato | Los dos son un `Runner` (`agent/runner.ts`, `agent/cursorRunner.ts`). El parser de Cursor (`agent/cursorParser.ts`) traduce su flujo a **los mismos eventos** (`session_init`, `text_delta`, `tool_use`, `tool_result`, `turn_result`), así que el chat, la base de datos y las notificaciones no saben quién respondió. `claude_session_id` guarda el id propio del proveedor (el chat de Cursor); conserva su nombre por compatibilidad. Cursor llama `path` a lo que Claude llama `file_path`: se traduce para que las tarjetas de herramientas se vean igual |
| Cómo se lanza Cursor | `cursor-agent -p --output-format stream-json --force [--model M] [--resume <chat>] <mensaje>`, con la carpeta del proyecto como `cwd`. El mensaje va como argumento (así lo recibe la CLI): máximo 100 KB y, si empieza con `-`, se le antepone un espacio para que no se tome por un flag. `--force` permite editar sin preguntar (en modo sin pantalla nada puede preguntar); lo que puede tocar lo pone el sandbox |
| Aislamiento | Claude trae su propio sandbox; Cursor no, así que **corre dentro de bubblewrap** (`cursorBwrapArgs`): el sistema de solo lectura, **solo su carpeta de proyecto** en lectura y escritura, un home vacío en `tmpfs` donde solo se conserva `~/.cursor`, `/proc` y `/dev` propios. No ve los otros proyectos, `/workspace/data` (la base de datos) ni `~/.claude`. A diferencia del sandbox de las apps **sí tiene red** (la CLI habla con los servidores de Cursor). No tiene credenciales de GitHub, así que tampoco puede empujar: solo Publicar sube código. `DEVPOD_CURSOR_SANDBOX=off` lo quita y es solo para desarrollo sin bubblewrap |
| Entorno | Lista permitida (`cursorEnv`): `CURSOR_API_KEY`, `PATH`, `HOME` y poco más. **Nunca** el token de Claude, ni `MASTER_KEY`, ni tokens de GitHub o Coolify. Además `XDG_CONFIG_HOME` y `XDG_DATA_HOME` apuntan dentro de `~/.cursor` para que todo lo que Cursor escribe viva en la única carpeta que conserva el sandbox, y `GIT_CONFIG_GLOBAL=/dev/null` |
| Credencial | **Sin API key, como Claude** (F23): un admin inicia sesión con la cuenta de Cursor desde la pantalla «Cursor». El servidor ejecuta `cursor-agent login` en una pseudo-terminal (`deploy/claude-pty.py`, la misma de Claude) con `NO_OPEN_BROWSER=1`, saca el enlace (solo si es de `cursor.com` o `cursor.sh`), la persona lo abre y aprueba, y la CLI lo nota sola y termina: **no hay código que pegar**. Si termina con estado 0, DevPod lo recuerda (`app_settings`, clave `cursor_login`) y cuenta a Cursor como configurado. La sesión es un **archivo que guarda Cursor** bajo `~/.cursor/xdg/config`, la carpeta que el sandbox de cada turno conserva (el inicio de sesión usa los mismos `XDG_*` que los turnos, si no la sesión quedaría donde ningún turno mira). «Cerrar la sesión» ejecuta `cursor-agent logout` y borra la marca. **Alternativa:** una API key (`CURSOR_API_KEY` o guardada desde la app, cifrada con `MASTER_KEY`, dato autenticado `cursor_api_key`); si hay las dos, la CLI decide cuál usa. Ambas se leen al empezar cada turno, así que cambiarlas no necesita reiniciar. Al guardar una key se prueba con `cursor-agent status`, solo como aviso. El inicio de sesión corre sin el sandbox de los turnos (como el de Claude): es la CLI del proveedor haciendo su propio login, con un entorno de lista permitida sin `CURSOR_API_KEY` ni ningún secreto del pod |
| Dónde guarda Cursor | Volumen `cursor-home` en `/home/dev/.cursor` (sus chats, su configuración y los directorios XDG). Sin ese volumen, `--resume` no encontraría la conversación tras un redeploy |
| Instalación | Opcional y **apagada por omisión**: `docker compose build --build-arg INSTALL_CURSOR=1` (o la variable `INSTALL_CURSOR=1` en Coolify) usa el instalador oficial de Cursor y lo deja en `/opt/cursor-agent` con un enlace en `/usr/local/bin`. Es la única herramienta de la imagen que no está fijada a una versión (el instalador no la acepta). Sin ella la imagen es la de antes |
| Qué ve la persona | `GET /api/status` trae `providers` (cuáles están instalados y con su credencial). En **Nueva conversación** aparece «Nueva conversación con Cursor» solo si Cursor está instalado y tiene su key; las conversaciones de Cursor llevan una etiqueta. Un fallo de la key muestra un aviso propio («Cursor rechazó la API key…») |
| Chat perdido | Si Cursor no encuentra el chat de `--resume` (por ejemplo tras perder el volumen), la conversación sigue en uno nuevo y el chat lo avisa, igual que con Claude |

## Crear la app en Coolify desde la app

Un admin conecta Coolify una vez y después crea, desde la edición de un proyecto, la app de cada repo (y sus bases de datos) sin entrar a Coolify. **La API de Coolify se conoce de memoria y no se pudo comprobar contra una instancia al escribir esto**: lo que se envía es lo mínimo, las respuestas se leen con tolerancia y cada error de Coolify (que lista los campos que rechaza) llega a la pantalla tal cual. Cualquier diferencia con tu versión sale en la primera prueba real.

| Qué | Cómo |
| --- | --- |
| Conexión | Pantalla «Coolify» (solo admins): dirección y un token con `read`, `write`, `deploy` y `read:sensitive` (este último para leer la URL de las bases de datos creadas). Se comprueba contra Coolify antes de guardarlo y se guarda cifrado con `MASTER_KEY` en `app_settings` (dato autenticado `coolify_connection`), como el token de Claude. La conexión guardada gana a `COOLIFY_API_*` y es la única que puede crear |
| Seguridad | Ese token puede cambiar todo en Coolify y no se puede limitar a unas apps. Nunca va a la PWA, a Claude ni a los logs (los errores lo quitan), las peticiones rechazan redirecciones, y el cliente **solo crea e inicia**: no edita ni borra nada que ya exista |
| Propuesta de Claude | Un botón del formulario. El servidor arma un texto con el árbol de archivos (3 niveles, sin enlaces ni `node_modules`) y los archivos clave (`package.json`, `Dockerfile`, `.env.example`...; 6 KB cada uno, 40 KB en total) y se lo da a `claude -p` **sin herramientas**. El repo es texto no confiable: la respuesta se valida con zod y se muestra para que la persona la edite; no se crea nada hasta pulsar «Crear en Coolify» **Texto de ayuda (F24):** la persona puede escribir hasta 2000 caracteres de lo que ya sabe (el lenguaje, qué archivo Docker usar, la base de datos, el puerto) y se agregan al texto que lee Claude como una sección «Help from the person who asked», **antes** del texto del repo, con la instrucción de seguirla antes que sus suposiciones; el texto del repo sigue siendo solo datos. Además de los archivos clave de siempre, Claude ve los Docker con otro nombre en la raíz (`Dockerfile.prod`, `docker-compose.prod.yml`, `compose.dev.yaml`...) y puede proponer su ruta |
| Cómo lee Coolify el repo privado | O una **GitHub App que Coolify ya tiene** (`private-github-app`, el repo como `owner/repo`), o una **clave de despliegue que crea DevPod**: `ssh-keygen` (ed25519, solo existe en disco mientras corre) → se agrega al repo en GitHub como clave de solo lectura con el token del repo (necesita Administration: lectura y escritura) → se registra en Coolify (`/security/keys`) → `private-deploy-key` con `git@github.com:owner/repo.git`. Si la app no se crea, la clave se quita de GitHub |
| Orden | Proyecto y entorno de Coolify (se crean si no existen) → bases de datos (se crean, se inician y se lee su URL interna) → acceso al repo → aplicación → variables (más la URL de cada base en la variable elegida, por ejemplo `DATABASE_URL`) → primer deploy opcional. La app se guarda en el repo apenas existe. Si un paso falla se informa por paso y lo creado se queda como está (no se deshace nada salvo la clave de GitHub) |
| Variables en texto (F24) | En el asistente, «Modo desarrollador» abre todas las variables como texto `.env`, como la «Developer view» de Coolify: `NOMBRE=valor` por línea, `#` para comentarios, `export` opcional, valores entre comillas (con `\"`, `\\` y `\n`) y sin varias líneas. Se lee con `apps/web/src/envText.ts`: una línea mal (`sin igual`, nombre con guion) se muestra con su número y **bloquea el envío**; los nombres repetidos valen por el último y se avisa. Al volver a la vista normal las filas conservan lo que el texto no dice (`Al construir`, la ayuda, el ojo). El texto no oculta los valores. No incluye las variables de preview de Coolify |
| Rollback (F30) | Desde el historial de publicaciones se puede volver a desplegar un commit anterior. DevPod fija `git_commit_sha` de la app en Coolify y pide el deploy; **Git y la carpeta del proyecto no cambian**. La tabla `deploy_pins` (migración 19: proyecto, repo, commit) recuerda que la app quedó fijada, porque una app fijada sigue construyendo ese commit aunque lleguen pushes nuevos. El siguiente **Publicar** la vuelve a poner en `HEAD` (`createPublishDeployer`: quita la fijación y pide un deploy, también en apps que despliegan por webhook, para no depender de quién llega primero), y elegir la publicación más nueva también. Si Coolify rechaza fijar el commit, no se guarda nada; si falla el deploy después de fijarlo, la fijación se conserva porque es lo que Coolify tiene. **Sin verificar contra Coolify**: que `PATCH /applications/{uuid}` acepte `git_commit_sha` y que un deploy lo respete |
| Quién despliega | `deploy_trigger` en `projects` y `project_repos` (migración 17). Con GitHub App: `webhook`, como siempre. Con clave de despliegue no hay webhook de GitHub, así que es `api`: después de cada Publicar DevPod pide a Coolify construir la app (`/deploy?uuid=`) y sigue ese deploy |
| Alcance | Solo admins, para cualquier proyecto. Una app por repo; un repo que ya tiene app no puede crear otra desde aquí |

## Repos que no existen todavía

Si el link del repo apunta a uno que GitHub no encuentra, la PWA **pregunta** si crearlo; el servidor no crea nada por su cuenta.

| Qué | Cómo |
| --- | --- |
| Pregunta | El servidor responde `repo_not_found` con el campo del link. El formulario (Nuevo proyecto, repos adicionales y Agregar repo) muestra «`owner/repo` no existe en GitHub, o este token no lo ve. ¿Quieres crearlo ahora?» con **Privado** (por omisión) o **Público**, una descripción opcional, **Crear el repo y continuar** o **No, corregir el link** |
| Creación | La PWA vuelve a enviar el mismo formulario con `createIfMissing` para ese repo. `credentials/ensureRepo.ts` verifica el repo y, solo si falla con `repo_not_found` y hay `createIfMissing`, lo crea con el token indicado: en la cuenta del token si el dueño del link es su usuario, o en la organización que el link nombra. Se crea con `auto_init` (README y primera rama), así que se clona como cualquier repo |
| Después | GitHub puede tardar en mostrar un repo recién creado: se comprueba otra vez hasta 5 veces, con 800 ms entre intentos. Luego sigue el flujo normal (clonar, Graphify, etc.) |
| Un repo que existe pero el token no ve | GitHub también responde 404. Si la persona acepta crearlo, GitHub rechaza el nombre (`repo_name_rejected`) y el formulario lo muestra junto al link; no se crea nada |
| Errores de la creación | `no_create_permission` (el token necesita Administration: lectura y escritura y acceso a todos los repos; sale junto al token), `owner_not_found` y `repo_name_rejected` (junto al link) |
| Alcance | Un proyecto con varios repos puede crear los que falten en el mismo envío. Si algo falla más tarde (otro repo, el nombre del proyecto), lo ya creado en GitHub se queda: DevPod no borra repos |

## Probar en el navegador

Claude puede levantar la app del proyecto y probarla en un navegador dentro del mismo turno, en cualquier lenguaje con app web. Lo hace con dos servidores MCP que el runner pasa en cada turno (`--mcp-config` con `--strict-mcp-config`, así un `.mcp.json` del repo no agrega servidores): `devpod` (levantar las apps) y `browser` (el servidor MCP de Playwright). Ninguno de los dos abre la red del sandbox.

| Qué | Cómo |
| --- | --- |
| Declarar la app | `devpod.json` en la raíz del proyecto: `{"apps": [{"name": "web", "cwd": "web", "command": "npm run dev -- --host 127.0.0.1 --port $PORT", "ready": "/"}]}`. Hasta 10 apps; cada una recibe su puerto en `$PORT` (4500, 4501...) y las URL de todas en `DEVPOD_APP_<NOMBRE>_URL`. El archivo lo puede escribir Claude |
| Levantar | Herramientas `app_start`, `app_status`, `app_logs`, `app_fetch` (una petición HTTP a la app, para probar una API) y `app_stop`. Las apps corren juntas en un sandbox de bubblewrap propio: sin red hacia fuera (`--unshare-all`), sin `/workspace/data` ni `/home/dev/.claude`, con la carpeta del proyecto, su propio `/proc` y un entorno limpio (sin `MASTER_KEY` ni tokens). Cada puerto sale del sandbox solo como socket unix en una carpeta del turno |
| Navegador | Chromium y `@playwright/mcp` (versiones fijadas en la imagen) en otro sandbox de bubblewrap, también sin red: dentro, `socat` convierte los puertos 4500-4509 de `127.0.0.1` en los sockets unix de las apps. Así el navegador solo llega a las apps del proyecto, `file://` está bloqueado y la herramienta `browser_run_code_unsafe` además se niega en las reglas del pod. Cada proyecto usa los mismos puertos sin chocar: están en sandboxes distintos |
| Vida | Todo vive lo que dura el turno: al terminar, el runner termina el grupo de procesos del CLI (sus MCP, sandboxes y apps) y borra la carpeta del turno |
| Instrucción | El runner agrega con `--append-system-prompt` cuándo y cómo probar: tras un cambio de interfaz, levantar la app, abrirla, revisar la consola y sacar una captura |
| Runtimes | `mise` en la imagen. `runtimes_install` (y `app_start` antes de levantar) instala las versiones que pide el proyecto en `mise.toml` o `.tool-versions` en `/workspace/tools/mise`: el servidor de DevPod llama a `mise install <herramienta>@<versión>` desde una carpeta neutra (no lee la configuración del proyecto, así no corre sus hooks), solo para herramientas con binarios listos (node, python, go, java, rust, bun, deno). Claude y las apps las usan por los shims de `mise` en el `PATH`, con la configuración del proyecto como confiable (`MISE_TRUSTED_CONFIG_PATHS`) y sin instalar al vuelo; donde el proyecto no pide versión, el shim usa la del sistema. Se buscan en la raíz y en las carpetas de primer nivel (los repos de un workspace), sin seguir enlaces. Lo que no está en la lista se informa a Claude como omitido |
| Paquetes | El sandbox del CLI permite, además de npm y PyPI, los registros de Go, Maven/Gradle, crates.io, RubyGems y Packagist |
| Capturas | Las imágenes que devuelve una herramienta (las capturas del navegador) se guardan en SQLite con la sesión (tabla `tool_images`; PNG, JPEG, WebP o GIF, hasta 5 MB y 4 por resultado) y la tarjeta de la herramienta las muestra en miniatura, sin abrirla, y en grande al tocarlas; se piden con `GET /api/tool-images/:id`. El parser las saca del `tool_result` fuera del JSON del evento: no viajan por el WebSocket ni en el mensaje, que solo lleva sus ids |
| Pod | Montar el `/proc` propio de un sandbox dentro de Docker exige `security_opt: systempaths=unconfined` (verificado con Docker 27: sin eso bubblewrap falla con "Can't mount proc"). Si falta, las herramientas responden con ese aviso y no corren nada; no hay un modo sin `/proc` (Chromium lo necesita y montar el `/proc` del pod expondría el entorno del servidor) |

## Versiones y actualización forzada

Cada despliegue de `main` es una versión, con un número para el **front** (`apps/web`) y otro para el **back** (`apps/server`), que viven en el mismo contenedor (el servidor sirve la PWA) pero suben por separado (F36 a F38).

| Qué | Cómo |
| --- | --- |
| Número de versión | El `version` del `package.json` de cada app (también en `package-lock.json`). Lo escribe `scripts/release.mjs`, nunca a mano |
| Quién lo sube | `.github/workflows/release.yml`, en cada push a `main`: corre `typecheck`, `lint` y las pruebas, calcula las versiones por **Conventional Commits** desde el último tag de cada parte (`feat` = minor, `fix` y demás = patch, `!` o `BREAKING CHANGE` = major; `docs`, `test`, `style` y `ci` no suben nada), hace el commit `chore(release): … [skip ci]`, crea los tags anotados `web-vX.Y.Z` y `server-vX.Y.Z` en ese commit, los sube de forma atómica y pide el deploy a Coolify por API (`/deploy?uuid=`). Una parte sube si cambió su carpeta, `packages/shared/`, el lockfile o los `package.json`/`tsconfig.base.json` de la raíz; el servidor además por `deploy/` (la imagen). Sin cambios en ninguna, no hay versión ni tag |
| Por qué el deploy lo pide el workflow | Coolify construye al llegar el push y su clon es superficial: no conoce los tags ni el commit de versión. Si lo desplegara el webhook, construiría el commit anterior al de versión. Por eso el auto-deploy de esa app se apaga y el workflow despliega **después** de subir el commit de versión; el tag y lo desplegado coinciden |
| Sello del build | `scripts/stamp-version.mjs` (en el `Dockerfile` y en `npm run build`) escribe `version.json` junto al build de cada app: `{app, version, commit, builtAt}`, con el `SOURCE_COMMIT` que da Coolify. La PWA lleva además su versión en el bundle (`__WEB_VERSION__`, solo al compilar) y el service worker nombra sus cachés con ella |
| Qué sabe el servidor | `version.ts` lee los dos sellos al arrancar: la versión del front **que sirve** y la suya. Sin sello es `dev` y no obliga a nada |
| Cómo se obliga | (1) **Servidor:** cualquier `/api/*` (salvo `/api/version` y `/api/health`) con `x-devpod-web` distinta de la que sirve, y un WebSocket con `?v=` distinto, recibe **426 `client_outdated`**, antes del chequeo de acceso: ni una pestaña vieja con sesión puede seguir usando la API. Sin cabecera, o `dev`, pasa. (2) **PWA:** `GET /api/version` al abrir, al volver a primer plano o la red y cada minuto; un 426 lo avisa de inmediato. Si es **distinta** (no «mayor»: un rollback también actualiza), `UpdateRequired` cubre la app, la deja `inert` y se actualiza sola a los 5 s |
| Actualizar sin perder trabajo | `applyUpdate` guarda en `localStorage` los borradores del editor de archivos y los mensajes sin enviar (una vez, 10 min), desregistra el service worker, borra los cachés `devpod-*` y recarga; `main.tsx` los restaura antes de dibujar. Una recarga que no sirvió no se repite sola dentro de 30 s |
| Solo cuenta el front | Un cambio solo del back no obliga a recargar (la PWA reconecta el WebSocket). Un cambio de `packages/shared` sube las dos versiones. La compatibilidad entre un front viejo y un back nuevo no se mantiene: por eso un front distinto no puede usar la API |

`GET /api/version` es **pública** (la PWA la pregunta antes de iniciar sesión) y solo dice números: `{web, server, commit (7 caracteres), builtAt}`, con `cache-control: no-store`.

**Sin verificar:** el workflow y la llamada a Coolify no se ejecutaron nunca; que Coolify entregue `SOURCE_COMMIT` al build; y el comportamiento del service worker al recargar en un navegador real (y en la app instalada en iPhone).

## Contexto del proyecto para la IA

Cada proyecto puede tener un texto de contexto (F39): lo que Claude y Cursor deben saber de él en **todas** las conversaciones. Se escribe en la PWA y DevPod lo pone en los archivos que cada IA ya lee sola, así que no viaja en los mensajes ni en el historial de la conversación.

| Qué | Cómo |
| --- | --- |
| Guardado | `projects.ai_context` y `ai_context_updated_at` (migración 22). Hasta 20 000 caracteres (`AI_CONTEXT_MAX`); se carga en cada mensaje, así que su tamaño es cuota |
| Archivos | `projects/context.ts`: `.claude/rules/devpod-context.md` (memoria del proyecto de Claude, igual que `devpod-workspace.md`) y `.cursor/rules/devpod-context.mdc` (regla `alwaysApply: true` de Cursor, con su *front matter* primero). Los dos llevan `<!-- devpod:context -->` |
| Seguridad de los archivos | Las rutas se resuelven con `paths.resolveInProject` (un `.claude` que sale del proyecto por un enlace se rechaza). Nunca se escribe sobre un archivo que no tenga la marca ni a través de un enlace; se escribe un temporal y se renombra. Con contexto vacío se borran solo los propios |
| Fuera de git | En un proyecto de un repo (la carpeta es el repo) se agregan al `.git/info/exclude`; así no entran a Cambios, ni a Publicar, y `git clean -f -d` de Descartar (sin `-x`) los respeta. En uno de varios repos la carpeta no es un repo |
| Cuándo | Al guardar, y antes de **cada turno** (`SessionServiceDeps.prepareProject`, dentro de la cola del proyecto, sin lanzar nunca): si faltan o cambiaron se reescriben. Cada turno es un proceso nuevo del CLI, así que un cambio vale desde el siguiente mensaje, también en conversaciones ya empezadas |
| Borrador | `POST …/context/proposal`: Claude **sin herramientas** (`createClaudeAsker`) lee el mismo resumen del repo que la propuesta de Coolify (`collectRepoSnapshot`, más `CLAUDE.md` y `AGENTS.md`; nunca `.env`) y escribe Markdown en español. Se devuelve sin guardar. Uno a la vez por proyecto |
| Quién | Leer: cualquiera con el proyecto (`use('project')`). Cambiar y pedir borrador: el dueño y los admins (`manage`) |

**Sin verificar:** que `cursor-agent -p` lea `.cursor/rules/*.mdc` sin pantalla (nunca se ejecutó un Cursor real; si lo ignora, la alternativa es anteponer el contexto al mensaje, con el costo de repetirlo en el historial de cada turno).

## Conectores MCP

Como los conectores de Claude: cada persona agrega servicios que Claude puede usar por MCP (pantalla Conectores, `#/connectors`). Son de quien los agrega: los turnos de chat que esa persona envía cargan sus conectores activos, y nadie más los ve ni los usa, ni siquiera un administrador. Los turnos que no manda una persona (Traer de GitHub, flujos Spec-Driven y orquestaciones) no cargan conectores.

| Tipo | Quién lo agrega | Cómo se conecta |
| --- | --- | --- |
| Jira | Cualquiera | Servidor MCP oficial de Atlassian (`https://mcp.atlassian.com/v2/mcp`, Jira y Confluence Cloud) con `Authorization: Basic` de correo y token de API, creado con los permisos de Rovo MCP v2. El administrador de la organización de Atlassian debe permitir entrar a Rovo MCP con token; sin eso, Atlassian solo acepta OAuth |
| Gmail | Cualquiera | `mcp-email-server` (fijado en la imagen) por IMAP y SMTP con una contraseña de aplicación de Google, sin crear una aplicación en Google Cloud. Lee, busca, etiqueta, mueve y escribe borradores; envía solo a los destinatarios o patrones que la persona permitió (vacío: nunca envía). Nunca borra |
| Servidor MCP por URL | Administradores | HTTP «streamable», con los encabezados que se indiquen (por ejemplo `Authorization: Bearer ...`) |
| Comando local | Administradores | Un servidor MCP por stdio que corre en el pod (por ejemplo `uvx paquete==1.2.3`), con sus variables |

| Qué | Cómo |
| --- | --- |
| Guardado | Tabla `connectors`: lo que no es secreto (nombre, tipo, cuenta o URL) en claro y la configuración completa cifrada con `MASTER_KEY` (AES-256-GCM, AAD `connector:<id>`). La API nunca devuelve un secreto |
| En el turno | El runner escribe los servidores en un archivo de una carpeta del turno bajo `/workspace/data/tmp` (el sandbox de Bash de Claude no la lee), lo pasa con `--mcp-config` junto a `--strict-mcp-config` y borra la carpeta al terminar. Así los secretos no aparecen en `argv` ni en `ps`. En `-p` no se puede preguntar, así que `--settings` agrega `mcp__<nombre>` a `permissions.allow`; a Gmail además se le niegan `delete_emails`, `email_command` y `download_attachment`. Los secretos se tapan en el stderr que se guarda |
| Si falla | Si un conector no conecta, el turno sigue sin él y el chat muestra un aviso (`connector_failed`, del estado de `mcp_servers` del evento `init`) |
| Probar | «Probar» conecta como lo haría Claude (`initialize` y `tools/list`) y muestra las herramientas. Para Jira y Gmail llama además a una herramienta que solo lee y necesita la cuenta (`atlassianUserInfo` y `list_mailboxes`), porque conectarse no siempre comprueba la credencial (el servidor de correo lista sus herramientas con cualquier contraseña). Se agrega y se prueba en un paso |
| Rol | Si un administrador pasa a miembro, sus conectores por URL o comando quedan guardados pero sus turnos dejan de cargarlos |

No hay OAuth para servidores MCP remotos: los que solo aceptan OAuth (sin token ni clave) no se pueden conectar todavía.

## Componentes

Son dos servicios en Coolify: el pod de desarrollo (siempre encendido) y la app que despliega la rama de preview.

| Componente | Dónde corre | Responsabilidad | Tecnología sugerida |
| --- | --- | --- | --- |
| PWA (frontend) | Navegador de escritorio y celular | Lista de proyectos, chat en streaming, panel de diff, botón Publicar, link a preview | React + Vite, Tailwind, diff2html o Monaco |
| API + WebSocket (backend) | Pod de desarrollo | Proyectos, credenciales, lanza el CLI, reenvía eventos, expone git | Node 22 + TypeScript, Fastify, ws |
| Agent runner | Pod de desarrollo | Proceso `claude -p --output-format stream-json --resume <id>` por turno, en la carpeta del proyecto | Claude Code CLI |
| Workspace | Volumen persistente del pod | Una carpeta por proyecto con su repo, `.claude/`, `CLAUDE.md` y `graphify-out/` | Volumen Docker |
| Graphify | Pod de desarrollo | Un grafo por proyecto, consultado por Claude como skill | Python 3.11.5+, `graphifyy` |
| Base de datos local | Volumen persistente del pod, en `/workspace/data/devpod.sqlite`, fuera de `/workspace/projects/` para que Claude no la alcance | Proyectos, tokens cifrados, sesiones, mensajes, publicaciones | SQLite (better-sqlite3) |
| Repos remotos | GitHub | Un repo por proyecto, con ramas `main` y `preview` | Git + webhook |
| Apps de preview | Coolify (un servicio por proyecto) | Build y deploy automático de `preview` en su propio dominio | Coolify + Nixpacks o Dockerfile |
| Capa de acceso | Delante del pod y en el backend | Que solo entren las personas invitadas | Tailscale o Cloudflare Access delante; contraseña o código por correo en el backend |

## Flujo de una tarea

Cada mensaje del chat es un turno del CLI; el diff se calcula con git después de cada turno.

1. Eliges un proyecto y escribes en la PWA: "agrega un endpoint /health". El frontend lo manda por WebSocket.
2. El backend guarda el mensaje y lanza `claude -p --resume <session_id> --output-format stream-json --verbose --include-partial-messages --permission-mode acceptEdits --settings '{"sandbox":{"filesystem":{"allowRead":["<carpeta>"]}}}'` en la carpeta del proyecto, con el mensaje por stdin y un entorno armado con lista permitida (solo `CLAUDE_CODE_OAUTH_TOKEN`, `PATH`, `HOME` y similares).
3. Claude consulta el grafo con `graphify query` (skill instalada en el proyecto), lee y edita archivos y corre comandos permitidos.
4. El backend parsea cada línea JSON y la reenvía a la PWA: texto parcial, uso de herramientas, permisos denegados y resultado final.
5. Al terminar el turno, el backend ejecuta `git status` y `git diff` y envía el resumen de archivos cambiados al panel de diff.
6. Revisas el diff en el celular. Si no te gusta, pides cambios en el chat o pulsas Descartar (`git restore`).
7. Pulsas Publicar: el backend hace commit (mensaje sugerido por Claude y editable) y empuja a la rama de preview desde un repo temporal limpio, solo fast-forward. Si la rama en GitHub tiene commits ajenos, pulsas Traer en Cambios y Claude los integra antes de volver a publicar.
8. El webhook de GitHub avisa a la app de Coolify de ese proyecto, que construye y despliega la rama `preview`.
9. El backend consulta el estado del deploy en la API de Coolify y la PWA muestra el link a la preview.
10. Cuando está bien, abres un PR de `preview` a `main` o haces merge desde la PWA.

## Arquitectura del código

Un monorepo con dos apps (backend y PWA), un paquete de tipos compartidos y la carpeta de despliegue del pod.

```text
devpod/
├── apps/
│   ├── server/                  # Backend Node + TypeScript
│   │   └── src/
│   │       ├── index.ts         # Arranque Fastify + WebSocket
│   │       ├── config.ts        # Variables de entorno validadas (zod)
│   │       ├── auth/            # Login propio o verificación de Cloudflare Access
│   │       ├── projects/
│   │       │   ├── service.ts   # Crear, listar, archivar proyectos
│   │       │   ├── bootstrap.ts # Clonar o git init, instalar Graphify, primer grafo
│   │       │   ├── files.ts     # Explorador: listar carpetas y leer archivos
│   │       │   └── paths.ts     # /workspace/projects/<slug>, nunca fuera de ahí
│   │       ├── credentials/
│   │       │   ├── vault.ts     # Cifrado AES-GCM de tokens con MASTER_KEY
│   │       │   └── github.ts    # Validar token y permiso de push en la API de GitHub
│   │       ├── agent/
│   │       │   ├── runner.ts    # spawn de `claude -p` con cwd del proyecto
│   │       │   ├── queue.ts     # Una cola de turnos por proyecto
│   │       │   ├── parser.ts    # stream-json → eventos tipados
│   │       │   └── sessions.ts  # session_id por sesión, --resume
│   │       ├── workflows/
│   │       │   ├── engine.ts    # Máquina de estados: fase actual, aprobar, repetir
│   │       │   ├── speckit.ts   # specify init y skills /speckit-* por fase
│   │       │   └── config.ts    # Lee devpod.workflow.json del proyecto
│   │       ├── git/
│   │       │   ├── diff.ts      # status, diff por archivo, numstat
│   │       │   └── publish.ts   # commit y push con GIT_ASKPASS y el token del proyecto
│   │       ├── deploy/
│   │       │   └── coolify.ts   # Estado del deploy de la app del proyecto
│   │       ├── graphify/
│   │       │   └── rebuild.ts   # Reconstruir el grafo del proyecto
│   │       ├── db/              # SQLite: projects, credentials, sessions, messages, workflow_runs, publishes
│   │       └── routes/          # REST por recurso
│   └── web/                     # PWA React + Vite, responsive
│       └── src/
│           ├── layouts/
│           │   ├── DesktopLayout.tsx  # 3 columnas: proyectos | chat | cambios
│           │   └── MobileLayout.tsx   # Pestañas: Chat | Cambios | Preview
│           ├── pages/           # Proyectos, Nuevo proyecto, Sesión
│           ├── components/      # ProjectList, ChatStream, ToolCard, DiffViewer, PhaseStepper, SpecViewer, PublishBar
│           ├── hooks/           # useProject, useSession (WebSocket), useDiff
│           └── sw.ts            # Service worker para instalarla como app
├── packages/
│   └── shared/                  # Tipos de eventos y DTO compartidos
├── deploy/
│   ├── Dockerfile               # Imagen del pod
│   ├── entrypoint.sh            # Migraciones, git config, arranca server
│   └── claude-settings.json     # Reglas de permisos del CLI (se instala como managed settings)
└── docker-compose.yml           # Para desplegar en Coolify
```

### API REST

| Método y ruta | Qué hace |
| --- | --- |
| `POST /api/auth/login` | Inicia sesión con `APP_PASSWORD` y deja la cookie `devpod_session` |
| `POST /api/auth/email/code` | Pide un código para un correo: si fue invitado, se le envía uno nuevo (como mucho cada 30 segundos). Responde 204 siempre, también para un correo sin acceso. Máximo 5 pedidos cada 15 minutos por IP |
| `POST /api/auth/email/login` | Entra con correo y código: deja `devpod_session` y responde 204, o 401 `invalid_code`. El código se borra al usarlo, al vencer o tras 5 intentos fallidos, y los fallos cuentan para el límite de intentos por IP |
| `POST /api/auth/logout` | Cierra la sesión |
| `GET /api/auth/me` | 200 con sesión, las capas activas (`modes`) y el usuario (`user`: id, correo, nombre, rol); 401 con las capas de acceso activas |
| `GET /api/users` | Solo administradores: las personas con acceso (sin el usuario de la contraseña) |
| `POST /api/users` | Solo administradores: invita un correo con rol `member` o `admin` (máximo 100) |
| `PATCH /api/users/:id` | Solo administradores: cambia el rol. Nadie cambia el suyo ni el de un correo de `ADMIN_EMAILS` |
| `DELETE /api/users/:id` | Solo administradores: quita a una persona y cierra sus sesiones (también sus chats abiertos) |
| `GET /api/projects` | Lista los proyectos que la persona puede abrir, cada uno con `repos` (el principal primero; sin tokens) y `access` (`owner`, `shared` o `admin`) |
| `GET /api/projects/:id/members` | Dueño y personas con el proyecto compartido |
| `POST /api/projects/:id/members` | Dueño o administrador: comparte con un correo que ya tenga acceso a DevPod |
| `DELETE /api/projects/:id/members/:userId` | Dueño o administrador: quita el acceso y cierra los chats abiertos de esa persona en el proyecto |
| `POST /api/projects` | Crea un proyecto: nombre, link de GitHub, token, UUID de Coolify, modo de flujo, rol del repo (`repoRole`) y hasta 5 repos adicionales (`repos`: link, carpeta, rol, token opcional). Cada token se verifica con GitHub antes de crear nada. Los errores traen `field` cuando se deben a un campo del formulario (`repos.<n>.<campo>` para un repo adicional) Con `createIfMissing` (`{private?, description?}`) en el repo principal o en uno adicional, un link a un repo que GitHub no encuentra lo crea (F21); sin él es el error `repo_not_found` de siempre y no se crea nada |
| `POST /api/projects/:id/repos` | Agrega un repo adicional a un proyecto listo: link, carpeta (por defecto el nombre del repo), rol, token (vacío reusa el del principal), rama de preview y app de Coolify. Verifica el push con GitHub y responde 202 con el repo en `creating`; el clonado corre en la cola del proyecto. 409 si hay un turno o un trabajo de git en curso, si la carpeta está tomada o si el repo ya está en el proyecto También acepta `createIfMissing`, igual que al crear el proyecto (F21) |
| `PATCH /api/projects/:id/repos/:repoId` | Cambia rol, rama de preview o app de Coolify (`null` la desvincula) de un repo adicional |
| `DELETE /api/projects/:id/repos/:repoId` | Quita un repo adicional: se borra su token y su carpeta pasa a `.trash`. Si su clonado falló, se borra con la carpeta a medias. 409 si hay un turno o un trabajo de git en curso |
| `PATCH /api/projects/:id` | Edita un proyecto listo: nombre visible (el slug y la carpeta no cambian), rol del repo principal (`repoRole`), token (se valida contra GitHub antes de reemplazar el guardado), rama de preview, app de Coolify (`null` la desvincula) o modo de flujo. 409 si hay un turno o un trabajo de git en curso; el repo no se cambia |
| `DELETE /api/projects/:id` | Si la creación falló, borra su fila, su token y el clon a medias, y libera el nombre. Si está listo, lo archiva: sale de la lista, se borra su token, sus chats se cierran y dejan de aceptar mensajes; la carpeta y el historial quedan en el servidor y el nombre sigue ocupado. 409 si se está creando o si hay un turno o un trabajo de git en curso o en cola |
| `POST /api/projects/:id/purge` | Elimina un proyecto para siempre. Recibe `confirm` con el nombre del proyecto (400 `confirm_mismatch` si no coincide). 409 si se está creando o si hay un turno o un trabajo de git en curso; si no, espera su turno en la cola del proyecto para que ninguno empiece mientras tanto. Borra la carpeta con todos sus repos (incluido lo no publicado), `/workspace/projects/.trash/<slug>/`, y la fila del proyecto con todo lo que cuelga de ella por cascada (chats, mensajes, fases Spec-Driven, historial de publicaciones, repos, tokens cifrados y accesos compartidos); luego quita lo que Claude guarda fuera del proyecto: `~/.claude/projects/<cwd codificado>/` y las carpetas de cada sesión en `session-env` y `file-history`, para que un proyecto nuevo con el mismo nombre no encuentre conversaciones viejas. Si esa limpieza externa falla se registra y el borrado sigue. Libera el nombre. **No toca** los repos de GitHub ni las apps de Coolify. Responde 204 |
| `POST /api/projects/:id/sessions` | Crea una sesión de chat en el proyecto. Acepta `provider` (`claude` por omisión o `cursor`); 409 `provider_unavailable` si Cursor no está instalado o no tiene su key |
| `GET /api/projects/:id/sessions` | Lista las conversaciones del proyecto, la de actividad más reciente primero. Una conversación sin título toma el de su primer mensaje (primera línea, 60 caracteres) |
| `PATCH /api/sessions/:id` | Cambia el nombre de una conversación |
| `DELETE /api/sessions/:id` | Borra una conversación con sus mensajes y capturas; 409 `session_busy` si tiene un turno en curso o en cola. Sus sockets se cierran con el código 4404 y la PWA abre otra. Los archivos del proyecto no cambian |
| `GET /api/sessions/:id/messages` | Historial del chat |
| `POST /api/sessions/:id/stop` | Detiene el turno en curso (SIGINT al CLI) |
| `GET /api/tool-images/:id` | Una imagen que devolvió una herramienta (captura del navegador), con su tipo, `nosniff` y caché privada. 404 si no existe |
| `POST /api/projects/:id/workflows` | Inicia una feature Spec-Driven con su descripción y lanza su primera fase. 409 si ya hay una en curso en el proyecto o si el proyecto es de chat libre; 422 si `devpod.workflow.json` no es válido |
| `GET /api/projects/:id/workflows` | Features del proyecto, la más reciente primero |
| `GET /api/workflows/:id` | Fases, fase actual, estado, fases aprobadas y, en Implementación, las tareas de `tasks.md` |
| `POST /api/workflows/:id/run` | Ejecuta la fase actual; en Implementación, una tarea (`taskId`) o todas las pendientes una tras otra, con un commit por tarea |
| `POST /api/workflows/:id/approve` | Aprueba la fase y lanza la siguiente (si es opcional o de tareas, espera); con `skip` omite una fase opcional |
| `POST /api/workflows/:id/revise` | Repite la fase con tus comentarios: pide editar su archivo, sin empezar otra feature |
| `GET /api/workflows/:id/artifacts/:phase` | Archivo de una fase (`current` o su id), por ejemplo `spec.md`, `plan.md` o `tasks.md`, recortado a 512 KB |
| `DELETE /api/workflows/:id` | Descarta una feature que no está corriendo; sus archivos y commits quedan |
| `GET /api/projects/:id/diff` | Archivos cambiados desde el último commit publicado (`base_commit`), con +/− por archivo. Con varios repos, cada uno se mide contra su propia base: los archivos llevan `repo` y su ruta empieza con la carpeta del repo, y `repos` trae el resumen y la `version` de cada uno |
| `GET /api/projects/:id/diff/file?path=` | Diff unificado de un archivo de esa lista (recortado a 512 KB); la ruta es la de la lista, con la carpeta del repo si no es el principal |
| `GET /api/projects/:id/files?path=` | Explorador: una carpeta del proyecto (vacío, la raíz), con las carpetas primero y hasta 2.000 entradas. Nunca incluye `.git`; un enlace que sale del proyecto va como `blocked` |
| `GET /api/projects/:id/files/content?path=` | Contenido de un archivo: texto (recortado a 512 KB), imagen en base64 (hasta 5 MB) o `binary`. El texto trae `editable` (completo, UTF-8 válido, sin NUL) y `version` (tamaño y fecha de modificación) |
| `POST /api/projects/:id/files` | Crea un archivo vacío o una carpeta (F28): `{path, type: 'file' \| 'dir'}` → 201. Crea las carpetas del camino. Nunca reemplaza algo que existe (409 `already_exists`; un archivo en medio del camino da 400 `not_a_folder`) |
| `PATCH /api/projects/:id/files` | Renombra o mueve un archivo o carpeta (F28): `{path, to}`. El destino no puede existir (409) y su carpeta tiene que existir (404); una carpeta no puede ir dentro de sí misma, tampoco por un enlace (400 `invalid_move`). Un enlace se mueve como enlace |
| `DELETE /api/projects/:id/files?path=` | Borra un archivo, un enlace (no lo que apunta) o una carpeta con todo lo que tiene (F28) |
| `PUT /api/projects/:id/files/content` | Guarda el texto de un archivo que **ya existe** (F26): `{path, text, version, force?}`. Mismas comprobaciones de ruta que la lectura (`realPathInProject`: solo dentro del proyecto, nunca `.git`, ningún enlace que salga). Solo archivos normales, de texto UTF-8 completo y hasta 512 KB (413 `too_large`, 400 `not_editable`, 400 `invalid_content` si el texto trae NUL). Corre **dentro del turno de la cola del proyecto**: si hay un turno o un trabajo de git corriendo o esperando, responde 409 `project_busy` y no escribe. Si `version` ya no es la del archivo, 409 `file_changed` (salvo `force`). Escritura atómica: archivo temporal en la misma carpeta (`O_EXCL`, `O_NOFOLLOW`), mismos permisos, `fsync` y `rename`; conserva el BOM UTF-8 y los saltos de línea que llegan. Crear, renombrar y borrar son rutas aparte (F28, abajo). Después refresca el diff y avisa a los chats abiertos (el cambio aparece en Cambios y se publica igual). Tope del cuerpo: ~1 MB en esa ruta (el resto, 64 KB) |
| `GET /api/projects/:id/files/download?path=` | Descarga un archivo del proyecto tal cual (F25): `application/octet-stream` y `Content-Disposition: attachment` (con el nombre en ASCII y codificado, RFC 6266), sin límite de tamaño de la vista previa; se entrega en flujo, acotado al tamaño que se anunció. Pasa por las mismas comprobaciones que la lectura (`openInProject`): solo dentro de la carpeta del proyecto, nunca `.git`, ningún enlace que salga de la carpeta, solo archivos normales (una carpeta o un pipe dan 400 `not_a_file`). Los errores son JSON como en la lectura. Solo carpeta del proyecto en estado `ready` |
| `POST /api/projects/:id/discard` | Vuelve la carpeta al último commit publicado (también deshace commits de Claude). Recibe la `version` del diff revisado; 409 si cambió o si Claude está trabajando. Con `repo`, solo ese repo (y la `version` es la suya); las carpetas de los otros repos nunca se tocan |
| `POST /api/projects/:id/publish` | Commit de lo pendiente y push a la rama de preview. Recibe la `version` del diff revisado y el mensaje; 409 si el diff cambió, si Claude está trabajando o si la rama en GitHub tiene commits que no están aquí (nunca fuerza). Con varios repos, hace commit con el mismo mensaje y push en cada repo con cambios (o solo en `repo`), cada uno con su token y a su rama, y responde `repos` con el resultado de cada uno: si uno falla, los demás quedan publicados. Si solo un repo tenía cambios, su error es la respuesta, como con un repo. |
| `POST /api/projects/:id/sync` | Traer de GitHub: lee la rama de preview de cada repo con su token desde un repo temporal limpio. Responde `repos` (por repo: `up_to_date`, `fast_forwarded`, `needs_merge`, `no_remote_branch` o `failed`, con el commit de GitHub y cuántos commits faltaban), `sessionId` (la conversación donde Claude hace el merge, si hizo falta) y el diff. 409 si Claude está trabajando; con un solo repo, un fallo al leer GitHub es la respuesta (`fetch_rejected` o `fetch_failed`) |
| `GET /api/agents`, `POST /api/agents` | Agentes globales: lista (por nombre) y alta. Máximo 30; 409 `agent_exists` si el nombre ya existe |
| `PATCH /api/agents/:id`, `DELETE /api/agents/:id` | Edita (todo menos el nombre) o borra un agente |
| `GET /api/github/tokens`, `POST /api/github/tokens` | Tokens de GitHub guardados de quien pregunta: lista (sin su valor; con usuario de GitHub, vencimiento y proyectos que lo usan) y alta (`{token, name?}`, comprobado con GitHub) |
| `PATCH /api/github/tokens/:id`, `DELETE /api/github/tokens/:id` | Lo renueva (`{token}`: cambia también en los repos que lo usan si puede empujar ahí; `failed` nombra los demás) o lo borra (los repos conservan su copia). El de otra persona es 404 |
| `GET /api/github/tokens/:id/repos` | Repos donde su usuario puede escribir, sin los archivados, los de cambios más recientes primero (hasta 1000), y `login`, el usuario del token |
| `POST /api/github/tokens/:id/repos` | Crea un repo en GitHub con ese token (`{name, owner?, description?, private}`; sin `owner`, en la cuenta del token) con un README, y responde 201 con el repo. Pide al token Administration de escritura; 409 con `field: name` si GitHub rechaza el nombre |
| `GET /api/connectors`, `POST /api/connectors` | Conectores MCP de quien pregunta: lista (sin secretos) y alta (`template` `jira`, `gmail`, `http` o `command`; los dos últimos solo administradores). Máximo 20 por persona; 409 `connector_exists` si el nombre ya es suyo |
| `PATCH /api/connectors/:id`, `DELETE /api/connectors/:id` | Lo activa o lo apaga (`{enabled}`) o lo borra. El de otra persona es 404 |
| `POST /api/connectors/:id/probe` | Lo prueba: `{ok, tools, message}`. Una prueba a la vez por persona |
| `GET /api/orchestrations`, `POST /api/orchestrations`, `PATCH`/`DELETE /api/orchestrations/:id` | Orquestaciones globales (nombre único, descripción y diagrama). 422 `invalid_orchestration` con `errors` si el diagrama no es válido |
| `POST /api/projects/:id/orchestrations/:orchestrationId/run` | Corre una orquestación en el proyecto con una tarea: crea su conversación y lanza el primer paso. 409 si ya hay una corriendo |
| `GET /api/projects/:id/orchestration-runs`, `POST /api/orchestration-runs/:id/stop` | Las 20 últimas ejecuciones del proyecto con el estado y el resumen de cada paso; detener una |
| `GET /api/projects/:id/git` | Estado del menú Git de un repo (`?repo=`, el principal por omisión): rama actual (o `null` con HEAD suelto), `dirty`, `state` (`clean`, `rebasing`, `merging`), `stashes`, `canUndoCommit` y las ramas (locales y de `origin/*`, con ahead/behind). 409 mientras hay un turno |
| `POST /api/projects/:id/git` | Una operación del menú Git, por `op`: `fetch`, `checkout` (`branch`, `create`, `from`), `deleteBranch` (`force`), `pull` (`branch`, `mode: merge \| rebase`, `provider`; sin `repo`, en todos los repos con su rama de preview), `push` (`branch`, `force`), `rebase` (`onto`, `provider`), `stash` (`push` \| `pop`) y `undoCommit`. Responde `lines` (qué se hizo, en español), `failed`, `repos` (solo en `pull`), `sessionId` (la conversación donde la IA resuelve conflictos, o `null`) y el diff. Errores con código: `dirty_tree`, `operation_in_progress`, `detached_head`, `branch_exists`, `branch_not_found`, `not_merged`, `push_diverged`, `push_stale`, `push_rejected`, `stash_conflict`, `already_pushed`… Cualquiera con acceso al proyecto |
| `GET /api/projects/:id/publishes` | Historial de publicaciones (las 50 últimas): repo y su carpeta, commit, mensaje, rama, resultado del push (con el motivo si falló) y último estado del deploy. `canRollback` (subió bien, el repo tiene app, y no es la más nueva salvo que haya un rollback activo) y `rolledBack` (es la versión que Coolify sirve por un rollback) |
| `POST /api/projects/:id/publishes/:publishId/rollback` | Despliega en Coolify el commit de una publicación anterior (F30). No toca Git ni la carpeta del proyecto: pone `git_commit_sha` de la app de Coolify en ese commit (`PATCH /applications/{uuid}`) y pide el deploy (`/deploy?uuid=`), y sigue ese deploy. Solo vale una publicación **de este proyecto** que subió bien (el commit nunca viene del cliente) y de un repo con app de Coolify; pide la conexión guardada con permiso de escritura (409 `no_connection`). Si la publicación elegida es la más nueva del repo, vuelve a poner la app en `HEAD`. Responde `{repo, commit, mode: 'rollback' \| 'latest'}`. Cualquiera con acceso al proyecto, como Publicar |
| `GET /api/projects/:id/database` | La conexión PostgreSQL del proyecto (F32): host, puerto, base, usuario, TLS y `hasPassword`; nunca la contraseña |
| `PATCH /api/projects/:id/database` | Activa o desactiva el modo solo lectura (F33): `{readOnly}`. **Solo admins**. Viene activado |
| `PUT /api/projects/:id/database` / `DELETE` | Conecta, actualiza (con `readOnly`, por defecto `true`) o quita la conexión. **Solo admins**: apunta al servidor a una dirección de su propia red. Sin contraseña en la actualización, se conserva la guardada. Rechaza `localhost` y direcciones loopback, link-local o reservadas (400 `host_blocked`) |
| `POST /api/projects/:id/database/test` | Conecta y dice la versión, el usuario, y si el usuario es superusuario o puede escribir |
| `GET /api/projects/:id/database/tables` | Tablas y vistas (sin los esquemas del sistema), con filas estimadas y tamaño |
| `GET /api/projects/:id/database/table?schema=&name=&page=` | Columnas y una página de 100 filas de una tabla. El nombre solo se usa si el catálogo lo tiene, y va entre comillas |
| `POST /api/projects/:id/database/query` | `{sql, commit?}`. Una sola consulta de lectura (`SELECT`, `WITH`, `SHOW`, `EXPLAIN`, `TABLE`, `VALUES`) corre siempre en una transacción de solo lectura: 500 filas, 10 s, celdas de hasta 2000 caracteres. Todo lo demás (F33, F34) —sentencias que cambian datos, o un **script** de varias (hasta 50, partido por `;` fuera de textos, nombres, `$$` y comentarios)— solo corre con el modo solo lectura desactivado (409 `write_disabled`) y **para cualquiera con el proyecto** (no solo admins); va en una sola transacción (`BEGIN`/`COMMIT`, todas o ninguna) y **solo se guarda con `commit: true`**, si no se ejecuta y se deshace. Nunca `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` ni `COPY`, en ninguna sentencia (400 `not_allowed`). Responde `command`, `rowCount`, `committed` y, en un script, `statements` |
| `POST /api/projects/:id/database/table/row` | Cambia **una celda de una fila** (F34): `{schema, name, key, column, value, commit?}`. Solo con el modo desactivado y para cualquiera con el proyecto. El servidor comprueba en el catálogo que sea una tabla (no vista) con clave primaria, que `key` sea exactamente esa clave y que la columna exista y no sea de la clave; arma `UPDATE "s"."t" SET "c" = $1 WHERE "k" = $2...` con los valores como parámetros y exige que toque **exactamente una fila** (409 `row_mismatch`, y no se guarda nada). Sin `commit: true` se ejecuta y se deshace |
| `POST /api/projects/:id/publish/suggestion` | Mensaje de commit sugerido por Claude (`claude -p` sin herramientas ni sesión) a partir del diff |
| `GET /api/projects/:id/context` | El contexto del proyecto para la IA (F39): `{text, updatedAt}`. Cualquiera con el proyecto |
| `PUT /api/projects/:id/context` | `{text}` (hasta 20 000 caracteres): lo guarda y reescribe los archivos de Claude y de Cursor. Dueño y admins |
| `POST /api/projects/:id/context/proposal` | Un borrador escrito por Claude tras leer el proyecto; no lo guarda. Dueño y admins; uno a la vez por proyecto |
| `GET /api/version` | **Pública.** Las versiones del front que se sirve y del servidor, el commit corto y cuándo se construyó (F36). Cualquier otra ruta `/api/*` responde 426 a una PWA de otra versión |
| `GET /api/status` | Estado del pod para la PWA: fecha de vencimiento del token de Claude y días que faltan, y uso de la suscripción (`claudeUsage`: sesión de 5 horas y semana, con su hora de reinicio; `null` hasta el primer turno). Con `providers`: la lista de proveedores del pod con `installed` y `configured` (F22) |
| `GET /api/claude/session` | Solo admins. De dónde viene el token de la suscripción (`login`, `environment` o `none`), su vencimiento y el estado del inicio de sesión (`idle`, `starting`, `awaiting_code` con el enlace, `verifying`, `done`, `failed`). Nunca incluye el token ni lo que imprime el CLI |
| `POST /api/claude/login` | Solo admins. Lanza `claude setup-token` y responde 202 con el estado; el enlace aparece en `awaiting_code`. 409 si ya hay uno en curso |
| `POST /api/claude/login/code` | Solo admins. Recibe `{code}` (el código que muestra Claude: letras, números y `_-#.~%+/=:`; 400 si trae algo más, porque se escribe en una terminal) y lo entrega al CLI. 409 si no se espera un código |
| `DELETE /api/claude/login` | Solo admins. Cancela el inicio de sesión y detiene el CLI |
| `DELETE /api/claude/token` | Solo admins. Olvida el token guardado desde la app y vuelve a usar el de la variable, si la hay. 409 mientras se verifica un código |
| `GET /api/cursor/session` | Solo admins. Si `cursor-agent` está instalado en el pod, de dónde viene la API key (`saved`, `environment` o `none`), si hay una sesión iniciada con la cuenta (`signedIn`) y el estado del inicio de sesión (`login`: `idle`, `starting`, `awaiting_approval` con el enlace, `done` o `failed`). Nunca incluye la key ni los archivos de la sesión |
| `PUT /api/cursor/key` | Solo admins. Recibe `{key}` (sin espacios), la guarda cifrada y la prueba con `cursor-agent status`. Responde `{session, check}` con `check` `ok`, `failed` o `unavailable`; la key queda guardada en los tres casos |
| `DELETE /api/cursor/key` | Solo admins. Olvida la key guardada; si el pod tiene `CURSOR_API_KEY` se usa esa |
| `POST /api/cursor/login` | Solo admins. Lanza `cursor-agent login` y responde 202 con la sesión; el enlace aparece en `login.status` `awaiting_approval`. 409 si ya hay uno en curso o si Cursor no está instalado |
| `DELETE /api/cursor/login` | Solo admins. Cancela el inicio de sesión y detiene la CLI |
| `DELETE /api/cursor/account` | Solo admins. Cierra la sesión de la cuenta (`cursor-agent logout`) y borra la marca; no toca la API key. 409 mientras hay un inicio de sesión en curso |
| `GET /api/coolify/connection` | Solo admins. Si hay conexión con Coolify, de dónde viene (`saved`, `environment` o `none`), su dirección y si puede crear cosas (`canWrite`: solo la guardada desde la app). Nunca incluye el token |
| `PUT /api/coolify/connection` | Solo admins. Recibe `{url, token}`, los comprueba contra Coolify (lista los servidores) y, solo si funcionan, los guarda cifrados. 502 con el mensaje de Coolify si los rechaza |
| `DELETE /api/coolify/connection` | Solo admins. Borra la conexión guardada; las variables `COOLIFY_API_*`, si existen, vuelven a usarse |
| `GET /api/coolify/options` | Solo admins. Lo que ofrece Coolify: servidores, proyectos con sus entornos y GitHub Apps. 409 `no_connection` sin conexión guardada |
| `POST /api/projects/:id/coolify/proposal` | Solo admins. Recibe `{repoId}`: Claude, sin herramientas, lee el árbol de archivos y los archivos clave del repo y propone nombre, tipo de build, puerto, carpeta, variables y bases de datos. La respuesta se valida; 502 si no es una propuesta válida Acepta `help` (texto de ayuda, máximo 2000 caracteres; 400 con `field: "help"` si se pasa) y la propuesta puede traer `dockerfileLocation` o `dockerComposeLocation` |
| `POST /api/projects/:id/coolify/provision` | Solo admins. Recibe el plan confirmado (servidor, proyecto y entorno de Coolify, cómo lee el repo, build, puerto, dominio, variables, bases de datos) y lo crea paso a paso. Responde `{ok, appUuid, url, deployStarted, steps}`; 409 si el repo ya tiene app o ya se está creando una El plan acepta `dockerfileLocation` (con el build `dockerfile`) y `dockerComposeLocation` (con `dockercompose`): rutas dentro de la carpeta del repo que empiezan con `/` (sin `..`). Solo se mandan a Coolify (`dockerfile_location`, `docker_compose_location`) para el build que las usa y cuando no son las de siempre (`/Dockerfile`, `/docker-compose.yaml`) |
| `GET /api/push/key` | Clave pública VAPID para suscribir el navegador a notificaciones |
| `POST /api/push/subscriptions` / `DELETE` | Suscribe (o quita) este navegador; solo se aceptan servicios push conocidos (FCM, Mozilla, Apple, Windows) |
| `POST /api/push/test` | Manda un aviso de prueba a los navegadores suscritos |
| `GET /api/projects/:id/deploy` | Estado del último deploy en Coolify y URL: `unconfigured`, `none`, `building`, `running`, `failed` o `unknown` (Coolify no respondió; trae el motivo). Con `?repo=<id>`, el de la app de ese repo del workspace (la respuesta trae `repo`) |

### Eventos por WebSocket

Un WebSocket por chat abierto: `GET /api/sessions/:id/ws`. Cada frame es un objeto JSON validado con zod en `packages/shared/src/ws.ts`. Al conectar, el servidor manda un `snapshot` con el historial guardado y el turno en curso; si la conexión se cae, la PWA se reconecta y recibe otro `snapshot`. Los eventos del CLI (`session_init`, `text_delta`, `tool_use`...) viajan dentro de un frame `stream` con el `turnId` del turno. El servidor hace ping cada 30 s y cierra al cliente que no responde o que se atrasa más de 4 MB. En cada ping vuelve a comprobar el acceso con las cabeceras con que se abrió el socket, y al hacer logout lo comprueba en el momento: si la sesión o el token de Access ya no valen, cierra con el código `4401` y la PWA muestra el login en vez de reconectar. Los `input` de las herramientas viajan y se guardan recortados a 2000 caracteres por campo (`clipToolInput`).

| Evento | Dirección | Contenido |
| --- | --- | --- |
| `user_message` | PWA → servidor | Texto del mensaje |
| `stop` | PWA → servidor | Detiene el turno en curso de la sesión |
| `snapshot` | Servidor → PWA | Primer frame: sesión, historial y `runningTurnId` |
| `turn_queued` / `turn_started` | Servidor → PWA | El turno entró a la cola del proyecto (con su posición) o empezó |
| `message` | Servidor → PWA | Mensaje guardado en el historial (una herramienta se reenvía con su resultado) |
| `turn_finished` | Servidor → PWA | Estado final del turno (`completed`, `failed`, `stopped`, `sandbox_unavailable`), sin stderr |
| `error` | Servidor → PWA | Mensaje inválido o rechazado, con texto en español |
| `session_init` | Servidor → PWA | Inicio del turno: modelo, versión del CLI, sandbox activo, `apiKeySource` (`none` = suscripción) |
| `text_delta` | Servidor → PWA | Fragmento de respuesta en streaming |
| `tool_use` | Servidor → PWA | Herramienta, archivo o comando que usa Claude, con un resumen de una línea |
| `tool_result` | Servidor → PWA | Resultado de la herramienta (salida truncada a 4000 caracteres, error o no) |
| `permission_denied` | Servidor → PWA | Acción bloqueada por las reglas, para que la autorices y reintentes |
| `sandbox_unavailable` | Servidor → PWA | Bash no pudo iniciar el sandbox: todos los comandos fallarán hasta arreglar el pod |
| Aviso `auth_failed` | Servidor → PWA | El CLI falló por autenticación (`api_retry` con 401 o `Failed to authenticate`): un admin inicia sesión de nuevo en «Sesión de Claude», o renueva el token con `claude setup-token` y lo actualiza en Coolify |
| `api_retry` | Servidor → PWA | Reintento de la API de Anthropic (intento, espera, código) |
| `rate_limit` | Servidor → PWA | Estado de la cuota de la suscripción (permitido o no, cuándo se renueva) y uso de las ventanas de 5 horas y 7 días. El servidor guarda el último en `app_settings` para `GET /api/status` |
| `turn_result` | Servidor → PWA | Fin del turno, costo estimado, session\_id |
| `diff_updated` | Servidor → PWA | Resumen de archivos cambiados (+/− por archivo) |
| `deploy_status` | Servidor → PWA | Cada cambio del deploy de una publicación (building, running o failed) con la URL, a todas las sesiones del proyecto. En un workspace, cada repo con app de Coolify tiene el suyo, marcado con `repo` |
| `workflow_updated` | Servidor → PWA | Cada cambio de una feature Spec-Driven (fase, estado, tareas), a todas las sesiones del proyecto |

### Decisiones de diseño

- **Un turno a la vez por proyecto:** evita que dos procesos editen los mismos archivos; proyectos distintos sí corren en paralelo.
- **Todo lleva `projectId`:** rutas, eventos y consultas; `paths.ts` rechaza cualquier ruta fuera de la carpeta del proyecto.
- **Permisos por reglas, no por prompts:** en `-p` no hay quién responda, así que `claude-settings.json` permite `Edit`, `git` y `graphify` y bloquea `git push` (el push lo hace solo el botón Publicar). La imagen lo instala como managed settings en `/etc/claude-code/managed-settings.json`: así no lo tapa el volumen `/home/dev/.claude` ni lo relaja el `.claude/settings.json` de un repo clonado.
- **El diff sale de git, no del chat:** muestra también los cambios que hacen formateadores o scripts. Se mide contra `projects.base_commit`, el último commit publicado (al crear el proyecto, el HEAD que dejó el alta): así incluye los commits que haga Claude, los cambios en staging y los archivos nuevos, y no lo que ignora `.gitignore` (como `graphify-out/`). Corre con `runGit`, `--no-ext-diff --no-textconv`, rutas literales y sin locks opcionales, y siempre en el turno de la cola del proyecto (nunca al lado de un turno de Claude).
- **Una sola PWA para escritorio y celular:** el mismo código cambia de diseño con breakpoints de Tailwind (`lg:` para 3 columnas).

### Interfaz en escritorio y celular

| Pantalla | Escritorio (≥ 1024 px) | Celular |
| --- | --- | --- |
| Proyectos | Columna izquierda fija | Pantalla inicial con lista y botón Nuevo proyecto |
| Chat | Columna central | Pestaña Chat |
| Cambios (diff) | Columna derecha, diff lado a lado | Pestaña Cambios, diff unificado |
| Publicar y preview | Barra superior del proyecto | Botón fijo abajo y pestaña Preview |
| Configuración (F40) | Botón bajo la lista de proyectos; lista de secciones a la izquierda y la sección abierta al lado | Botón de la cabecera de la lista; la lista de secciones y, al tocar una, la sección con su flecha de vuelta |

- El servidor sirve la PWA compilada (`apps/web/dist`) en el mismo origen que la API: cada archivo es una ruta pública (sin datos), el HTML lleva CSP estricta (con `wss://<host>` explícito en `connect-src`, porque Safari anterior a 15.4 no lo cuenta como `'self'`) y los bundles con hash se cachean para siempre. El renderizador de Markdown va en un chunk aparte que se carga después del primer render (mientras tanto el texto se ve plano). Todo lo demás, `/api` incluido, pasa por el control de acceso.
- **Una sola Configuración (F40):** todo lo que no es de un proyecto está en `#/settings` y `#/settings/<sección>`, en un orden fijo (`settings/sections.ts`): Cuenta (Mi cuenta, GitHub, Conectores), Inteligencia artificial (Claude, Cursor, Agentes, Orquestaciones), Despliegue (Coolify), Acceso (Personas) y Acerca de (Versión). Cada sección monta la pantalla que ya existía; las de solo admins (`admin: true` en la lista) no se muestran a un miembro ni se abren por su dirección (cae a la lista, o a Mi cuenta en escritorio). Las direcciones anteriores (`#/github`, `#/claude`, `#/coolify`, `#/cursor`, `#/users`, `#/connectors`, `#/agents[/orchestrations]`) se leen como la sección que les toca. Los ajustes de **un proyecto** siguen en Editar proyecto (`#/p/<id>/edit`), con un acceso directo al último proyecto abierto. La seguridad no cambia: cada ruta de la API conserva su política.
- La navegación vive en el hash (`#/`, `#/new`, `#/settings`, `#/p/<id>/chat|changes|preview`), así funcionan el botón Atrás y las recargas sin rutas de fallback en el servidor.
- Se monta un solo layout a la vez (`matchMedia` con el mismo corte que `lg:`, 1024 px), para que un chat nunca abra dos WebSockets.
- En escritorio, las columnas se minimizan, se maximizan (chat y panel) y cambian de ancho arrastrando el borde. Se guarda en el `localStorage` del navegador. Una columna minimizada sigue montada, para no cortar el WebSocket del chat ni recargar la preview.
- En el celular, el botón Publicar queda fijo abajo en las pestañas Cambios y Preview; en Chat ese lugar es del cuadro de mensaje.
- Instalable: manifest, íconos y un service worker (`/sw.js`) que guarda el HTML y los bundles para abrir sin conexión; nunca guarda `/api` ni el WebSocket, así que ningún dato de proyectos queda en la caché del navegador.

## Lo que necesitas

Ya tienes el servidor con Coolify y la cuenta de Claude; falta la imagen del pod, credenciales y dos dominios.

### Cuentas y credenciales

- [ ] Plan de Claude Pro, Max, Ultra, Team o Enterprise (el token de `claude setup-token` lo exige)
- [ ] Token OAuth de la suscripción: o inicias sesión desde la app (pantalla «Sesión de Claude», solo admins), o lo generas con `claude setup-token` y lo guardas como secreto `CLAUDE_CODE_OAUTH_TOKEN` en Coolify (dura un año; anota su vencimiento en `CLAUDE_TOKEN_EXPIRES_AT`)
- [ ] Token de GitHub de grano fino (fine-grained) con permiso Contents de lectura y escritura: uno guardado por cuenta u organización, o uno por proyecto, solo para su repo. Para crear repos desde DevPod, además Administration de lectura y escritura y acceso a All repositories
- [ ] Token de API de Coolify: de solo lectura (`read`) en `COOLIFY_API_TOKEN` para seguir los deploys, y, si quieres crear apps y bases de datos desde la app, otro con `read`, `write`, `deploy` y `read:sensitive` que un admin pega en la pantalla «Coolify» (se guarda cifrado en la base)
- [ ] Cuenta de Tailscale o Cloudflare Zero Trust, si usas esa capa de acceso
- [ ] Para entrar con código por correo: una cuenta de Resend con tu dominio verificado (registros DNS que indica Resend) y una API key con permiso de envío (`Sending access`)

### Imagen del pod (Dockerfile)

| Software | Para qué |
| --- | --- |
| Node 22 | Backend y build de la PWA |
| Claude Code CLI | El agente |
| Python 3.11.5+ y `graphifyy` | Graphify (Debian trixie trae 3.13) |
| uv y `specify-cli` (GitHub Spec Kit) | Flujo Spec-Driven, en una versión fijada |
| git, openssh-client | Diff, commit y push |
| ripgrep, jq | Herramientas que Claude usa al trabajar |
| bubblewrap, socat | Sandbox del CLI en Linux; sandbox y puentes por socket de las apps y del navegador (Fase 7) |
| Playwright MCP y Chromium | Navegador headless con el que Claude prueba la app (versión fijada en `PLAYWRIGHT_MCP_VERSION`; Chromium en `/opt/ms-playwright`) |
| `mcp-email-server` | Servidor MCP del conector de Gmail (IMAP y SMTP), fijado en `MCP_EMAIL_SERVER_VERSION` |
| `mise` | Runtimes por proyecto (binario fijado con su SHA-256); los runtimes van al volumen en `/workspace/tools/mise` |
| Usuario sin root | Que el CLI no corra como root |

### Configuración en Coolify

| Servicio | Dominio de ejemplo | Configuración clave |
| --- | --- | --- |
| Pod de desarrollo (uno) | `dev.tudominio.cl` | Volumen en `/workspace` y otro en `/home/dev/.claude`; secretos; 1 réplica; la app escucha en el 3000 dentro del contenedor; el proxy de Coolify entra por el dominio, y en el host solo se publica `127.0.0.1:3006` (loopback, para un túnel o proxy del mismo servidor; nunca en una interfaz pública); `security_opt: seccomp=unconfined`, `apparmor=unconfined` y `systempaths=unconfined` para los sandboxes |
| App de preview (una por proyecto) | `<proyecto>.preview.tudominio.cl` | Conectada al repo del proyecto, rama `preview`, auto deploy por webhook |

### Variables de entorno del pod

| Variable | Ejemplo |
| --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN` | Opcional si inicias sesión desde la app: token de `claude setup-token`. El que se guarda desde la app tiene prioridad sobre esta variable |
| `CLAUDE_TOKEN_EXPIRES_AT` | Opcional. Día en que vence el token de la variable (`AAAA-MM-DD`, un año después de generarlo): la PWA avisa cuando faltan 30 días o menos. Un token guardado desde la app lleva su propia fecha |
| `MASTER_KEY` | Clave de 32 bytes para cifrar los tokens de GitHub de cada proyecto |
| `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL` | Autor de los commits |
| `SOURCE_COMMIT` | Solo al construir la imagen (`ARG`, lo da Coolify): el commit que se despliega, para el sello de versión (F36). Sin él, `unknown` |
| `COOLIFY_API_URL`, `COOLIFY_API_TOKEN` | Estado de los deploys. Opcionales, pero van juntas: la dirección de Coolify (con o sin `/api/v1`) y un token de solo lectura (`read`). Sin ellas la preview sale como "Sin Coolify". Una conexión guardada desde la app (pantalla «Coolify») tiene prioridad sobre estas variables y es la única con la que se crean cosas |
| `APP_PASSWORD`, `RESEND_API_KEY` o `CF_ACCESS_AUD` | Acceso a la PWA (al menos una). Cloudflare se exige además de la sesión; contraseña y código por correo son dos formas de abrir sesión. `APP_PASSWORD` necesita 12 caracteres o más |
| `RESEND_API_KEY`, `MAIL_FROM` | Envío de los códigos con Resend, juntas: la API key (`re_...`, secreto de Coolify) y el remitente en un dominio verificado en Resend, por ejemplo `DevPod <devpod@tudominio.cl>` |
| `ADMIN_EMAILS` | Correos separados por comas que son administradores siempre; con `RESEND_API_KEY` y sin `APP_PASSWORD` hace falta al menos uno |
| `CF_ACCESS_TEAM_DOMAIN` | Dominio del equipo de Cloudflare Zero Trust (`miequipo.cloudflareaccess.com`), obligatorio con `CF_ACCESS_AUD` |
| `PUSH_SUBJECT` | Opcional. Contacto que ven los servicios push en el token VAPID: `mailto:tu@correo` o `https://dev.tudominio.cl` (por defecto `mailto:devpod@example.com`) |
| `TRUST_PROXY_HOPS` | Proxies delante del servidor (por defecto `1`, el Traefik de Coolify). El límite de logins cuenta por la IP que vio el proxy más lejano en el que se confía; `0` si el servidor recibe conexiones directas |
| `DEVPOD_DEV_TOOLS` | `on` en la imagen: Claude recibe las herramientas para levantar las apps y probarlas (F7). `off` las quita |
| `PLAYWRIGHT_MCP_CLI`, `PLAYWRIGHT_BROWSERS_PATH` | Los fija la imagen: el MCP de Playwright y su Chromium. Sin ellas no hay navegador |
| `MISE_DATA_DIR` | Lo fija la imagen (`/workspace/tools/mise`): runtimes por proyecto. Sin ella no se instalan |
| `MISE_BIN` | Binario de `mise`, ruta absoluta (por defecto `/usr/local/bin/mise`) |

El link del repo, el token y el UUID de Coolify de cada proyecto se cargan desde la interfaz, no como variables.

No definas `ANTHROPIC_API_KEY` en el pod: en `-p` se usa siempre y reemplaza a la suscripción. Tampoco uses `--bare`, que no lee el token OAuth ni carga la skill de Graphify.

### Recursos del servidor

- 2 vCPU y 4 GB de RAM libres para el pod, más lo que pida el build de la preview
- 10 GB de disco para el workspace y las dependencias

## Seguridad

La PWA puede ejecutar comandos en tu servidor, así que trata su acceso como si fuera SSH.

- **Acceso:** la PWA solo es accesible por Tailscale o detrás de Cloudflare Access; nunca abierta a internet con solo una contraseña.
- **Control en el backend:** el servidor no arranca sin `APP_PASSWORD`, `RESEND_API_KEY` ni `CF_ACCESS_AUD`. Toda ruta de la API, incluidas las desconocidas, y el WebSocket responden 401 sin acceso; solo `/api/health` (healthcheck de Docker), `/api/version` (los números de versión, F36) y el login quedan fuera, y el login igual exige Cloudflare si está activo. Con contraseña, la cookie es `HttpOnly`, `Secure` y `SameSite=Strict`, dura 30 días y en SQLite solo queda un HMAC del token (con `MASTER_KEY` y la contraseña: cambiar cualquiera cierra todas las sesiones); los intentos fallidos se limitan a 10 cada 15 minutos por IP de cliente (detrás de `TRUST_PROXY_HOPS` proxies) y a 100 cada 15 minutos entre todas, para que alguien probando desde fuera no deje afuera al dueño. Con código por correo, la sesión es la misma cookie y en SQLite queda un HMAC del token con una clave derivada de `MASTER_KEY`; cada sesión tiene su usuario, y quitar a una persona borra sus sesiones y cierra sus sockets. El código sale de `crypto.randomInt`, se guarda solo como HMAC (con otra clave derivada de `MASTER_KEY`), hay uno pendiente por correo y el correo lleva solo el código. El correo se envía sin esperar la respuesta de Resend, para que el tiempo de respuesta no delate si un correo tiene acceso; si el envío falla, el código se borra y el log anota el estado HTTP y el nombre del error de Resend, nunca la clave ni el código. La PWA muestra las iniciales de cada persona. Con Cloudflare se valida la firma RS256, el emisor y el AUD del JWT de `Cf-Access-Jwt-Assertion`. Las peticiones que no son GET y el WebSocket se rechazan con 403 si el navegador indica otro origen.
- **Acceso por proyecto:** `auth/access.ts` tiene la tabla de reglas de todas las rutas `/api` (pública, cualquier sesión, solo administradores, o el proyecto que nombra un parámetro, para usarlo o para administrarlo). Una ruta sin regla impide que el servidor arranque. Un proyecto ajeno responde 404 igual que uno que no existe, también en el WebSocket, y cada nueva comprobación del socket (ping, logout, cambio de personas o de compartidos) vuelve a mirarlo: si la persona perdió el proyecto, el socket se cierra con `4410`.
- **Aislamiento:** el pod no monta el socket de Docker ni volúmenes de otros servicios de Coolify.
- **Usuario sin root** dentro del contenedor y sandbox del CLI activado en `claude-settings.json`. Las reglas `Read(...)` no frenan un `cat` por Bash: el límite real de lectura lo pone el sandbox. El sandbox (bubblewrap) bloquea la lectura de `/workspace/projects`, `/workspace/data` y `/home/dev/.claude`, y el runner reabre en cada turno solo la carpeta del proyecto con `--settings` (`sandbox.filesystem.allowRead`). Si el sandbox no arranca, el CLI no corre (`failIfUnavailable`).
- **Seccomp y AppArmor del pod:** bubblewrap necesita namespaces de usuario, que el seccomp por defecto de Docker bloquea, y operaciones de `mount`, que el perfil AppArmor `docker-default` prohíbe (en hosts con AppArmor, como el servidor de Coolify). El pod corre con `security_opt: [seccomp=unconfined, apparmor=unconfined, systempaths=unconfined]` y el CLI con `enableWeakerNestedSandbox`. `systempaths=unconfined` quita las rutas de `/proc` que Docker tapa: sin eso, los sandboxes de las apps y del navegador (F7) no pueden montar su propio `/proc`; el usuario sin root igual no lee las rutas sensibles de `/proc` del host. Es una concesión aceptada para uso personal: el contenedor pierde esos dos filtros frente al host a cambio de que Claude no lea otros proyectos; quedan el usuario sin root, sin socket de Docker y el sandbox. Para más usuarios, la fase 5 reemplaza `apparmor=unconfined` por un perfil AppArmor propio que solo permita lo que necesita bubblewrap.
- **`git push` bloqueado en dos capas:** reglas de permisos (incluido `git * push*`) y, sobre todo, que el proceso `claude` nunca tiene credenciales de GitHub ni acceso de red a github.com desde el sandbox.
- **Credenciales mínimas:** los tokens de GitHub se guardan cifrados y solo los usa el servidor. Cada persona puede guardar los suyos para varios proyectos (`#/github`): es más cómodo, pero un token guardado alcanza todos los repos que se le dieron en GitHub; para aislar un repo, se pega un token solo para él. Nadie ve ni usa los de otra persona. Crear repos desde DevPod pide además Administration de escritura y acceso a todos los repos, un permiso que también permite borrarlos: es opcional, y el servidor solo lo usa para crear. La PWA explica los permisos mínimos en un modal. El token de Coolify es de solo lectura.
- **Push controlado:** `git push` está bloqueado para Claude; solo el servidor empuja. **Publicar** empuja a `preview` (y a la rama de la feature). Desde F42, el **menú Git** también empuja **cualquier rama** del repo de GitHub del proyecto (cambio de regla aprobado por el usuario): sin forzar solo fast-forward, y forzado solo con `--force-with-lease`. Lo hace quien tenga acceso al proyecto, con el mismo token y por el mismo repo temporal limpio; Claude y Cursor siguen sin credenciales ni red hacia GitHub.
- **Git del servidor endurecido:** el servidor y `claude` corren con el mismo usuario, y Claude puede escribir el `.git` del proyecto. Todo git que corre el servidor (`git/exec.ts`, `runGit`) ignora la configuración global y de sistema (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`) y desactiva hooks, fsmonitor y credential helpers (`-c core.hooksPath=/dev/null` y similares); con token, además corre sin `HOME`. El script de `GIT_ASKPASS` está en la imagen como root (`/usr/local/libexec/devpod/git-askpass`), así que ese usuario no puede reemplazarlo. Sobre la carpeta de un proyecto, además (`git/project.ts`): anula cada filtro `clean`/`smudge` que declare su configuración, fija `GIT_DIR` y `GIT_WORK_TREE`, exige que `.git` sea una carpeta real y apaga la firma de commits y los submódulos. Para Publicar, el push no sale de la carpeta del proyecto, donde `.git/config` (por ejemplo `url.*.insteadOf`) podría desviarlo: sale de un repo temporal limpio que trae los commits del proyecto sin token.
- **Base de datos del proyecto (F32, F33):** DevPod se conecta a un PostgreSQL de la red interna de Coolify desde el servidor; Claude no tiene esta conexión. **Por defecto solo lee.** Desde F33 un admin puede **desactivar el modo solo lectura** de un proyecto: entonces **solo los admins** ejecutan sentencias que cambian datos, una por consulta y en una transacción que el panel maneja (sin `BEGIN`/`COMMIT`/`COPY` del usuario), con commit explícito (sin él, se ejecuta y se deshace) y confirmación en la PWA; las sentencias de lectura siguen yendo por la conexión de solo lectura (`default_transaction_read_only=on`, `BEGIN READ ONLY`) en cualquier modo. Desde F34 **escribir no es de admins**: con el modo desactivado, cualquiera con el proyecto ejecuta sentencias y scripts (una transacción, todo o nada, partidos con el mismo `splitStatements` que usa la PWA, en `packages/shared`) y edita celdas (una fila por clave primaria, con parámetros y exactamente una fila afectada); solo conectar, editar la conexión y mover el interruptor son de admins. Cada escritura deja una línea en el log sin el texto de la consulta. Esta decisión cambia la regla anterior («DevPod nunca escribe en la base de datos»), que se mantiene como valor por defecto. Las reglas: la contraseña se cifra con `MASTER_KEY` (AAD `database:<proyecto>`) y nunca sale en una respuesta, un log ni un error (`scrub`); solo los admins fijan la dirección (si no, cualquier miembro podría usar el servidor para sondear la red interna), que nunca puede ser el pod mismo (`127.x`, `localhost`), una dirección link-local ni de metadatos, y se comprueba **todo lo que resuelve el nombre** y se conecta a la dirección comprobada (no al nombre de nuevo). Cada consulta corre en `BEGIN READ ONLY`, siempre con `ROLLBACK`, por el protocolo extendido con un cursor (que no admite dos sentencias en un texto, así que un `COMMIT; ...` no sale de la transacción), con `statement_timeout`, tope de filas y celdas cortadas; además solo se aceptan textos que empiezan con una palabra de lectura. La red es un requisito del despliegue: el pod tiene que estar en la misma red de Docker que la base de datos. **Sin verificar contra un PostgreSQL real.**
- **Explorador de archivos:** lee, deja descargar un archivo (F25), **guardar el texto de un archivo que ya existe** (F26, editor CodeMirror 6 en la PWA) y, desde F28, **crear, renombrar/mover y borrar archivos y carpetas**; solo quien tiene el proyecto. Crear, mover y borrar tienen las mismas reglas que guardar: van por la cola del proyecto (409 `project_busy` mientras hay un turno), cada ruta se resuelve con `projects/paths.ts` (la carpeta más cercana que existe se comprueba como una lectura: dentro del proyecto, nunca `.git`, ni por un enlace), y nunca reemplazan algo que existe. Un enlace se borra o se mueve como enlace: nunca se sigue para borrar lo que apunta. **Carpetas protegidas:** las de los repos del proyecto (`principal_folder` y `project_repos.slug` no eliminados), `specs`, `graphify-out` y `node_modules` no se crean, renombran ni borran desde aquí (romperían el proyecto); dentro de un repo todo es posible. No se puede tocar la carpeta del proyecto ni `.git`. El borrado de una carpeta es recursivo y la PWA pide confirmar; en Cambios sale como borrado y se puede descartar. Guardar nunca corre mientras hay un turno de Claude en ese proyecto (va por la misma cola) y no pisa un archivo que cambió desde que se abrió. Un archivo editado es un cambio como cualquier otro: lo ve Cambios y solo Publicar lo sube. Cada ruta pasa por `projects/paths.ts`, que sigue los enlaces y rechaza lo que sale de la carpeta del proyecto o cae en `.git`; al abrir un archivo comprueba otra vez qué se abrió (`/proc/self/fd`), por si Claude cambió un enlace entremedio. El contenido se muestra como texto, nunca como HTML del archivo. Muestra también los `.env` del proyecto.
- **Secretos fuera del repo:** variables en Coolify y `.env` en `.gitignore`. Claude lee lo que haya en el workspace, así que no guardes ahí claves de producción.
- **Token OAuth:** guárdalo como secreto de Coolify, o inicia sesión desde la app (solo admins), que lo guarda cifrado con `MASTER_KEY` en la base y nunca lo devuelve ni lo escribe en los logs. Si se filtra, revócalo y genera otro.
- **Conectores:** cada persona solo ve y usa los suyos, y la API nunca devuelve un secreto. Los secretos van cifrados en SQLite y, durante un turno, en un archivo de `/workspace/data/tmp` que el sandbox de Bash no lee; nunca en `argv`, en el entorno de `claude` ni en los logs. Un servidor MCP corre fuera del sandbox de Bash (lo lanza el CLI), así que agregar uno por URL o por comando queda para los administradores; Jira y Gmail apuntan a servidores fijos. Claude puede usar las herramientas de un conector de la persona que escribe con lo que diga el contenido que lea (correos, tickets): un correo malicioso puede pedirle cosas, así que Gmail no envía salvo a los destinatarios permitidos y nunca borra.
- **Notificaciones push:** el aviso viaja cifrado de punta a punta por el servicio push del navegador (Google, Apple o Mozilla) y solo dice el proyecto y cómo terminó el turno, nunca texto del chat. El servidor solo envía a hosts de esos servicios (una suscripción no puede apuntarlo a otra dirección), guarda la clave privada VAPID cifrada con `MASTER_KEY` y olvida las suscripciones que el servicio da por caducadas (404/410). El service worker no muestra el aviso si la app está abierta y visible.

## Tema de día y de noche

El tema vive en el cliente. `theme.css` define los tokens de la paleta (día en `:root`, noche en `html.dark`) y `theme-bridge.css` hace que las escalas `zinc`, `emerald` y `sky` de Tailwind v4 apunten a ellos, de modo que las clases de los componentes no cambian. `theme.ts` guarda `system | light | dark` en `localStorage` (`devpod-theme`; «sistema» es no tener la clave), alterna `html.dark` y el `theme-color`. Como la CSP exige `script-src 'self'`, el tema inicial lo aplica `public/theme-init.js`, un script externo en la cabecera, antes del primer pintado; el service worker lo sirve cache-first. No se guarda en el servidor: es una preferencia del navegador.

## Plan por fases

El MVP (fases 0 a 2) ya permite programar desde el celular y ver el resultado desplegado.

1. **Fase 0, el pod a mano:** Dockerfile con Claude Code, Graphify y Spec Kit, volumen, token OAuth. Pruebas `claude -p` y `/speckit-specify` por la terminal de Coolify. Listo cuando Claude edita un repo y consulta el grafo.
2. **Fase 1, proyectos y chat:** alta de proyectos con link y token de GitHub, clonado, cola por proyecto, chat en streaming con `--resume`. Interfaz responsive desde el inicio. Listo cuando conversas en dos proyectos desde el celular y el escritorio.
3. **Fase 2, diff y publicar:** panel de diff, Descartar, Publicar al repo de cada proyecto, estado del deploy y link. Listo cuando un cambio pedido en el chat aparece desplegado.
4. **Fase 3, Spec-Driven:** modo de flujo por proyecto, stepper de fases, panel Specs, aprobar o repetir fase, implementación por tarea. Listo cuando una feature pasa de `spec.md` a preview sin salir de la app.
5. **Fase 4, comodidad:** historial de publicaciones, rebuild de Graphify tras publicar, notificaciones push al terminar un turno, flujos propios con `devpod.workflow.json`.
6. **Fase 5, aislamiento y equipo:** un contenedor por proyecto, PR automático de la rama de la feature a `main`, una preview por feature.

## Riesgos y límites

| Riesgo | Efecto | Mitigación |
| --- | --- | --- |
| Política de uso de la suscripción | Anthropic no permite ofrecer el login de claude.ai en productos de terceros sin aprobación, y con varias personas (F11) todas usan la suscripción del pod | Revisar los términos del plan antes de invitar a otras personas; si lo usa un equipo, pasar a un plan que lo permita (Team o API) es una decisión aparte, que hoy choca con la regla de no definir `ANTHROPIC_API_KEY` |
| Límites del plan | Los turnos descuentan de tu cuota; si se agota, el chat se detiene | Mostrar el error en la PWA; elegir modelo por tarea |
| Sin prompts interactivos en `-p` | Una acción no permitida se deniega en vez de preguntar | Mostrar `permission_denied` y ajustar reglas desde la PWA |
| Token vence en un año | El agente deja de responder | Banner en la PWA cuando falten 30 días (`CLAUDE_TOKEN_EXPIRES_AT`) y aviso `auth_failed` en el chat si el CLI ya no se autentica |
| Cambios de flags del CLI | El parser puede romperse con versiones nuevas | Fijar la versión del CLI en el Dockerfile y actualizar a propósito |
| Contexto enviado a Anthropic | El código que Claude lee sale del servidor | Excluir carpetas sensibles con reglas de lectura |
