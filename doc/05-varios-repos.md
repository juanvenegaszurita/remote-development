# 5. Varios repos en un proyecto

Un proyecto puede agrupar varios repos que Claude trabaja **juntos**: por ejemplo la API y la web. Hay un solo chat, un solo grafo de código y un solo flujo Spec-Driven, pero cada repo conserva su propio git, su propio token y su propia rama de preview.

## Cómo queda en el servidor

Con **un repo**, la carpeta del proyecto es el repo (`/workspace/projects/mi-app/`).

Con **varios repos**, la carpeta del proyecto es una carpeta contenedora **sin git propio**, y cada repo está en su subcarpeta, todos a la misma altura:

```
/workspace/projects/mi-app/      ← no es un repo; aquí corre Claude
  api/                           ← repo independiente (su propio .git)
  web/                           ← repo independiente (su propio .git)
  graphify-out/                  ← un solo grafo de todo
  specs/  .specify/              ← specs (solo en proyectos Spec-Driven)
  .claude/rules/devpod-workspace.md
```

Ningún repo contiene a otro. Para Claude eso significa: ve todo a la vez, pero los commits se hacen **dentro de la carpeta de cada repo**, y nunca mezcla uno con otro.

Lo que está en la carpeta contenedora (el grafo, las specs, el mapa de repos) **no pertenece a ningún repo**: no se versiona ni se publica. El archivo `.claude/rules/devpod-workspace.md` lo escribe DevPod y le explica a Claude qué repos hay, su rol y su rama; no lo edites a mano.

> Si un repo trae su propio `CLAUDE.md`, Claude solo lo lee cuando trabaja dentro de ese repo (lo carga al tocar sus archivos). El mapa le indica que lo lea antes de empezar.

## Crear un proyecto con varios repos

En **Nuevo proyecto**, después del primer repo, agrega los demás (hasta 5 adicionales). Para cada uno indicas el link, la **carpeta** (por defecto el nombre del repo), su **rol** (frontend, backend u otro), su token (si lo dejas vacío se usa el del primer repo, y se comprueba que tenga permiso en el repo nuevo), su rama de preview y, si la tiene, su app de Coolify.

Un repo que falla al clonarse queda en **error** sin detener el proyecto: lo quitas o lo agregas de nuevo.

Si el link de alguno de los repos **no existe** en GitHub, el formulario te pregunta si crearlo, igual que con el primero ([tema 4](04-proyectos.md)); puedes crear varios en el mismo envío.

## Agregar un repo a un proyecto existente

**Editar proyecto → Repos → Agregar repo.** Solo se puede cuando Claude no está trabajando en el proyecto.

Si el proyecto tenía **un solo repo**, DevPod lo **convierte** al agregar el segundo:

- el repo existente se **mueve a su propia carpeta** (con su historial, su rama y sus cambios sin commit, intactos);
- DevPod borra lo que había escrito para el esquema anterior y reinstala Graphify (y Spec Kit, si es Spec-Driven) en la carpeta contenedora;
- el repo nuevo se clona al lado.

Tu **conversación con Claude sigue** (la carpeta de trabajo de Claude no cambia), pero las rutas que Claude recuerde de antes cambian: lo que estaba en la raíz del repo ahora está en `<carpeta-del-repo>/`. Claude lo resuelve con el mapa de repos.

Si tu proyecto venía de la versión anterior de DevPod, con los repos adicionales **dentro** del primero, se convierte solo la primera vez que arranca el servidor nuevo.

La carpeta de un repo no puede llamarse `specs`, `graphify-out`, `node_modules`, ni empezar con punto, ni coincidir con la de otro repo.

## Qué cambia en el día a día

- **Cambios:** una sola lista, con la carpeta del repo al inicio de cada ruta (`api/src/x.ts`, `web/src/y.tsx`), agrupada por repo. Cada repo se mide contra su **último commit publicado**.
- **Publicar:** hace un commit con el mismo mensaje en **cada repo que cambió** y sube cada uno a **su** rama de preview con **su** token. No es atómico entre repos: si uno falla (por ejemplo, GitHub tiene commits nuevos en su rama), los demás quedan publicados y el panel muestra el resultado de cada uno, con **Reintentar** solo para el que falló.
- **Descartar:** se puede por repo.
- **Spec-Driven:** la constitución, la spec y el plan cubren todos los repos, y cada tarea empieza con la carpeta del repo que cambia (`web/: agregar el precio al carrito`). La rama de la feature tiene el mismo nombre en todos los repos.
- **Preview:** cada repo puede tener su propia app de Coolify, y la pestaña Preview muestra una tarjeta por repo.

## Editar y quitar repos

En **Editar proyecto → Repos** puedes cambiar el rol, la rama de preview y la app de Coolify de cada repo.

- **El primer repo no se puede quitar**; su rama, su app y su token se cambian en el formulario de arriba.
- **Quitar** otro repo (solo sin turnos en curso) borra su token y mueve su carpeta a una papelera del servidor, fuera de la carpeta del proyecto: Claude deja de verla. Lo que no publicaste queda ahí, pero ya no desde DevPod.

Si quitas todos los repos adicionales, el proyecto sigue siendo una carpeta contenedora con un repo dentro.
