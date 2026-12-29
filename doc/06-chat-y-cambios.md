# 6. Chat y cambios

Un proyecto abierto tiene cinco pestañas en el celular, y tres columnas en el escritorio (proyectos, chat y un panel con las demás):

| Pestaña | Qué hay |
| --- | --- |
| **Chat** | La conversación con Claude |
| **Cambios** | Lo que cambió en los repos, y los botones para publicar, descartar y traer |
| **Archivos** | El explorador de archivos del proyecto; se pueden leer, descargar y editar |
| **Specs** | Las fases del flujo Spec-Driven ([tema 7](07-spec-driven.md)) |
| **Preview** | El estado del deploy y el link de la app ([tema 8](08-preview-y-coolify.md)) |

En el escritorio puedes minimizar, maximizar y cambiar el ancho de las columnas; la app recuerda cómo las dejaste en ese navegador.

## Hablar con Claude

Escribe lo que necesitas y envía. Claude lee el código, edita archivos y corre comandos **dentro de la carpeta del proyecto**. Verás en el chat lo que va haciendo: sus respuestas, las herramientas que usa (con su resultado) y, si probó tu app en el navegador, las capturas.

- **Dictado por voz:** el botón del **micrófono**, junto a Enviar, escucha lo que dices en español. Las palabras aparecen en el cuadro mientras hablas y, **cuando dejas de hablar, el mensaje se envía solo**. Toca el micrófono otra vez mientras escucha para **cancelar**: no se envía y el texto queda en el cuadro para que lo corrijas. Si ya tenías algo escrito, lo dicho se agrega después. La primera vez el navegador pide permiso para usar el micrófono. El audio lo procesa el servicio de voz de tu navegador (Google en Chrome, Apple en Safari); DevPod solo recibe el texto. En navegadores sin reconocimiento de voz (como Firefox) el botón no aparece.
- **Detener** corta el turno que está en curso.
- **Un turno a la vez por proyecto.** Si mandas otro mensaje mientras Claude trabaja (o desde otro chat del mismo proyecto), espera su turno. Proyectos distintos trabajan en paralelo.
- **Varias conversaciones por proyecto:** el selector de la cabecera del chat cambia de conversación, crea una nueva, la renombra o la borra. Cada una tiene su propia memoria de Claude; todas trabajan sobre los mismos archivos.
- Claude entiende el proyecto con un **grafo de código** (Graphify), que se reconstruye después de publicar.
- **Permisos:** Claude puede leer y editar archivos y correr comandos de desarrollo, pero **no puede hacer `git push`**, ni leer fuera del proyecto. Si intenta algo que las reglas bloquean, el chat te lo muestra en vez de preguntar (en este modo no hay preguntas interactivas).

## Revisar los cambios

La pestaña **Cambios** compara cada repo con su **último commit publicado** (no con lo último que commiteó Claude), así ves todo lo pendiente. Toca un archivo para ver su diff. El resultado sale de `git`, no de lo que Claude cuenta en el chat.

## Publicar

**Publicar** sube los cambios a la rama de preview del repo (por defecto `preview`), y Coolify la despliega.

1. Pulsa **Publicar** y revisa el resumen.
2. Escribe el **mensaje del commit**. DevPod le pide a Claude que sugiera uno según tus cambios y los commits recientes; edítalo si quieres.
3. Confirma.

Cosas que conviene saber:

- DevPod hace el commit y el push por ti, desde un repo temporal limpio y con el token de ese repo. **Claude no puede empujar**: solo este botón.
- **Nunca fuerza el push.** Si la rama de preview en GitHub tiene commits que no están en tu carpeta, Publicar se niega y te lo dice.
- Con la versión de los cambios que revisaste: si Claude los cambió mientras mirabas, Publicar te pide revisar de nuevo.
- Si hay varios repos con cambios, se publican todos con el mismo mensaje; el panel muestra el resultado de cada uno ([tema 5](05-varios-repos.md)).
- En proyectos Spec-Driven, Publicar sube también la rama de la feature (`001-nombre`).
- El **historial de publicaciones** (en la pestaña **Preview**) lista cada una con su commit, su mensaje, su repo, su estado y el estado del deploy.
- **Rollback:** cada publicación que subió bien tiene un botón **Desplegar esta versión**. Pide confirmación y le dice a Coolify que construya y despliegue ese commit. Es un rollback **solo en Coolify**: tu código, tu carpeta y la rama de preview no cambian. Mientras tanto la publicación queda marcada como «la versión que Coolify sirve ahora», con un aviso arriba. Para volver, usa **Volver a la más nueva** en la publicación más reciente, o simplemente **Publica** de nuevo (eso también quita el rollback). Hace falta la conexión de Coolify con token de escritura ([tema 8](08-preview-y-coolify.md)).

## Traer de GitHub

Si alguien subió commits a la rama de preview fuera de DevPod, **Publicar** se niega. **Traer de GitHub (pull)**, en el [menú de git](#menú-de-git), los trae:

- Si no tienes nada pendiente, avanza solo.
- Si ambos lados tienen commits nuevos, DevPod abre una conversación y la IA hace el merge (o, si eliges rebase, resuelve los conflictos), y después publicas.

## Menú de git

En **Cambios**, el botón con el nombre de la rama (por ejemplo `main ⌄`) abre el menú de git. Lo puede usar cualquiera con acceso al proyecto. Con varios repos, arriba eliges sobre cuál actúa. Si Claude está trabajando, el menú avisa y espera.

| Grupo | Comando | Qué hace |
| --- | --- | --- |
| **Rama** | Cambiar de rama… | Cambia la carpeta a otra rama (también a una que solo está en GitHub). Pide que no haya cambios sin commit |
| | Nueva rama… | Crea una rama y cambia a ella; puede partir de otra rama o de una de GitHub |
| | Borrar una rama… | La borra de la carpeta (en GitHub sigue). Si tiene commits que ninguna otra rama tiene, hay que marcar que la borre igual |
| **Sincronizar con GitHub** | Actualizar ramas | Lee las ramas de GitHub sin tocar tu carpeta |
| | Traer de GitHub (pull)… | Trae una rama de GitHub (por omisión la de preview) a tu rama. **Merge** junta las dos historias; **Rebase** pone tus commits encima de los de GitHub, en línea recta (necesita la carpeta sin cambios pendientes) |
| | Subir a GitHub (push)… | Sube tu último commit a una rama de GitHub (por omisión, la que se llama como la tuya; si no existe, se crea). **Forzar** reemplaza la rama de GitHub, por ejemplo tras un rebase |
| **Historia** | Rebase sobre otra rama… | Pone tu rama encima de otra, local o de GitHub |
| | Guardar cambios aparte / Recuperar lo guardado aparte | Deja la carpeta limpia y devuelve los cambios después |
| | Deshacer el último commit… | El commit vuelve a ser cambios pendientes. Solo si todavía no está en GitHub |

**Si hay conflictos** (en un pull o un rebase), DevPod abre una conversación nueva donde la IA los resuelve y termina el rebase o el merge. Si tu pod tiene Cursor, el diálogo deja elegir **quién los resuelve**: Claude (por omisión) o Cursor. El chat se abre solo.

**Subir forzado, con cuidado:** usa `--force-with-lease`. Solo reemplaza la rama si sigue como la leyó DevPod por última vez. Si alguien subió algo después, o la rama nunca se leyó aquí, no se pisa: usa **Actualizar ramas**, revisa y vuelve a intentar. Los commits de GitHub que no estén aquí se pierden en esa rama.

**Cambios y Publicar al cambiar de rama:** la lista de **Cambios** sigue midiendo contra la **última publicación**, no contra la rama: en otra rama verás en qué se diferencia de lo publicado. **Publicar** sigue subiendo lo que tengas a la rama de preview (solo si avanza en línea recta), y **Descartar** vuelve la rama en la que estás a lo último publicado.

## Descartar

**Descartar** vuelve el repo al último commit publicado: borra los cambios y los archivos nuevos sin commitear. Pide confirmación y, si hay varios repos, se puede por repo. **No se puede deshacer.**

## Explorador de archivos

La pestaña **Archivos** muestra el árbol del proyecto y deja leer cualquier archivo (también ve lo que Claude acaba de crear). No sigue enlaces fuera del proyecto y nunca muestra la carpeta `.git`.

**Descargar un archivo:** cada archivo de la lista tiene, al final de su fila y a la derecha, un botón con una flecha hacia abajo (**Descargar**). Baja el archivo **tal cual está en el servidor**, con su nombre, sin importar su tamaño ni su tipo (también imágenes, binarios y archivos que la vista previa recorta o no puede mostrar). El archivo abierto tiene el mismo botón en su cabecera. Por ahora solo se descargan archivos, no carpetas; las carpetas no tienen el botón. El navegador lo guarda como cualquier descarga (en el celular, en Descargas o en la app Archivos).

**Editar un archivo:** abre un archivo de texto y pulsa **Editar** (arriba a la derecha). Se abre un editor al estilo Visual Studio Code, con números de línea, colores según el lenguaje, buscar (**Ctrl+F**) y reemplazar (**Ctrl+H**), comentar una línea (**Ctrl+/**), deshacer y rehacer, y cierre automático de paréntesis y comillas. Abajo ves la línea y la columna, la codificación y el tipo de salto de línea.

- **Guardar:** el botón **Guardar** o **Ctrl+S** (**Cmd+S** en Mac). Un punto ámbar junto al nombre indica que hay cambios sin guardar. **Cancelar** pregunta antes de descartarlos; **Cerrar** (sin cambios) vuelve a la vista normal.
- **Mientras Claude trabaja no se puede guardar** en ese proyecto: el aviso dice «Claude está trabajando…». Lo que escribiste no se pierde; guarda cuando termine.
- **Si el archivo cambió** en el proyecto desde que lo abriste (por ejemplo, Claude lo editó), no se pisa: puedes **Guardar de todos modos** o **Descartar lo mío**.
- Lo que escribes y no guardas **se conserva si cambias de archivo o de pestaña** y vuelves. Si cierras la página, el navegador avisa.
- **Barra de símbolos (celular):** sobre el teclado hay una fila con scroll lateral con los símbolos que ese teclado esconde: `Tab`, `( ) { } [ ] < > " ' ` ; : = => / \ _ $ # & | ! * + - ? % @ ~ ^`, y los botones Deshacer, Rehacer y Buscar. Tocar una tecla escribe el símbolo donde está el cursor (o reemplaza lo seleccionado) sin cerrar el teclado. En el escritorio con ratón no aparece.
- Un archivo editado aparece en **Cambios** como cualquier otro cambio, y se publica igual.
- Solo se editan **archivos de texto que ya existen**, completos y de hasta 512 KB. No hay botón Editar en imágenes, binarios, archivos recortados ni archivos que no estén en UTF-8. El editor conserva los permisos del archivo y sus saltos de línea (LF o CRLF).

**Crear, renombrar y eliminar:**

- **Nuevo archivo** y **Nueva carpeta** (los botones `+` y carpeta de la cabecera de la lista). Se escribe la ruta dentro del proyecto, por ejemplo `src/utils/fechas.ts`; las carpetas que falten se crean. Empieza en la carpeta del archivo abierto. El archivo nuevo queda vacío y se abre en el editor.
- El botón **⋯** al final de cada fila abre las acciones de ese archivo o carpeta: **Renombrar o mover** (el campo trae la ruta completa: cambia el nombre, o la carpeta para moverlo; la carpeta de destino tiene que existir) y **Eliminar**. En una carpeta también están **Nuevo archivo aquí** y **Nueva carpeta aquí**.
- **Eliminar** pide confirmar. Una carpeta se borra **con todo lo que tiene dentro**. No hay papelera: el borrado aparece en **Cambios** y, si el archivo ya estaba publicado, **Descartar** lo recupera.
- Nada se reemplaza: si ya existe algo con ese nombre, avisa. Tampoco se pueden tocar **la carpeta de un repo** (en proyectos de varios repos), `specs`, `graphify-out` ni `node_modules`, ni `.git`; dentro de un repo se puede todo.
- Igual que al guardar, **no funciona mientras Claude trabaja** en el proyecto.
- Lo que tenías sin guardar en el editor de un archivo que mueves o borras se pierde (el diálogo lo avisa).
