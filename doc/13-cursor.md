# 13. Cursor como segundo proveedor

Además de Claude, una conversación puede correr en **Cursor** (el agente `cursor-agent`, con tu cuenta de Cursor). Es un extra: **Claude sigue siendo el proveedor de siempre** y todo lo que ya usabas funciona igual.

> **Estado:** esta función se construyó a partir de la documentación de Cursor y **no se pudo probar con el programa real**. En tu primera prueba, si algo no coincide (el formato de la respuesta, un flag), el chat te lo mostrará y se ajusta. Prueba primero con un proyecto sin importancia.

## Qué hace Cursor y qué no

| | Claude | Cursor |
| --- | --- | --- |
| Chat, leer y editar archivos, correr comandos | Sí | Sí |
| Retomar la conversación | Sí | Sí |
| Cambios, Publicar, Traer, Descartar | Sí | Sí (es lo mismo: salen de git) |
| Agentes globales y orquestaciones | Sí | No |
| Spec-Driven (fases con aprobación) | Sí | No |
| Conectores (Jira, Gmail, MCP) | Sí | No |
| Probar tu app en el navegador | Sí | No |
| Panel de uso de la cuota | Sí | No |
| Mensaje de commit sugerido y propuesta de despliegue en Coolify | Claude | Claude |

Es decir: Cursor responde en el **chat de una conversación**, y todo lo demás de DevPod lo sigue haciendo Claude. Un proyecto puede tener conversaciones de los dos, que se turnan en la misma cola.

## Ponerlo en marcha (admins)

1. **Instalar el programa en el pod.** Está apagado por omisión para que la imagen sea la de siempre. Construye con `INSTALL_CURSOR=1` (en Coolify, como variable de build) y vuelve a desplegar. Usa el instalador oficial de Cursor, que no permite fijar una versión; revisa el log del build la primera vez.
2. **Crear una API key** en tu cuenta de Cursor (cursor.com/dashboard → Integrations).
3. **Guardarla en DevPod:** pantalla **Cursor** (solo admins) → pega la key → **Guardar y probar**. Se guarda cifrada y no se vuelve a mostrar. La app la prueba con el programa y te dice si Cursor la aceptó; si no puede confirmarlo, igual queda guardada.
   - Alternativa: la variable `CURSOR_API_KEY` del pod. La guardada desde la app gana, y **Olvidar la key guardada** vuelve a la variable.
4. Opcional: `CURSOR_MODEL` para fijar el modelo; vacío, el de tu cuenta.

Variables y opciones relacionadas: `INSTALL_CURSOR` (build), `CURSOR_API_KEY`, `CURSOR_MODEL`, `CURSOR_AGENT_BIN` (ruta del programa si no está en el `PATH`) y `DEVPOD_CURSOR_SANDBOX=off` (solo para desarrollo sin bubblewrap; **no** lo uses en el pod).

El pod guarda lo de Cursor (sus chats y su configuración) en el volumen `cursor-home`. Inclúyelo en tus respaldos: sin él, una conversación de Cursor no puede retomarse después de un redeploy (empieza una nueva y te lo avisa).

## Usarlo

En el chat, abre el selector de conversaciones: si Cursor está instalado y tiene su key, además de **Nueva conversación** verás **Nueva conversación con Cursor**. Las conversaciones de Cursor llevan la etiqueta **Cursor**, y el proveedor **no cambia** una vez creada. Si no ves la opción, Cursor no está instalado o le falta la key (pantalla **Cursor**).

## Seguridad

Claude trae su propio aislamiento; Cursor no, así que DevPod lo ejecuta **dentro de bubblewrap**: ve su proyecto y nada más (ni los otros proyectos, ni los datos de DevPod, ni los archivos de Claude). Sí tiene internet, porque necesita hablar con Cursor. No recibe ninguna credencial de DevPod, de GitHub ni de Claude (solo su propia API key), así que **no puede hacer `git push`**: solo **Publicar** sube código. Más en [Seguridad](11-seguridad.md).

## Problemas

| Qué ves | Qué hacer |
| --- | --- |
| No aparece «Nueva conversación con Cursor» | Falta instalar el programa (`INSTALL_CURSOR=1`) o guardar la API key. La pantalla **Cursor** dice cuál |
| «Cursor rechazó la API key…» | La key venció, se revocó o está mal copiada. Un admin pone una nueva |
| «Cursor no está disponible en este pod» | El servidor no lo tiene configurado; revisa los logs y el volumen |
| «Esa conversación empezó una nueva» | Cursor no encontró el chat anterior (por ejemplo, se perdió el volumen). Es lo esperado: sigue en uno nuevo |
| El turno termina con «Sandbox no disponible» | El pod no deja a bubblewrap crear su aislamiento ([tema 1](01-instalacion.md)) |
| Una respuesta se ve rara o incompleta | El formato de Cursor pudo cambiar. Avisa con el mensaje exacto: el servidor ignora lo que no entiende en vez de romper el chat |
