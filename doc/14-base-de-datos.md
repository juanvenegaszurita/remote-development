# 14. Base de datos del proyecto (PostgreSQL)

Cada proyecto puede conectarse a una base de datos **PostgreSQL** (por ejemplo, la que creaste en Coolify) y verla desde la app: sus tablas, sus filas y una consola de consultas. Por defecto **solo lee** (modo solo lectura); un admin puede activar la escritura, con salvaguardas ([más abajo](#modo-solo-lectura-y-escritura)).

La conexión está en la pestaña **Preview**, en la sección **Base de datos**.

> **Estado de esta función:** se construyó sin poder probarla contra un PostgreSQL ni una red de Coolify reales (las pruebas usan una base simulada). Lo primero que conviene hacer es **Probar conexión** y leer una tabla. Si algo falla, el mensaje dice qué.

## Antes de empezar: la red

Una base de datos de Coolify solo se alcanza por su **nombre interno** (algo como `k0abc123-postgres`), y solo desde contenedores que estén en **su misma red de Docker**. Si el pod de DevPod no está en esa red, la conexión falla con «No se pudo llegar a la base de datos…».

Para ponerlo en la red (una vez, en el pod de DevPod):

1. En Coolify, abre la aplicación de DevPod → **Advanced** y activa **Connect to Predefined Network**. Vuelve a desplegar.
2. Si usas el `docker-compose.yml` del repo y la opción anterior no está disponible, agrega la red de Coolify al servicio (el nombre `coolify` es el de la red por defecto; si tu base de datos está en otra red, usa el nombre de esa):

```yaml
services:
  devpod:
    networks:
      - default
      - coolify
networks:
  coolify:
    external: true
```

No hace falta abrir ningún puerto de la base de datos a Internet, y no se debe. Para saber si funcionó, usa **Probar conexión** en el panel.

## Conectar (admins)

1. En Coolify, abre tu base de datos y copia la URL **interna** (**Postgres URL (internal)**).
2. En DevPod, **Preview → Base de datos → Conectar base de datos**.
3. Pega la URL en el primer campo: llena el host, el puerto, la base, el usuario y la contraseña. La URL no se guarda.
4. **Conexión segura (TLS):** déjala desactivada, que es lo normal dentro de la red de Coolify. «Requerida» cifra la conexión sin verificar el certificado.
5. Deja marcada **Solo lectura (recomendado)** salvo que necesites escribir.
6. **Guardar**. La contraseña se guarda cifrada y nunca se vuelve a mostrar.

Solo los **admins** conectan, editan o desconectan, porque la dirección apunta a la red interna del servidor. Todos los que tienen el proyecto pueden **explorarla**.

> **Crea un usuario de solo lectura** para esto (por ejemplo, con `GRANT SELECT` y nada más). El panel solo ejecuta consultas de lectura, pero un usuario con permisos de escritura o un superusuario sigue siendo un riesgo. **Probar conexión** avisa si el usuario es superusuario o puede escribir.

## Explorar

- **Tablas:** lista las tablas y vistas (sin las del sistema), con un estimado de filas y su tamaño. Al tocar una ves sus columnas y las primeras 100 filas, con **Anterior** y **Siguiente**.
- **Consulta:** escribe SQL y pulsa **Ejecutar** (o **Ctrl+Enter**). En modo solo lectura solo se aceptan consultas que leen: `SELECT`, `WITH`, `SHOW`, `EXPLAIN`, `TABLE` y `VALUES`.
- Un valor nulo se muestra como *NULL*. Las celdas muy largas se cortan.

Límites: 500 filas por consulta, 10 segundos por consulta y 3 consultas a la vez por proyecto.

## Modo solo lectura y escritura

En la tarjeta **Base de datos** (Preview), los admins tienen el interruptor **Modo solo lectura**. Viene **activado**. Al desactivarlo (pide confirmación):

- **Cualquier persona con acceso al proyecto** puede ejecutar consultas y scripts que **cambian datos** (`INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER`, `DROP`, `TRUNCATE`...) y **editar celdas** de las tablas, mientras el modo esté desactivado. Quien conecta la base y mueve el interruptor sigue siendo solo un admin. Por eso conviene volver a activar el modo solo lectura cuando termines.
- En la consola, una consulta que cambia datos tiene dos botones: **Probar sin guardar** (la ejecuta y la **deshace**, para ver cuántas filas afectaría) y **Ejecutar y guardar**, que **pide confirmación** mostrando la sentencia. Lo que se guarda **no se puede deshacer desde aquí**.
- Una consulta que solo lee sigue corriendo como siempre, en una transacción de solo lectura.
- **Scripts:** puedes pegar varias sentencias separadas por `;` (hasta 50). Se ejecutan **en una sola transacción**: si una falla, no se guarda ninguna, y **Probar sin guardar** las deshace todas. Un `;` dentro de un texto, un nombre entre comillas, un `$$...$$` o un comentario no corta. La transacción la maneja el panel: `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` y `COPY` no se aceptan en ningún lugar del script. Un script no puede pasar de 30 segundos en total. Lo que no puede correr dentro de una transacción (`VACUUM`, `CREATE INDEX CONCURRENTLY`...) tampoco.
- **Editar una celda:** en **Tablas**, con el modo desactivado, toca una celda para cambiar su valor. Solo funciona en tablas con **clave primaria** (la fila se identifica por ella, y la clave no se edita) y no en vistas. Primero escribes el valor (o lo dejas en NULL), luego **Revisar cambio** muestra la fila, el valor de antes y el de después, y **solo al confirmar** se guarda. Si el cambio no tocara **exactamente una fila**, no se guarda nada. El valor viaja como texto y Postgres lo convierte al tipo de la columna.
- Volver a activar el modo solo lectura corta las escrituras al instante y no pide confirmación.
- El servidor deja una línea en su log por cada sentencia que cambia datos (proyecto, comando, filas, si se guardó), **sin el texto de la consulta**.
- Lo que el usuario de la base de datos puede hacer sigue limitado por sus propios permisos: es la última barrera. Para escribir, usa un usuario con solo los permisos que necesitas.

## Qué protege los datos

| Capa | Qué hace |
| --- | --- |
| Solo lectura | Con el modo activado (lo normal), cada consulta corre en una transacción `READ ONLY` que siempre se deshace, con una sola sentencia por conexión: no se puede salir de ella con `COMMIT; ...` |
| Escritura | Solo con el modo desactivado, para quien tiene el proyecto, en una transacción que el panel maneja y con commit explícito: sin confirmar, se ejecuta y se deshace. Editar una celda exige además clave primaria y exactamente una fila afectada |
| Filtro | En solo lectura, solo se aceptan textos que empiezan por una palabra de lectura; lo demás se rechaza antes de conectar. En ningún modo se aceptan `COPY` ni el control de transacciones |
| Tiempo y tamaño | 10 s por consulta, 500 filas, celdas cortadas |
| Direcciones | Nunca se conecta a `localhost`, a `127.x`, ni a direcciones reservadas o de metadatos (`169.254.x`). Se comprueba todo lo que resuelve el nombre y se conecta a la dirección comprobada |
| Contraseña | Cifrada con la `MASTER_KEY`; no llega al navegador, a los logs ni a los mensajes de error |
| Claude | **No** tiene acceso a esta conexión: no ve la contraseña ni los datos, y no puede consultarla |

## Problemas

Los mensajes y qué hacer están en [Problemas comunes](12-problemas-comunes.md#base-de-datos).
