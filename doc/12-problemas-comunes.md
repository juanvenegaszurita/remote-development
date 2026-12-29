# 12. Problemas comunes

Los mensajes están como los ves en la app. Si no encuentras el tuyo, mira el tema que corresponde: el índice está en [README](README.md).

## Claude no responde

| Qué ves | Qué pasa | Qué hacer |
| --- | --- | --- |
| «Claude rechazó el token de la suscripción…» | El token venció, fue revocado o no es válido | Un admin inicia sesión de nuevo en **Configuración → Claude** ([tema 3](03-sesion-de-claude.md)), o renueva `CLAUDE_CODE_OAUTH_TOKEN` en Coolify |
| «Sin sesión» en Configuración → Claude | No hay ningún token | Inicia sesión desde la app |
| El turno termina con «Sandbox no disponible» | El aislamiento de Claude no pudo arrancar en el pod | Revisa que el contenedor tenga `seccomp=unconfined`, `apparmor=unconfined` y `systempaths=unconfined` ([tema 1](01-instalacion.md)) |
| El chat se detiene y avisa de la cuota | Se agotó tu sesión de 5 horas o la semana de la suscripción | Espera a la hora que indica el aviso; el panel **Uso** muestra cuánto llevas |
| «Claude está trabajando en este proyecto…» | Hay un turno (o una publicación) en curso en ese proyecto | Espera a que termine, o pulsa **Detener** |
| Un conector avisa que falló | No conectó durante el turno | El turno siguió sin él; revisa el conector con **Probar** ([tema 10](10-conectores-y-agentes.md)) |

## Descargar archivos

| Qué ves | Qué hacer |
| --- | --- |
| La descarga falla o se baja un archivo con el mensaje de error | El archivo ya no está en el proyecto (lo borró o movió Claude), o el proyecto no está listo. Actualiza la lista de archivos |
| No aparece el botón de descarga en una fila | Es una carpeta o un enlace que sale del proyecto: solo se descargan archivos del proyecto |

## Contexto para la IA

| Qué ves | Qué hacer |
| --- | --- |
| No encuentro dónde escribirlo | **Editar proyecto → Contexto para la IA**. Solo el dueño y los admins ven la edición del proyecto |
| «El contexto puede tener hasta 20 000 caracteres.» | Acórtalo: se carga en cada mensaje y gasta cuota. Unas pocas secciones cortas rinden más |
| «Claude no pudo proponer el contexto.» | Falló la pregunta a Claude (token vencido, sin cuota, tardó demasiado). Inténtalo de nuevo, o escríbelo a mano |
| «Ya se está generando una propuesta para este proyecto.» | Espera: solo hay un borrador a la vez por proyecto |
| Guardé el contexto y la IA no lo tuvo en cuenta | Vale desde el **siguiente** mensaje, no el que ya está en curso. Con **Cursor**, no se sabe si lee `.cursor/rules` sin pantalla: avisa |
| El contexto aparece en **Cambios** | No debería: DevPod lo oculta con `.git/info/exclude`. Si pasa, el repo puede tener otro `.git/info/exclude` o una carpeta `.claude` propia: avisa |
| Borré el archivo y volvió | Es lo esperado: DevPod lo reescribe antes de cada mensaje. Para quitarlo, vacía el contexto y guarda |

## Versiones y actualizaciones

| Qué ves | Qué hacer |
| --- | --- |
| «Hay una versión nueva» y la app se recarga | Es lo esperado cuando se despliega un cambio del front. Lo que estabas escribiendo vuelve solo. Si no se actualiza, pulsa **Actualizar ahora** |
| «No se pudo actualizar solo…» | La recarga no trajo la versión nueva (la caché del navegador o de un proxy). Pulsa el botón; si sigue igual, cierra la app del todo y ábrela de nuevo. En una app instalada en el celular, ciérrala desde los apps recientes |
| El workflow falla en «Check» | No se despliega nada hasta que `typecheck`, `lint` y las pruebas pasen. Arréglalo y empuja otra vez. Solo en una emergencia, ejecútalo a mano (**Run workflow**) con «Deploy without running…» |
| El workflow falla en «Push the version commit and the tags» | `main` avanzó mientras corría, o tiene protección de rama. Mira [Configurar](15-versiones-y-actualizaciones.md#configurar-una-vez). Si solo avanzó, el siguiente push lo resuelve |
| «Faltan los secretos COOLIFY_URL…» | Agrégalos en GitHub (Settings → Secrets and variables → Actions) |
| Se despliega dos veces por cada push | El deploy automático de Coolify sigue encendido. Apágalo en la app de DevPod → Webhooks |
| «Pasaron 15 minutos y la app no corre el commit…» | El build de Coolify falló o tardó más. Mira sus logs |
| `git push` dice que `main` avanzó | El workflow agregó un commit `chore(release)`. Haz `git pull --rebase` |
| El tag no existe aunque desplegué | Ese push no cambió ni el front ni el back (solo docs, tests…): no hay versión nueva |

## Pantalla del celular

| Qué ves | Qué hacer |
| --- | --- |
| Al escribir varias líneas en el chat, el menú de abajo sube o la página se desplaza | Desde F35 la app se ajusta a la parte visible mientras el teclado está abierto. Si en tu celular sigue pasando, avisa con el modelo, el navegador (o si es la app instalada) y qué se mueve: es un ajuste que depende del teclado de cada sistema |

## Dictado por voz

| Qué ves | Qué hacer |
| --- | --- |
| No aparece el botón del micrófono | Tu navegador no tiene reconocimiento de voz (Firefox no lo tiene). Usa Chrome o Safari. En un iPhone, si instalaste la app en la pantalla de inicio y no sale, ábrela desde Safari |
| «El navegador no dejó usar el micrófono. Permítelo en los ajustes del sitio.» | Entra a los ajustes del sitio en tu navegador, permite el micrófono y recarga la página |
| «No se oyó nada. Inténtalo de nuevo.» | No se detectó voz. Acerca el micrófono, habla un poco más fuerte y toca el micrófono otra vez |
| «No hay conexión con el servicio de voz del navegador.» | El dictado necesita internet, porque el navegador manda el audio a su servicio de voz |
| Se envió antes de terminar mi frase | El navegador cierra la frase cuando haces una pausa larga (cerca de 2 segundos). Habla sin pausas largas, o toca el micrófono para cancelar y corrige antes de enviar |
| Entendió mal lo que dije | Toca el micrófono mientras habla para cancelar: el texto queda en el cuadro y puedes corregirlo antes de enviar |

## Editar archivos

| Qué ves | Qué hacer |
| --- | --- |
| No aparece el botón **Editar** | El archivo es una imagen, es binario, no está en UTF-8, pesa más de 512 KB, o el proyecto no está listo. Solo se editan archivos de texto completos |
| «Claude está trabajando en este proyecto. Guarda cuando termine.» | Hay un turno en curso. Tu texto sigue en el editor: pulsa **Guardar** cuando termine, o **Detener** el turno |
| «El archivo cambió en el proyecto desde que lo abriste.» | Claude u otra persona lo modificó. **Guardar de todos modos** pisa esa versión con la tuya; **Descartar lo mío** vuelve a la versión del proyecto |
| «El archivo es demasiado grande para editarlo aquí (máximo 512 KB).» | Reduce el texto, o edítalo con Claude en el chat |
| «El texto tiene caracteres que no se pueden guardar (NUL).» | Quita el carácter nulo; en un archivo de texto no debería haber ninguno |
| No veo la barra de símbolos | Solo aparece en pantallas táctiles o angostas, mientras editas. En un escritorio ancho con ratón no se muestra |
| La barra de símbolos queda tapada por el teclado | Avísalo con el modelo de tu celular y su navegador: la posición sobre el teclado depende de cómo cada uno lo maneja |
| Escribí algo, cambié de archivo y volví | El borrador sigue ahí y se reabre solo. Si cerraste o recargaste la página, se perdió |

## Crear, renombrar y eliminar archivos

| Qué ves | Qué hacer |
| --- | --- |
| «Ya existe un archivo o carpeta con ese nombre.» | Nada se reemplaza. Elige otro nombre, o elimina primero lo que existe |
| «Esa carpeta es parte del proyecto (la de un repo, specs o graphify-out)…» | Esas carpetas no se crean, mueven ni borran desde aquí. Para quitar un repo usa **Editar proyecto → Repos** |
| «Ese nombre no sirve…» | El nombre no puede estar vacío, ser `.git`, ni llevar `..`, `\` o caracteres de control |
| «No se puede mover algo a sí mismo ni dentro de sí mismo.» | Una carpeta no puede ir dentro de sí misma |
| «Ese archivo o carpeta ya no está en el proyecto.» al mover | La carpeta de destino no existe: créala primero |
| «Claude está trabajando en este proyecto…» al crear, mover o borrar | Espera a que termine el turno, o pulsa **Detener** |
| Borré un archivo por error | Mira **Cambios**: sale como borrado. **Descartar** lo recupera solo si estaba publicado (Descartar vuelve todo el repo al último commit publicado, así que también quita tus otros cambios) |

## Cursor

Los mensajes de Cursor (sesión o API key rechazada, no aparece «Nueva conversación con Cursor», chat que empezó de nuevo) están en el [tema 13](13-cursor.md).

## Iniciar sesión con Claude desde la app

| Qué ves | Qué hacer |
| --- | --- |
| «Se acabó el tiempo. Inicia el proceso de nuevo.» | Pasaron 10 minutos. Pulsa **Iniciar sesión con Claude** otra vez |
| «Claude no aceptó el código. Inicia el proceso de nuevo y pega el código completo.» | El código estaba incompleto o venció. Cópialo entero (con lo que va después del `#`) |
| «Claude no respondió al código…» | Pasaron 90 segundos sin respuesta. Empieza de nuevo |
| «No se pudo ejecutar el inicio de sesión (faltan python3 o claude en el pod)» | La imagen del pod está incompleta; vuelve a desplegarla |
| «Ya hay un inicio de sesión en curso» | Otro admin tiene uno abierto: termínalo o pulsa **Cancelar** |
| Nada de lo anterior funciona | Usa la [Opción B](03-sesion-de-claude.md): `claude setup-token` en tu computador y el secreto en Coolify |

## Crear y abrir proyectos

| Qué ves | Qué hacer |
| --- | --- |
| «Ya existe un proyecto con ese nombre.» | Elige otro nombre |
| «Hay un proyecto archivado con ese nombre» | Un proyecto archivado conserva su nombre. Elige otro, o elimina el archivado |
| «El link debe ser un repo de GitHub por HTTPS» | Usa `https://github.com/usuario/repo` |
| «GitHub rechazó el token» | Revisa que esté bien copiado y que no haya vencido |
| «`usuario/repo` no existe en GitHub, o este token no lo ve. ¿Quieres crearlo ahora?» | El repo no existe: elige privado o público y **Crear el repo y continuar** ([tema 4](04-proyectos.md)). Si debería existir, el token no lo incluye (en un token fine-grained, agrégalo a la lista de repos) y conviene **No, corregir el link** |
| «El token no puede subir cambios a este repo» | Dale el permiso **Contents: lectura y escritura** |
| «GitHub no deja crear repos con este token» | Dale **Administration: lectura y escritura** y acceso a **All repositories** |
| «No existe esa organización, o el token no puede crear repos en ella» | Revisa el nombre de la organización y que el token pertenezca a ella |
| «GitHub no aceptó ese nombre» | Probablemente ya existe un repo con ese nombre en esa cuenta (o existe y tu token no lo ve). No se creó nada |
| «El token de GitHub no puede agregar claves de despliegue a este repo» | Dale **Administration: lectura y escritura** sobre el repo ([tema 8](08-preview-y-coolify.md)) |
| El proyecto quedó en **error** | La pantalla muestra el motivo. Elimínalo y créalo de nuevo |
| Un repo adicional quedó en **error** | Quítalo y agrégalo otra vez (revisa el link y el token) |
| «Esa carpeta ya existe en el proyecto» / «está reservada» | Elige otro nombre de carpeta; no valen `specs`, `graphify-out`, `node_modules` ni nombres que empiecen con punto |
| «Un proyecto puede tener hasta 5 repos adicionales» | Es el máximo; crea otro proyecto |

## Publicar y traer

| Qué ves | Qué hacer |
| --- | --- |
| «No hay cambios para publicar.» | No hay nada pendiente respecto al último commit publicado |
| «Los cambios cambiaron desde que los revisaste. Revisa el diff de nuevo.» | Claude (u otro chat) modificó archivos mientras mirabas. Vuelve a revisar y publica |
| «La rama de preview … en GitHub tiene commits que no están aquí. No se forzó el push…» | Alguien subió commits por fuera. Abre el menú de git en Cambios y usa **Traer de GitHub (pull)**, luego vuelve a publicar ([tema 6](06-chat-y-cambios.md)) |
| «Hay cambios sin commit. Publícalos, descártalos o guárdalos aparte…» | Cambiar de rama, rebasar y recuperar lo guardado piden la carpeta limpia: usa **Publicar**, **Descartar** o **Guardar cambios aparte** en el menú de git |
| «Hay un rebase o un merge a medias» | Un rebase se detuvo por conflictos. La conversación que se abrió debe terminarlo; si no, pídele a la IA en ese chat que lo termine o lo cancele (`git rebase --abort`) |
| «No se forzó» / «cambió desde la última vez que se leyó» al subir forzado | Alguien subió algo a esa rama después de tu última lectura (o nunca se leyó aquí). Usa **Actualizar ramas**, revisa qué hay y vuelve a intentar |
| «GitHub rechazó el push (¿rama protegida o token sin permiso de escritura?)» | Quita la protección de la rama de preview o corrige el permiso del token. El commit quedó guardado en el pod |
| «No se pudo subir a GitHub… puedes reintentar» | Falla de red o de GitHub. Reintenta; el commit ya está hecho |
| «Este proyecto no tiene un token de GitHub guardado para publicar.» | El proyecto fue archivado o su token se borró. Cambia el token en **Editar proyecto** |
| Con varios repos, uno falló y los demás no | Es lo esperado: los demás quedaron publicados. Usa **Reintentar** en el que falló |
| «La configuración de git del proyecto tiene algo que el servidor no ejecuta» | El repo declara un filtro de git u otra cosa que DevPod no ejecuta por seguridad. Quítalo del repo |
| «No se encontró el último commit publicado…» | Se reescribió el historial del repo. Habla con quien administra el pod |

## Preview y Coolify

| Qué ves | Qué hacer |
| --- | --- |
| Preview dice **Sin Coolify** | El pod no tiene `COOLIFY_API_*` ni una conexión guardada, o el repo no tiene el UUID de su app ([tema 8](08-preview-y-coolify.md)) |
| Preview dice **Sin datos** | Coolify no respondió; el mensaje explica por qué. Revisa su dirección y el token |
| **Falló** | El build falló en Coolify: mira sus logs |
| «Primero conecta Coolify con un token de escritura» | Conecta Coolify en **Configuración → Coolify** |
| «Coolify respondió 403…» o «sin permiso» | El token no tiene `read`, `write` y `deploy` (y `read:sensitive` para las bases de datos) |
| «Coolify respondió 422: campo: …» | Tu versión de Coolify no acepta ese campo o valor. El mensaje dice cuál; corrígelo en el formulario, o avisa si es un fallo de DevPod |
| «El nombre solo lleva letras, números y guion bajo (_)…» junto a una variable | El nombre de una variable (o la «variable que recibe su URL» de una base de datos) tiene un espacio, un guion, un punto o empieza con un número. Usa por ejemplo `DATABASE_URL`. El formulario marca el campo en rojo y no envía nada hasta que lo corrijas |
| «Línea 3: Debe ser NOMBRE=valor» (en el modo desarrollador) | Esa línea del texto `.env` no tiene `=` o su nombre no es válido. Corrígela: el formulario no se envía hasta entonces |
| «La ruta empieza con / y solo lleva letras…» junto a un archivo Docker | La ruta del Dockerfile o del compose debe empezar con `/` y no puede llevar `..` ni espacios. Por ejemplo `/Dockerfile.prod` |
| «Falta el nombre de la variable» | Hay una fila con valor pero sin nombre: ponle nombre o quítala |
| La base de datos se creó pero «Coolify no mostró su URL» | Falta el permiso `read:sensitive` en el token. Copia la URL a la variable en Coolify |
| «Este repo ya tiene una app de Coolify» | Un repo solo crea su app una vez desde aquí; edita la existente en Coolify |
| La app creada con clave de despliegue no se despliega al publicar | Falta la conexión guardada (se quitó o el token perdió el permiso `deploy`). Reconéctala, o lanza el deploy desde Coolify |

## Base de datos

| Qué ves | Qué hacer |
| --- | --- |
| «No se pudo llegar a la base de datos…» (con `ECONNREFUSED`, `ENOTFOUND` o `EHOSTUNREACH`) | Casi siempre es la red: el pod de DevPod no está en la misma red de Docker que la base de datos, o el host no es el nombre interno. Mira [el tema 14](14-base-de-datos.md) |
| «La base de datos rechazó el usuario o la contraseña.» | Revisa el usuario y la contraseña; al editar, la contraseña vacía conserva la guardada |
| «Esa base de datos no existe en el servidor.» | El nombre de la base está mal (no es el nombre del recurso en Coolify, sino el de la base dentro de Postgres) |
| «Hay un problema con la conexión segura.» | Cambia la opción de TLS: desactivada o requerida |
| «Ese host no se puede usar: es este mismo pod…» | `localhost`, `127.x` y las direcciones reservadas están prohibidas. Usa el nombre interno de la base de datos |
| «Este proyecto está en modo solo lectura: esa consulta cambia datos…» | Un admin puede desactivar el **Modo solo lectura** en la tarjeta Base de datos (Preview). Usa un usuario de la base con los permisos mínimos |
| «Esta tabla no tiene clave primaria…» al editar una celda | Solo se editan filas de tablas con clave primaria. Usa la consola con un `UPDATE ... WHERE` |
| «El cambio habría tocado N filas y no 1: no se guardó nada.» | La fila cambió o se borró desde que abriste la tabla. Vuelve a abrirla y repite el cambio |
| «La clave primaria no se edita desde aquí.» | Cambia la clave con un `UPDATE` en la consola |
| «La transacción la maneja el panel…» o «COPY no se puede usar…» | No uses `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` ni `COPY`. Para ver qué haría una sentencia sin guardarla, usa **Probar sin guardar** |
| «cannot run inside a transaction block» | Sentencias como `VACUUM` o `CREATE INDEX CONCURRENTLY` no pueden correr dentro de una transacción, y el panel siempre usa una. Ejecútalas con otra herramienta |
| «Este panel solo lee: usa SELECT, WITH, SHOW, EXPLAIN, TABLE o VALUES.» | La consulta empieza con otra palabra que no es SQL válido para el panel (vacía, un número o una orden de psql como `\dt`) |
| «La consulta tardó demasiado (límite de 10 segundos)…» | Acótala (`WHERE`, `LIMIT`) o usa `EXPLAIN` para ver por qué es lenta |
| «Hay varias consultas en curso en este proyecto.» | Espera un momento: hay un máximo de 3 a la vez |
| No veo el botón para conectar | Solo los admins conectan, editan o desconectan |
| Probar conexión avisa de superusuario o de escritura | Crea un usuario de solo lectura y úsalo aquí |

## Rollback

| Qué ves | Qué hacer |
| --- | --- |
| No hay botón **Desplegar esta versión** en una publicación | La publicación falló al subir, el repo no tiene app de Coolify enlazada, o es la más nueva (esa solo tiene botón mientras haya un rollback activo) |
| «Primero conecta Coolify con un token de escritura…» | El rollback usa la conexión guardada: un admin la crea en **Configuración → Coolify** |
| «Coolify respondió 422: git_commit_sha…» | Tu versión de Coolify no acepta fijar el commit por la API. Avisa para ajustarlo; mientras, usa el **Rollback** de la propia app en Coolify |
| El deploy salió igual que antes | Coolify ignoró el commit pedido. Es lo que falta verificar; avisa |
| La app sigue sirviendo la versión vieja después de publicar | Mira que la publicación subió bien y que la conexión de Coolify sigue guardada: Publicar necesita quitar la fijación con ella. Si no, usa **Volver a la más nueva** |

## Eliminar y archivar

| Qué ves | Qué hacer |
| --- | --- |
| «Escribe el nombre del proyecto tal como está para confirmar.» | El nombre debe coincidir (mayúsculas incluidas) |
| «El proyecto todavía se está creando» | Espera a que termine o falle |
| «Claude está trabajando en este proyecto…» | Detén el turno y vuelve a intentar |

## Acceso

| Qué ves | Qué hacer |
| --- | --- |
| No llega el código por correo | El correo debe estar invitado en **Personas** (o en `ADMIN_EMAILS`), y Resend debe tener tu dominio verificado. Por seguridad, la pantalla responde igual si el correo no existe |
| El servidor no arranca | Falta una forma de acceso, `MASTER_KEY` tiene un formato inválido, o definiste `ANTHROPIC_API_KEY`. Mira los logs del contenedor |
| Los tokens guardados dejaron de funcionar tras un cambio | Cambiaste la `MASTER_KEY`. Con otra clave no se pueden leer; vuelve a la anterior o vuelve a cargar los tokens |
| La app no sigue el modo claro/oscuro del dispositivo | En **Configuración → Apariencia** elige **Sistema** ([tema 18](18-apariencia.md)) |
