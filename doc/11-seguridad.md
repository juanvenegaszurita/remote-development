# 11. Seguridad

DevPod puede ejecutar comandos en tu servidor a través de Claude, así que **trata el acceso a la app como si fuera acceso por SSH**. Esta página explica qué protege el sistema y qué te toca a ti.

## Lo que te toca a ti

- **No dejes la app abierta a internet solo con una contraseña.** Ponla detrás de Tailscale o de Cloudflare Access (`CF_ACCESS_AUD`), o usa el código por correo con admins definidos en `ADMIN_EMAILS`. El servidor no arranca sin al menos una forma de acceso.
- **Guarda los respaldos de los volúmenes** `/workspace` y `/home/dev/.claude`, y **la `MASTER_KEY`** en un lugar seguro y aparte. Sin ella, los tokens guardados no se pueden leer.
- **Revisa los términos de tu plan de Claude** antes de invitar a otras personas: todas usan la misma suscripción del pod.
- **Crea tokens con el mínimo de permisos** y vigila los que son poderosos (el de escritura de Coolify, y el de GitHub con Administration).
- **Claude lee tu código y su contexto viaja a Anthropic.** Si hay carpetas o archivos que no deben salir del servidor, no los pongas dentro de los proyectos.

## Qué se guarda y dónde

| Dato | Dónde | Cómo |
| --- | --- | --- |
| Tokens de GitHub (guardados y de cada repo) | Base de datos del pod | Cifrados con `MASTER_KEY` (AES-256-GCM); cada uno ligado a su dueño o repo, así que copiarlo a otro lugar no lo descifra |
| Sesión de Claude iniciada desde la app | Base de datos | Cifrada igual |
| Conexión con Coolify (token de escritura) | Base de datos | Cifrada igual |
| Secretos de conectores | Base de datos | Cifrados |
| Variables de entorno que pongas en las apps de Coolify | Coolify (no en DevPod) | Las envía a Coolify al crear la app; el informe del resultado no repite los valores |
| Código de tus proyectos y su historial de chat | `/workspace` y `/home/dev/.claude` | En el disco del servidor |

**Ningún token vuelve a la pantalla**, ni a los logs. Las respuestas de la API nunca los incluyen.

## Qué puede y qué no puede hacer Claude

- **Corre aislado:** como un usuario sin privilegios, con la carpeta del proyecto como directorio de trabajo, y dentro de un sandbox que **bloquea leer** otros proyectos, los datos de DevPod y la carpeta de configuración de Claude.
- **No tiene tus credenciales de GitHub** ni acceso de red a github.com desde el sandbox, y las reglas bloquean `git push`. **Solo el botón Publicar sube código**, con el token de ese repo, que se le pasa a git únicamente durante el clone, el fetch y el push.
- **Recibe un entorno reducido:** el proceso de Claude solo hereda lo necesario (entre ello, el token de tu suscripción, que necesita para funcionar). **No** recibe la clave maestra, ni tokens de GitHub, ni de Coolify.
- **Cursor, si lo usas** ([tema 13](13-cursor.md)), no trae sandbox propio, así que corre dentro de uno que DevPod le arma: ve solo su proyecto, sin los otros proyectos, sin los datos de DevPod y sin los archivos de Claude, y su entorno nunca incluye el token de Claude ni ningún secreto del pod. Tiene internet (lo necesita para funcionar) pero no tiene credenciales de GitHub, así que tampoco puede empujar.
- **No usa una API key:** el pod se niega a arrancar con `ANTHROPIC_API_KEY`, porque en este modo reemplazaría a tu suscripción.
- **El texto de un repo no es una orden.** Cuando Claude lee un repo para proponer cómo desplegarlo, lo hace sin herramientas, y su propuesta se muestra para que tú la revises antes de crear nada.

## Entre personas y proyectos

- Cada ruta del servidor tiene una regla de acceso (pública, cualquier sesión, solo admins, o «tienes que ser dueño o miembro de este proyecto»). Una ruta sin regla impide que el servidor arranque.
- Un proyecto ajeno se responde como si **no existiera** (404), también en el chat en vivo.
- Dentro del pod, todos los proyectos comparten el sistema de archivos y el usuario: la separación **entre personas** la pone el servidor y la separación **entre proyectos**, el sandbox de cada turno. Si necesitas un aislamiento más fuerte entre proyectos, la solución prevista es un contenedor por proyecto (aún no existe).

## Acciones con mayor alcance

| Acción | Quién | Salvaguarda |
| --- | --- | --- |
| Iniciar sesión con Claude / olvidar la sesión | Admins | Un solo proceso a la vez; el código se valida antes de escribirlo en la terminal |
| Iniciar sesión en Cursor, o guardar su API key | Admins | El inicio de sesión corre sin ninguna key ni secreto del pod y solo ofrece enlaces de cursor.com; la key se guarda cifrada y nunca se muestra, y su prueba solo avisa |
| Conectar Coolify y crear apps | Admins | Se comprueba el token antes de guardarlo; solo crea e inicia, nunca borra; avisa antes de pegar el token |
| Eliminar un proyecto | Dueño o admin | Hay que escribir el nombre; no se hace con Claude trabajando; no toca GitHub ni Coolify |
| Publicar | Quien tiene el proyecto | Nunca fuerza el push; revisas el diff y el mensaje antes |
| Descartar | Quien tiene el proyecto | Pide confirmación (es irreversible) |

Para el detalle técnico y las decisiones de diseño, mira la sección «Seguridad» de `docs/arquitectura.md`.
