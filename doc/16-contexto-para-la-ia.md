# 16. Contexto del proyecto para la IA

Para trabajar bien, Claude y Cursor necesitan saber de qué trata el proyecto. El **contexto del proyecto** es un texto que escribes una vez y que la IA recibe en **todas las conversaciones** de ese proyecto, de Claude o de Cursor, nuevas o ya empezadas.

> **Estado de esta función:** Claude lee estos archivos como memoria del proyecto (es lo mismo que DevPod ya hace con los proyectos de varios repos). Que **Cursor** lea `.cursor/rules` al correr sin pantalla **no está verificado**: nunca se probó contra un Cursor real. Si Cursor parece ignorar el contexto, avisa.

## Escribirlo

1. Abre el proyecto y entra a **Editar proyecto** (solo el dueño y los admins).
2. Baja a **Contexto para la IA**.
3. Escribe, o pulsa **Generar con IA**: Claude lee el proyecto (su árbol de archivos, el `package.json`, el `README`, los `CLAUDE.md` y `AGENTS.md` que ya tenga…) y escribe un borrador. **No ejecuta nada ni toca el repo**, y el borrador **no se guarda** hasta que pulses **Guardar contexto**. Si ya habías escrito algo, te pregunta antes de reemplazarlo.
4. **Guardar contexto**. Vale desde el **próximo mensaje** de cualquier conversación.

Qué conviene poner (poco y verdadero):

- **Qué es:** dos o tres frases de lo que hace.
- **Tecnologías:** lenguajes, frameworks, base de datos, cómo se despliega.
- **Estructura:** las carpetas que importan (y qué es cada repo, si hay varios).
- **Comandos:** cómo instalar, correr, probar y compilar.
- **Convenciones:** estilo, idioma del código y de la interfaz, cómo se escriben los commits.
- **Cuidado con:** lo que es fácil de romper o no se debe tocar.

No pongas contraseñas ni tokens: el texto viaja a Anthropic o a Cursor en cada mensaje.

## Cuánto puede medir

Hasta **20 000 caracteres**, con un contador. Pero **se carga en cada mensaje**, así que cuanto más largo, más cuota gasta cada turno. Unas pocas secciones cortas rinden más que un manual.

## Qué hace DevPod con él

| IA | Dónde lo escribe | Cómo lo lee |
| --- | --- | --- |
| Claude | `.claude/rules/devpod-context.md` en la carpeta del proyecto | Como memoria del proyecto, en cada mensaje |
| Cursor | `.cursor/rules/devpod-context.mdc`, siempre activa | Como regla del proyecto, en cada mensaje |

- Los archivos se **ocultan de git** (`.git/info/exclude`): no aparecen en **Cambios**, no se publican en tu repo y **Descartar** no los borra.
- DevPod los **reescribe solo** antes de cada mensaje si faltan o cambiaron: no los edites a mano.
- Nunca reemplaza un archivo con ese nombre que sea tuyo (los suyos llevan una marca).
- Vaciar el contexto y guardar **borra** los archivos.
- En un proyecto de **varios repos**, es un solo contexto para todo el proyecto; el `CLAUDE.md` propio de cada repo sigue funcionando aparte.

## Quién lo ve

Cualquiera con acceso al proyecto puede **leerlo por la API** y la IA lo recibe en las conversaciones de todos, pero **solo el dueño y los admins lo cambian** (los demás no ven la pantalla de edición del proyecto).

## Si tu repo ya tiene `CLAUDE.md` o `AGENTS.md`

Siguen funcionando: Claude lee el `CLAUDE.md` del repo y, en proyectos de varios repos, el de cada repo si se lo pides. El contexto de DevPod **se suma**, no los reemplaza. La diferencia: el contexto de DevPod se edita desde la app, es igual para las dos IAs y no entra al historial de git; los del repo viajan con el código.

## Problemas

Están en [Problemas comunes](12-problemas-comunes.md#contexto-para-la-ia).
