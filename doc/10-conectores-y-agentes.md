# 10. Conectores y agentes

## Conectores

Como los conectores de Claude: agregas servicios que Claude puede usar durante un chat (leer tus tickets de Jira, buscar en tu correo, llamar a un servidor MCP). Están en **Configuración → Conectores**.

**Son de quien los agrega.** Los turnos que tú envías cargan **tus** conectores activos; nadie más los ve ni los usa, ni siquiera un admin. Los turnos que no manda una persona (por ejemplo el mensaje de commit sugerido) no cargan ninguno.

| Tipo | Quién lo agrega | Qué necesitas |
| --- | --- | --- |
| **Jira** (y Confluence Cloud) | Cualquiera | Tu correo y un **token de API de Atlassian**. El administrador de tu organización de Atlassian debe permitir el acceso con token al servidor MCP de Atlassian; si no, Atlassian lo rechaza |
| **Gmail** | Cualquiera | Una **contraseña de aplicación** de Google (no tu contraseña normal). Lee, busca, etiqueta, mueve y escribe borradores. **Solo envía** a los destinatarios que tú permitas (vacío: nunca envía). Nunca borra |
| **Servidor MCP por URL** | Solo admins | La dirección HTTP del servidor y los encabezados que pida (por ejemplo `Authorization: Bearer ...`) |
| **Comando local** | Solo admins | Un servidor MCP que corre dentro del pod (por ejemplo `uvx paquete==1.2.3`), con sus variables |

Para cada conector:

- **Probar** conecta como lo haría Claude y lista las herramientas que ofrece. En Jira y Gmail además hace una llamada de solo lectura que necesita la cuenta, para detectar credenciales malas.
- Puedes **activarlo o desactivarlo** sin borrarlo.
- Si un conector no conecta durante un turno, el turno **sigue sin él** y el chat te avisa.
- Los secretos se guardan **cifrados** y la app nunca los vuelve a mostrar.
- Si un admin pasa a miembro, sus conectores por URL o comando quedan guardados, pero dejan de cargarse.

Límite actual: los servidores MCP remotos que solo aceptan OAuth (sin token ni clave) no se pueden conectar todavía.

## Agentes globales

En **Configuración → Agentes** defines asistentes especializados que sirven en **todos** los proyectos. Cada agente tiene:

- un **nombre**;
- **cuándo usarlo** (Claude decide por esta descripción si debe delegarle algo);
- sus **instrucciones**;
- las **herramientas** que puede usar;
- el **modelo**.

Claude les delega trabajo durante un turno cuando la descripción encaja. **Cualquiera puede usarlos; solo los admins los crean o cambian.** Un agente corre con los mismos límites y el mismo aislamiento que Claude.

## Orquestaciones

Una orquestación encadena agentes en un orden. Se escribe como un diagrama [Mermaid](https://mermaid.js.org) de tipo `flowchart`, donde cada nodo es un agente:

```mermaid
flowchart LR
  a[investigador: busca cómo se hace hoy] --> b[arquitecto: propone el diseño]
  b --> c[implementador]
  b --> d[revisor: revisa el diseño]
```

- Un nodo se escribe `id[agente: instrucción]`, `id[agente]` o usando directamente el nombre del agente como id.
- Las flechas (`-->`, `-->|texto|`, `a --> b & c`) marcan el orden.
- Cada nodo debe nombrar un agente que exista, no puede haber ciclos y son de **1 a 20 nodos**. La app valida esto mientras escribes.

Al correrla en un proyecto, DevPod abre una conversación llamada «Orquestación: nombre» y ejecuta **un nodo por turno**, en orden, cada uno como su agente. Cada paso recibe la tarea, su instrucción y el resumen de los pasos que apuntan a él. La app dibuja el diagrama y lo colorea según el estado de cada paso.

- Si un paso **falla o lo detienes**, los siguientes no corren.
- Hay **una sola ejecución activa por proyecto**, y usa la misma cola de turnos que el chat.
- Si el servidor se reinicia a mitad de una ejecución, esta queda marcada como fallida.
- Quien tiene un proyecto (dueño o compartido) puede correr orquestaciones en él.
