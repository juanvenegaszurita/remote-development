# 17. Configuración

Todo lo que se configura en DevPod está en **un solo lugar**: **Configuración**. Antes había ocho botones repartidos en la cabecera y en la lista de proyectos; ahora hay uno.

- **En el celular:** el botón de las **barras con deslizadores** arriba a la derecha de la lista de proyectos. Abre la lista de secciones; tocas una y se abre, con una flecha para volver a la lista.
- **En el escritorio:** el botón **Configuración** debajo de la lista de proyectos. Las secciones quedan a la izquierda y la que elijas se abre a su lado, sin salir de ahí.
- **Tu cuenta:** tocar tu **círculo con iniciales** (arriba) abre directamente **Mi cuenta**.

## Qué hay y en qué orden

El orden va de lo tuyo a lo de todo el servidor:

| Grupo | Sección | Para qué sirve | Quién |
| --- | --- | --- | --- |
| **Cuenta** | **Mi cuenta** | Tu perfil, las notificaciones de este dispositivo y **cerrar sesión** | Todos |
| | **Apariencia** | **Día**, **Noche** o el del dispositivo ([tema 18](18-apariencia.md)) | Todos |
| | **GitHub** | Tus tokens para clonar, publicar y crear repos ([tema 4](04-proyectos.md)) | Todos |
| | **Conectores** | Jira, Gmail y otros servicios que Claude puede usar por ti ([tema 10](10-conectores-y-agentes.md)) | Todos |
| **Inteligencia artificial** | **Claude** | La sesión de la suscripción con la que corre Claude ([tema 3](03-sesion-de-claude.md)) | Admins |
| | **Cursor** | La cuenta o la API key del segundo proveedor ([tema 13](13-cursor.md)) | Admins |
| | **Agentes** | Ayudantes de Claude, iguales en todos los proyectos | Todos ven, admins cambian |
| | **Orquestaciones** | Flujos que encadenan a los agentes | Todos ven, admins cambian |
| **Despliegue** | **Coolify** | La conexión para crear apps y bases de datos ([tema 8](08-preview-y-coolify.md)) | Admins |
| **Acceso** | **Personas** | Quién tiene acceso y con qué rol ([tema 2](02-acceso-y-personas.md)) | Admins |
| **Acerca de** | **Versión** | Qué versión corre y buscar una actualización ([tema 15](15-versiones-y-actualizaciones.md)) | Todos |

Lo que es **solo para admins** lleva la etiqueta **Admin** y **no aparece** si no lo eres: tampoco se abre escribiendo su dirección.

## Los ajustes de un proyecto

Los de **un proyecto** (sus repos, el contexto para la IA, las personas con las que se comparte, archivarlo o eliminarlo) siguen en **Editar proyecto**, porque son de ese proyecto y no de la app. Para llegar rápido, **Configuración** ofrece arriba, en **Proyecto**, **Ajustes de «nombre»** con el último proyecto que abriste (solo si puedes administrarlo).

## Dónde estaba cada cosa

| Antes | Ahora |
| --- | --- |
| Ícono de personas en la cabecera | Configuración → **Personas** |
| Ícono «Sesión de Claude» | Configuración → **Claude** |
| Ícono «Cursor» | Configuración → **Cursor** |
| Ícono «Coolify» | Configuración → **Coolify** |
| Ícono de conectores | Configuración → **Conectores** |
| Botón **Tokens** / «Tokens de GitHub» | Configuración → **GitHub** |
| Ícono de agentes | Configuración → **Agentes** y **Orquestaciones** |
| La campana de notificaciones | Configuración → **Mi cuenta** → Notificaciones |
| El botón de cerrar sesión | Configuración → **Mi cuenta** → Cerrar sesión |

Las direcciones de antes (`#/github`, `#/claude`, `#/coolify`, `#/cursor`, `#/users`, `#/connectors`, `#/agents`) **siguen funcionando** y abren la sección que corresponde, así que tus favoritos no se rompen. Las de ahora son `#/settings` y `#/settings/<sección>` (por ejemplo `#/settings/github`).

## Problemas

| Qué ves | Qué hacer |
| --- | --- |
| No encuentro la sesión de Claude, Cursor, Coolify o Personas | Son de admins: en **Configuración** solo las ve quien lo es. Pídele a un admin |
| «Ajustes de …» no aparece | Abre un proyecto que administres y vuelve: se ofrece el último que abriste. Los miembros que no son dueños no lo ven |
