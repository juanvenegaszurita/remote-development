# 7. Spec-Driven

Con **Chat libre** le pides cambios a Claude directo. Con **Spec-Driven** el trabajo pasa por **fases con una aprobación tuya entre una y otra**, usando [GitHub Spec Kit](https://github.com/github/spec-kit). Sirve cuando la tarea es grande o ambigua y quieres revisar el qué y el cómo antes de que Claude escriba código.

El modo se elige al crear el proyecto ([tema 4](04-proyectos.md)) y se puede cambiar al editarlo. En un proyecto Spec-Driven, DevPod instala Spec Kit en la carpeta del proyecto (con varios repos, en la carpeta contenedora, sin versionar).

## Las fases

| Fase | Qué produce | Qué revisas |
| --- | --- | --- |
| **Constitución** (una sola vez por proyecto) | `constitution.md` | Los principios del proyecto: estándares, pruebas, stack permitido |
| **Especificación** | `spec.md` | Qué se construye y por qué, sin decisiones técnicas |
| **Aclaraciones** (opcional) | `spec.md` actualizado | Las respuestas a las dudas que levanta Claude |
| **Plan** | `plan.md` | La arquitectura y el stack; Claude respeta lo que ya existe |
| **Tareas** | `tasks.md` | La lista ordenada de tareas con su ID |
| **Análisis** (opcional) | Un informe en el chat | Si la spec, el plan y las tareas son coherentes (no cambia archivos) |
| **Implementación** | El código, con un commit por tarea | El diff de cada tarea |
| **Convergencia** (opcional) | `tasks.md` con tareas nuevas | Lo que todavía falta según la spec; vuelve a Implementación |

## Cómo se trabaja

1. En la pestaña **Specs**, pulsa **Nueva feature**, describe qué quieres construir y por qué, y **Iniciar feature**.
2. Claude ejecuta la fase y te muestra el **artefacto** (por ejemplo la spec).
3. Léelo y elige:
   - **Aprobar** para pasar a la fase siguiente. Nada avanza solo: DevPod no lanza la fase siguiente hasta que apruebas.
   - **Pedir cambios**: escribes tus comentarios y Claude repite **la misma fase** con ellos.
   - **Omitir**, en las fases opcionales.
4. En **Implementación** puedes **ejecutar una tarea a la vez** (el botón de cada tarea) o todas las pendientes. Cada tarea deja su commit y su diff.
5. Cuando termina, publicas desde **Cambios** ([tema 6](06-chat-y-cambios.md)).

Notas:

- Las dudas de **Aclaraciones** llegan como texto y las respondes en el **chat** (en este modo Claude no puede preguntar de forma interactiva).
- Cada feature tiene su **rama** (`001-nombre`, el nombre de la carpeta que crea Spec Kit). El trabajo sigue en la carpeta del proyecto y **Publicar** sube el mismo commit a la rama de preview y a la de la feature.
- Las features terminadas quedan en una lista aparte en la pestaña Specs.
- Si Spec Kit no está instalado (por ejemplo, un proyecto que cambió de modo), DevPod lo instala al iniciar la feature.
- Si el servidor se reinicia a mitad de una fase, esa fase queda **fallida** y la repites con **Reintentar**.

## Con varios repos

La constitución, la spec y el plan cubren **todos** los repos del proyecto, y en el plan cada tarea empieza con la carpeta del repo que cambia (`web/: agregar el precio al carrito`). Cada tarea se commitea, con el mismo mensaje, en cada repo que cambió. Las specs viven en la carpeta contenedora, fuera de los repos ([tema 5](05-varios-repos.md)).

## Tu propio flujo

Si prefieres otras fases u otros comandos, pon un archivo `devpod.workflow.json` en la raíz del proyecto. Cada fase indica el comando de Claude que se ejecuta (un comando de `.claude/commands/` o una skill de `.claude/skills/`) y el archivo que produce:

```json
{
  "phases": [
    { "id": "design", "name": "Diseño", "prompt": "/disenar {description}", "artifact": "docs/design.md" },
    { "id": "review", "name": "Revisión", "prompt": "/revisar-diseno", "optional": true },
    {
      "id": "build",
      "name": "Construcción",
      "prompt": "/construir",
      "artifact": "docs/tasks.md",
      "tasks": { "prompt": "/construir solo la tarea {task}", "file": "docs/tasks.md" }
    }
  ]
}
```

Al iniciar una feature, DevPod comprueba que cada comando exista y, si falta alguno, la rechaza diciendo cuál.
