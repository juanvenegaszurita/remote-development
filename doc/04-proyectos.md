# 4. Proyectos

Un proyecto agrupa lo que Claude necesita para trabajar: sus repos de GitHub, su carpeta en el servidor, sus chats y su configuración. Dos proyectos no comparten nada salvo el pod y la sesión de Claude.

## Tokens de GitHub

DevPod clona y publica con un token de GitHub. Los guardas **una vez** y después eliges de una lista.

1. Crea un token **fine-grained** en GitHub (Settings → Developer settings → Personal access tokens). Puede cubrir una cuenta u organización completa, o solo repos concretos.
2. Permisos mínimos:
   - **Contents: lectura y escritura**, para clonar y publicar.
   - Para **crear repos** desde DevPod: además **Administration: lectura y escritura** y acceso a **All repositories** (con repos elegidos, el token no alcanzaría al repo nuevo).
   - Para que DevPod agregue una **clave de despliegue** a un repo ([tema 8](08-preview-y-coolify.md)): también **Administration: lectura y escritura** sobre ese repo.
3. En DevPod, abre **Tokens** (en la lista de proyectos, o «Tokens de GitHub» en el menú), pega el token y dale un nombre.

Los tokens guardados son **solo tuyos**, se cifran y no se vuelven a mostrar. Si renuevas uno, lo cambias en esa pantalla y llega a todos los repos que lo usan. Quitar un token no rompe los proyectos que ya lo copiaron.

El botón **¿Qué permisos necesita?** que ves junto a los campos de token repite esta lista.

## Crear un proyecto

1. Pulsa **Nuevo proyecto**.
2. Escribe el **nombre** (de él sale la carpeta en el servidor).
3. Elige el **token** guardado y el **repo** de su lista. También puedes **Crear repo nuevo** en GitHub desde ahí (en tu cuenta o en una organización, público o privado), o pegar un token y un link `https://github.com/usuario/repo`.
4. Elige el **flujo de trabajo**: **Chat libre** (pides cambios directo) o **Spec-Driven** (por fases con aprobación, [tema 7](07-spec-driven.md)). Se puede cambiar después.
5. Opcional: la **rama de preview** (por defecto `preview`), el **rol** del repo (frontend, backend u otro) y el **UUID de la app de Coolify**, si ya la tienes ([tema 8](08-preview-y-coolify.md)).
6. Si el proyecto tiene varios repos, puedes agregar hasta 5 más aquí mismo ([tema 5](05-varios-repos.md)).
7. Pulsa crear.

DevPod comprueba que el token pueda **escribir** en el repo, lo clona (un repo vacío también sirve: crea un `README.md` y el primer commit en `main`), instala Graphify para que Claude entienda el código, y construye el primer grafo. El proyecto aparece como «creando» y pasa a «listo» solo; si falla, queda en error con el motivo, y puedes eliminarlo y probar de nuevo.

## Editar un proyecto

Con el ícono de lápiz (**Editar proyecto**) cambias: el nombre visible (la carpeta no cambia), el rol del repo, el token (se valida contra GitHub antes de reemplazar el guardado), la rama de preview, la app de Coolify y el flujo de trabajo. Ahí también están **Repos** y **Compartir**.

Solo se puede editar cuando Claude **no** está trabajando en el proyecto ni hay una publicación en curso; si no, la app te lo dice y reintentas en un momento.

## Archivar

**Archivar proyecto** (ícono de archivo) lo saca de tu lista, cierra sus chats y borra su token de GitHub. **La carpeta y el historial se quedan en el servidor** y el nombre sigue ocupado. Úsalo si quieres conservarlo pero ya no verlo. No hay restaurar: para recuperar el código, lo clonas desde GitHub.

La app te avisa si hay cambios sin publicar: se quedan en la carpeta del servidor, pero ya no podrás publicarlos desde DevPod.

## Eliminar para siempre

**Eliminar proyecto** (ícono de papelera) borra todo lo que DevPod tiene del proyecto. Pide que escribas el nombre del proyecto para confirmar. Se borra:

- la carpeta con todos sus repos (también lo que no publicaste) y su copia en la papelera del servidor;
- los chats, mensajes, fases Spec-Driven e historial de publicaciones;
- los repos del proyecto y sus tokens de GitHub, y los accesos compartidos;
- lo que Claude guarda de sus conversaciones en el pod.

El nombre queda libre para crear otro proyecto desde cero.

**No** se toca nada fuera de DevPod: los repos de GitHub y las apps de Coolify siguen existiendo. Si ya no los quieres, bórralos allí. No se puede eliminar un proyecto mientras se está creando ni mientras Claude trabaja en él.

Un proyecto cuya creación falló también se puede eliminar, y así se libera su nombre para intentarlo otra vez.

## Dónde queda todo en el servidor

Cada proyecto vive en `/workspace/projects/<nombre>/`. Con un solo repo, esa carpeta **es** el repo. Con varios repos, es una carpeta que contiene a cada uno ([tema 5](05-varios-repos.md)).
