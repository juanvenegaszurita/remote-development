# 2. Acceso y personas

## Cómo se entra

Según las variables que pusiste al instalar ([tema 1](01-instalacion.md)), la app ofrece una o varias formas de entrar:

| Forma | Cómo funciona |
| --- | --- |
| **Contraseña** (`APP_PASSWORD`) | Escribes la contraseña. Es un usuario más, llamado «Acceso con contraseña», y es administrador |
| **Código por correo** (`RESEND_API_KEY`) | Escribes tu correo y te llega un código de 6 dígitos. Vence en 10 minutos y sirve una sola vez. Solo reciben código los correos que un admin invitó, más los de `ADMIN_EMAILS` |
| **Cloudflare Access** (`CF_ACCESS_AUD`) | Una capa extra delante de la app: además de la sesión, Cloudflare tiene que haber dejado pasar la petición |

Si escribes un correo que no está invitado, la app responde lo mismo que si lo estuviera y no envía nada: así nadie puede averiguar quién tiene acceso.

Para enviar códigos hace falta una cuenta de [Resend](https://resend.com) con tu dominio verificado y una API key con permiso de envío. `MAIL_FROM` es el remitente, por ejemplo `DevPod <devpod@tudominio.cl>`.

## Roles

| Rol | Qué puede |
| --- | --- |
| **Admin** | Todo lo que puede un miembro, y además: ver todos los proyectos, invitar personas, cambiar la [sesión de Claude](03-sesion-de-claude.md) y la [API key de Cursor](13-cursor.md), conectar [Coolify](08-preview-y-coolify.md), crear y cambiar [agentes y orquestaciones](10-conectores-y-agentes.md) y agregar conectores por URL o comando |
| **Miembro** | Crear proyectos, ver los suyos y los que le compartieron, usar los agentes, y tener sus propios conectores de Jira y Gmail |

Los correos de `ADMIN_EMAILS` son administradores siempre.

## Invitar personas (solo admins)

En la pantalla **Personas** (ícono de personas, solo los admins la ven):

1. Escribe el correo de la persona y elige su rol.
2. Esa persona ya puede pedir su código en la pantalla de entrada.

Puedes cambiar el rol de alguien o quitarle el acceso desde la misma pantalla.

## Compartir un proyecto

Cada proyecto tiene un **dueño** (quien lo creó). Un miembro ve sus proyectos y los que le compartieron; un admin ve todos.

El dueño (o un admin) comparte desde **Editar proyecto → Compartir**, escribiendo el correo de alguien que **ya tenga acceso a DevPod**.

| | Dueño o admin | Con quien se compartió |
| --- | --- | --- |
| Chatear con Claude, ver cambios y publicar | Sí | Sí |
| Correr orquestaciones | Sí | Sí |
| Editar el proyecto, cambiar sus repos, archivarlo, eliminarlo o compartirlo | Sí | No |

Quitar el acceso cierra los chats abiertos de esa persona en ese proyecto.

## Notificaciones

El botón con la campana activa los avisos del navegador (también en el celular, si instalaste la app en la pantalla de inicio). Llega un aviso cuando Claude termina un turno, y solo dice el proyecto y cómo terminó: nunca el texto del chat. Cada aviso llega a quienes tienen acceso al proyecto.

## Una advertencia sobre la suscripción

Todas las personas usan **la misma suscripción de Claude del pod**. Revisa los términos de tu plan antes de invitar a otras personas: el sistema está pensado para uso personal o de un equipo pequeño. Los turnos de todos descuentan de la misma cuota; el panel **Uso** muestra cuánto llevas en la sesión de 5 horas y en la semana.
