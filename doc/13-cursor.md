# 13. Cursor como segundo proveedor

Además de Claude, una conversación puede correr en **Cursor** (el agente `cursor-agent`, con tu cuenta de Cursor). Es un extra: **Claude sigue siendo el proveedor de siempre** y todo lo que ya usabas funciona igual.

> **Estado:** esta función se construyó a partir de la documentación de Cursor y **no se pudo probar con el programa real**. En tu primera prueba, si algo no coincide (el formato de la respuesta, un flag), el chat te lo mostrará y se ajusta. Prueba primero con un proyecto sin importancia.

## Qué hace Cursor y qué no

| | Claude | Cursor |
| --- | --- | --- |
| Chat, leer y editar archivos, correr comandos | Sí | Sí |
| Retomar la conversación | Sí | Sí |
| Cambios, Publicar, menú de git, Descartar | Sí | Sí (es lo mismo: salen de git). Cursor también puede ser quien resuelva los conflictos de un pull o un rebase |
| Agentes globales y orquestaciones | Sí | No |
| Spec-Driven (fases con aprobación) | Sí | No |
| Conectores (Jira, Gmail, MCP) | Sí | No |
| Probar tu app en el navegador | Sí | No |
| Panel de uso de la cuota | Sí | No |
| Mensaje de commit sugerido y propuesta de despliegue en Coolify | Claude | Claude |

Es decir: Cursor responde en el **chat de una conversación**, y todo lo demás de DevPod lo sigue haciendo Claude. Un proyecto puede tener conversaciones de los dos, que se turnan en la misma cola.

## Ponerlo en marcha (admins)

1. **Instalar el programa en el pod.** Está apagado por omisión para que la imagen sea la de siempre. Construye con `INSTALL_CURSOR=1` (en Coolify, como variable de build) y vuelve a desplegar. Usa el instalador oficial de Cursor, que no permite fijar una versión; revisa el log del build la primera vez.
2. **Iniciar sesión con tu cuenta de Cursor**, sin API key (como con Claude):
   1. Abre **Configuración → Cursor** (solo admins) y pulsa **Iniciar sesión con Cursor**.
   2. Pulsa **Abrir Cursor**, inicia sesión en Cursor y aprueba. Sirve desde el celular.
   3. No hay nada que pegar: la pantalla se actualiza sola cuando apruebas y dice «Sesión iniciada con tu cuenta».
   - **Cancelar** detiene el proceso, el límite es de 10 minutos y solo puede haber un inicio de sesión a la vez.
   - **Cerrar la sesión de Cursor** la quita (las conversaciones no se borran).
3. Opcional: `CURSOR_MODEL` para fijar el modelo; vacío, el de tu cuenta.

**Alternativa con API key:** en la misma pantalla, «O usar una API key en vez de iniciar sesión». La creas en cursor.com/dashboard → Integrations y se guarda cifrada. También sirve la variable `CURSOR_API_KEY` del pod. Es la opción si el inicio de sesión no te funciona.

Variables y opciones relacionadas: `INSTALL_CURSOR` (build), `CURSOR_API_KEY`, `CURSOR_MODEL`, `CURSOR_AGENT_BIN` (ruta del programa si no está en el `PATH`) y `DEVPOD_CURSOR_SANDBOX=off` (solo para desarrollo sin bubblewrap; **no** lo uses en el pod).

El pod guarda lo de Cursor (su sesión, sus chats y su configuración) en el volumen `cursor-home`. Inclúyelo en tus respaldos: sin él tendrías que iniciar sesión de nuevo y una conversación de Cursor no podría retomarse después de un redeploy (empieza una nueva y te lo avisa).

> **Sin verificar:** el inicio de sesión se construyó a partir de la documentación de Cursor y no se pudo probar con el programa real. Si el enlace no aparece o la sesión no se conserva, usa la API key y avisa. Revisa también que los términos de tu plan de Cursor permitan usar la sesión desde un servidor.

## Usarlo

En el chat, abre el selector de conversaciones: si Cursor está instalado y tiene su key, además de **Nueva conversación** verás **Nueva conversación con Cursor**. Las conversaciones de Cursor llevan la etiqueta **Cursor**, y el proveedor **no cambia** una vez creada. Si no ves la opción, Cursor no está instalado o le falta la key (pantalla **Cursor**).

## El contexto del proyecto

Cursor también recibe el [contexto del proyecto](16-contexto-para-la-ia.md) (el que escribes en **Editar proyecto**), en `.cursor/rules/devpod-context.mdc`. Que `cursor-agent` lo lea al correr sin pantalla **no está verificado**: si Cursor parece ignorarlo, avisa.

## Seguridad

Claude trae su propio aislamiento; Cursor no, así que DevPod lo ejecuta **dentro de bubblewrap**: ve su proyecto y nada más (ni los otros proyectos, ni los datos de DevPod, ni los archivos de Claude). Sí tiene internet, porque necesita hablar con Cursor. No recibe ninguna credencial de DevPod, de GitHub ni de Claude (solo su propia sesión o API key), así que **no puede hacer `git push`**: solo **Publicar** sube código. Más en [Seguridad](11-seguridad.md).

## Problemas

| Qué ves | Qué hacer |
| --- | --- |
| No aparece «Nueva conversación con Cursor» | Falta instalar el programa (`INSTALL_CURSOR=1`) o iniciar sesión (o guardar una API key). **Configuración → Cursor** dice cuál |
| El inicio de sesión no muestra el enlace, o termina con «Cursor no terminó el inicio de sesión» | Intenta de nuevo; si se repite, usa la API key como alternativa y avisa con el mensaje exacto |
| La sesión de Cursor «desapareció» tras un redeploy | El volumen `cursor-home` no se conservó. Inicia sesión otra vez |
| «Cursor rechazó la sesión o la API key…» | La sesión o la key venció o se revocó. Un admin inicia sesión de nuevo o pone una key nueva |
| «Cursor no está disponible en este pod» | El servidor no lo tiene configurado; revisa los logs y el volumen |
| «Esa conversación empezó una nueva» | Cursor no encontró el chat anterior (por ejemplo, se perdió el volumen). Es lo esperado: sigue en uno nuevo |
| El turno termina con «Sandbox no disponible» | El pod no deja a bubblewrap crear su aislamiento ([tema 1](01-instalacion.md)) |
| El chat se queda «en curso» con la herramienta `UpdateTodos` (su lista de tareas) | La CLI de Cursor se atascó en esa herramienta y no siguió. Desde F31 DevPod lo detecta a los 45 segundos, corta el turno y avisa «Cursor se quedó esperando en la herramienta UpdateTodos…»: escribe **continúa** y sigue la misma conversación. Si se repite siempre, avisa con el mensaje que mostró el turno |
| El chat se queda «trabajando» aunque Cursor ya respondió | La CLI no se cerró sola. Desde F31 DevPod la cierra 5 segundos después de la respuesta y el turno queda como completado |
| «Cursor dejó de responder (10 minutos sin actividad)» | La CLI no escribió nada en 10 minutos (red caída, sesión vencida, algo esperando). Escribe **continúa** para retomar; si no, revisa la sesión en la pantalla **Cursor** |
| Una respuesta se ve rara o incompleta | El formato de Cursor pudo cambiar. Avisa con el mensaje exacto: el servidor ignora lo que no entiende en vez de romper el chat |
