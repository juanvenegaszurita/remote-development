# 8. Preview y Coolify

Cuando publicas, DevPod sube los cambios a la **rama de preview** de tu repo. Una app en Coolify conectada a esa rama la construye y la despliega en su propio dominio: ese es tu **preview**. Hay dos cosas que configurar: que exista la app en Coolify, y que DevPod pueda seguir su estado.

## La pestaña Preview

Muestra, por cada repo con app de Coolify, el estado del último deploy y el link a la app:

| Estado | Qué significa |
| --- | --- |
| **Sin Coolify** | El pod no tiene conexión con Coolify, o el repo no tiene el UUID de su app |
| **Sin deploy** | La app existe pero todavía no se desplegó nada |
| **Construyendo** | Coolify está construyendo lo que acabas de publicar. DevPod le sigue la pista y avisa cuando cambia |
| **En línea** | Terminó bien; aparece el link |
| **Falló** | El build falló; revisa los logs en Coolify |
| **Sin datos** | Coolify no respondió; el mensaje dice por qué |

En el escritorio el estado también aparece como un chip en la cabecera. Con varios repos hay una tarjeta (y un chip) por repo.

## Seguir el estado de los deploys

Para que DevPod lea el estado necesita hablar con Coolify. Hay dos maneras:

- **Variables del pod:** `COOLIFY_API_URL` y `COOLIFY_API_TOKEN`, con un token de **solo lectura** (`read`). Sirve para seguir deploys, nada más.
- **Conexión guardada desde la app** (la de abajo): un token de escritura que además permite crear apps. Si existe, **tiene prioridad** sobre las variables.

Cada proyecto (o cada repo) se enlaza a su app de Coolify con el **UUID de la app**, que indicas al crear el proyecto o en **Editar proyecto**. Normalmente aparece en la dirección de la página de la app en Coolify.

## Crear la app a mano en Coolify

Si prefieres hacerlo tú: en Coolify crea una aplicación desde tu repo, con la rama de preview, y activa el deploy automático por webhook de GitHub. Copia su UUID en DevPod. Cada publicación dispara el deploy por el webhook de GitHub.

## Crear la app desde DevPod

Un admin conecta Coolify una vez y después crea, con un formulario, la app de cada repo (y sus bases de datos) sin entrar a Coolify.

> **Estado de esta función:** se construyó sin poder probarla contra una instancia real de Coolify, a partir de lo que se conoce de su API v4. Si tu versión rechaza algún campo, Coolify responde con la lista y **DevPod la muestra tal cual** en la pantalla. Revisa los pasos del resultado la primera vez, y avisa para ajustar lo que haga falta.

### 1. Conectar Coolify (una vez, solo admins)

1. En Coolify: **Keys & Tokens → API tokens**. Crea un token con los permisos **read**, **write**, **deploy** y **read:sensitive**. (El último hace falta para que Coolify muestre la URL de las bases de datos que cree.)
2. En DevPod, abre **Configuración → Coolify**, escribe la **dirección** (por ejemplo `https://coolify.tudominio.cl`) y pega el token.
3. Pulsa **Comprobar y guardar**. DevPod lista los servidores de Coolify para comprobar que funciona; si lo rechaza, ves el motivo y **no se guarda nada**.

El token se guarda cifrado y no se vuelve a mostrar.

> **Cuidado con este token.** Puede crear, cambiar y borrar todo en tu Coolify, y no se puede limitar a unas pocas apps. Créalo solo para DevPod y revócalo si ya no lo usas. DevPod **solo crea e inicia**: nunca edita ni borra algo que ya exista.

### 2. Crear la app de un repo

1. Abre **Editar proyecto → Repos**. Cada repo sin app muestra **Crear app en Coolify** (solo los admins lo ven).
2. Opcional: escribe un **texto de ayuda para Claude** (hasta 2000 caracteres) con lo que ya sabes, por ejemplo «Es Next.js con Postgres. Usa Dockerfile.prod y escucha en el puerto 8080». Claude lo sigue antes que sus suposiciones. Después pulsa **Proponer con Claude**; si la propuesta no te convence, ajusta el texto y pídela de nuevo. Claude lee el árbol de archivos y los archivos clave del repo (`package.json`, `Dockerfile`, `.env.example`…) y propone: nombre, tipo de build, puerto, carpeta, variables de entorno y bases de datos. **No ejecuta nada ni toca el repo**, y su propuesta es solo un punto de partida.
3. **Revisa y corrige** cada campo:
   - **Tipo de build:** Nixpacks (detecta el lenguaje), Dockerfile del repo, sitio estático o Docker Compose. Con **Dockerfile** o **Docker Compose** aparece el campo **Archivo Dockerfile** o **Archivo de Docker Compose**: la ruta dentro de la carpeta del repo, que empieza con `/` (por ejemplo `/Dockerfile.prod` o `/docker-compose.prod.yml`). Si es la de siempre (`/Dockerfile`, `/docker-compose.yaml`), Coolify la encuentra solo.
   - **Puerto** de la app, **carpeta del repo** (si la app no está en la raíz) y **dominio** (vacío: Coolify elige uno).
   - **Servidor, proyecto y entorno de Coolify**: existentes o nuevos.
   - **Variables de entorno:** puedes pegar o editar todas juntas con **Modo desarrollador** (como la «Developer view» de Coolify): un texto `.env` con `NOMBRE=valor` por línea, `#` para comentarios y comillas para los valores con espacios. Una línea mal escrita se marca con su número y no se envía hasta corregirla. **Vista normal** vuelve a las filas. Los valores se ven en texto plano en esa vista; «Al construir» se cambia en la vista normal. En la vista normal los valores se escriben ocultos. El botón con el **ojo** de cada variable muestra su valor (y lo vuelve a ocultar), para revisar lo que pegaste antes de crear. «Al construir» las hace visibles durante el build.
   - **Bases de datos:** tipo, nombre y la variable que recibirá su URL. Esa casilla lleva el **nombre** de la variable (por ejemplo `DATABASE_URL`), no la URL: solo letras, números y guion bajo, sin espacios ni guiones, y sin empezar con un número. Vacía, la URL no se agrega a las variables.
4. Elige **cómo lee Coolify tu repo privado**:
   - **GitHub App que ya tiene Coolify:** la más simple, si ya la configuraste en Coolify.
   - **Clave de despliegue que crea DevPod:** DevPod genera una clave SSH (ed25519), la agrega a tu repo en GitHub como clave de **solo lectura** y la registra en Coolify. Hace falta que el token de GitHub del repo tenga **Administration: lectura y escritura**. Si luego la app no se crea, DevPod quita la clave de GitHub.
5. Pulsa **Crear en Coolify**. Puedes dejar marcado **Lanzar el primer deploy al terminar**.

### 3. Qué se crea

En este orden: el proyecto y el entorno de Coolify (si no existen) → las bases de datos (se crean, se inician y se lee su URL) → el acceso al repo → la aplicación → las variables (incluida la URL de cada base de datos) → el primer deploy.

Al terminar ves **cada paso** con ✓ (hecho), ✗ (falló) o – (omitido), y el link de la app. El repo queda enlazado a su app apenas esta existe. **Si un paso falla, lo ya creado se queda como está** (DevPod no deshace nada, salvo la clave de GitHub); arregla lo que falló en Coolify o repite desde ahí.

Un repo que ya tiene app no puede crear otra desde aquí.

### 4. Quién dispara los deploys después

| Cómo lee Coolify el repo | Cómo se despliega al publicar |
| --- | --- |
| GitHub App | Por el **webhook de GitHub**, como una app creada a mano |
| Clave de despliegue | No hay webhook de GitHub, así que **DevPod le pide a Coolify construir** justo después de cada **Publicar**, y sigue ese deploy |

Esto último solo funciona mientras la conexión guardada (con permiso `deploy`) siga existiendo.

## Volver a una versión anterior (rollback)

En la pestaña **Preview**, cada publicación del historial tiene el botón **Desplegar esta versión**. DevPod le pide a Coolify que construya ese commit y lo sigue como cualquier deploy. Hace falta **la conexión guardada con token de escritura** (con permiso `deploy`) y que el repo tenga su app de Coolify.

- **No cambia tu código ni tu rama:** solo cambia lo que Coolify construye. La app queda «fijada» a ese commit y la publicación aparece marcada como la versión que sirve Coolify.
- **Cómo volver:** pulsa **Volver a la más nueva** en la publicación más reciente, o **Publica** de nuevo: Publicar quita la fijación y despliega lo nuevo.
- Solo se pueden elegir publicaciones de este proyecto que subieron bien; la más nueva no tiene botón mientras no haya un rollback activo.

> **Estado de esta función:** se construyó sin poder probarla contra una instancia real de Coolify. Supone que la API acepta `git_commit_sha` al actualizar la app y que un deploy posterior construye ese commit. Si tu versión no lo respeta, el deploy saldría igual que el último: avisa para ajustarlo.

## Quitar la conexión

En **Configuración → Coolify**, **Quitar el token guardado**. DevPod ya no podrá crear apps ni pedir deploys; las apps existentes siguen como están. Si el pod tiene `COOLIFY_API_*`, se usan para seguir los deploys. Las apps creadas con clave de despliegue **dejarán de desplegarse solas** al publicar: tendrás que lanzar el deploy desde Coolify, o crear de nuevo la conexión.
