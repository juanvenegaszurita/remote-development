# 1. Instalación

DevPod corre como **un solo contenedor** (el pod) con la app web, el servidor, Claude Code y las herramientas. Se despliega en Coolify desde este repo con `docker-compose.yml`.

## Qué necesitas

| Cosa | Para qué |
| --- | --- |
| Un servidor con Coolify | Ahí vive el pod. Recomendado: 2 vCPU y 4 GB de RAM libres para el pod (más lo que pida el build de tus previews) y 10 GB de disco |
| Una suscripción de Claude (Pro, Max, Ultra, Team o Enterprise) | Claude trabaja con tu suscripción, no con una API key |
| Un dominio para el pod | Por ejemplo `dev.tudominio.cl` |
| Una forma de proteger el acceso | Contraseña, código por correo (Resend) y/o Cloudflare Access ([tema 2](02-acceso-y-personas.md)) |
| Un token de GitHub por cuenta u organización | Para clonar y publicar ([tema 4](04-proyectos.md)) |

> **Trata el acceso a la app como si fuera SSH:** quien entra puede ejecutar comandos en tu servidor a través de Claude. No la dejes abierta a internet con solo una contraseña débil. Más en [Seguridad](11-seguridad.md).

## Desplegar en Coolify

1. En Coolify crea un recurso desde este repo, con **Docker Compose** y el archivo `docker-compose.yml`.
2. Agrega las variables de entorno (tabla de abajo) como secretos.
3. Asigna el dominio al servicio. La app escucha en el puerto `3000` dentro del contenedor; el proxy de Coolify entra por el dominio. En el servidor solo se publica `127.0.0.1:3006` (loopback), nunca en una interfaz pública.
4. Despliega. La primera vez construye la imagen, que trae Claude Code, Graphify, Spec Kit, el navegador y las herramientas. Tarda varios minutos.
5. Comprueba que `https://dev.tudominio.cl/api/health` responde `{"status":"ok"}`.

El pod usa dos volúmenes: `/workspace` (tus proyectos y los datos de DevPod) y `/home/dev/.claude` (lo que Claude guarda de sus conversaciones). **Si los pierdes pierdes los proyectos y el historial**, así que inclúyelos en tus respaldos.

El contenedor necesita `seccomp=unconfined`, `apparmor=unconfined` y `systempaths=unconfined`; el `docker-compose.yml` ya los trae. Sin eso el aislamiento de Claude (bubblewrap) no arranca y las herramientas lo avisan.

## Variables de entorno

Obligatorias:

| Variable | Qué es |
| --- | --- |
| `MASTER_KEY` | Clave de 32 bytes que cifra los tokens que DevPod guarda. Genérala con `openssl rand -base64 32` y **no la pierdas ni la cambies**: con otra clave los tokens guardados dejan de poder leerse |
| `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL` | Nombre y correo de los commits que hace DevPod |
| Al menos una forma de acceso | `APP_PASSWORD` (12 caracteres o más), o `RESEND_API_KEY` con `MAIL_FROM` y `ADMIN_EMAILS`, o `CF_ACCESS_AUD` con `CF_ACCESS_TEAM_DOMAIN`. Sin ninguna, el servidor no arranca |

Opcionales:

| Variable | Qué hace |
| --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN` | Token de tu suscripción. Puedes omitirlo y [iniciar sesión desde la app](03-sesion-de-claude.md) |
| `CLAUDE_TOKEN_EXPIRES_AT` | Día en que vence ese token (`AAAA-MM-DD`). La app avisa 30 días antes |
| `COOLIFY_API_URL`, `COOLIFY_API_TOKEN` | Van juntas. Dirección de Coolify y un token de **solo lectura** para seguir el estado de los deploys. Para crear apps hace falta otra conexión ([tema 8](08-preview-y-coolify.md)) |
| `CURSOR_API_KEY`, `CURSOR_MODEL`, `INSTALL_CURSOR` | Cursor como segundo proveedor ([tema 13](13-cursor.md)). `INSTALL_CURSOR=1` es una opción de **build** que agrega el programa a la imagen (apagada por omisión). La API key también se puede guardar desde la app |
| `PUSH_SUBJECT` | Contacto que ven los servicios de notificaciones (`mailto:tu@correo`) |
| `TRUST_PROXY_HOPS` | Cuántos proxies hay delante (por defecto `1`, el de Coolify) |

**Nunca definas `ANTHROPIC_API_KEY`** en el pod: en este modo reemplaza a tu suscripción, y el pod se niega a arrancar si la ve.

## Probarlo en tu computador

Con Docker instalado y las variables en un archivo `.env` (no se sube al repo):

```bash
docker compose up --build
```

Queda en `http://127.0.0.1:3000` (el archivo `docker-compose.override.yml` solo existe para esto; Coolify no lo usa).

Para desarrollar DevPod en sí (no para usarlo): `npm install` y `npm run dev` levantan el servidor y la web. Los comandos de prueba y calidad son `npm test`, `npm run lint` y `npm run typecheck`.

## Actualizar

Despliega de nuevo desde Coolify. Los volúmenes se conservan y la base de datos se migra sola al arrancar. Las versiones de Claude Code, Spec Kit, Graphify y el navegador están fijadas en el `Dockerfile` (`deploy/Dockerfile`): cambian solo cuando alguien las sube a propósito.

## Siguiente paso

Abre la app e [inicia sesión](02-acceso-y-personas.md).
