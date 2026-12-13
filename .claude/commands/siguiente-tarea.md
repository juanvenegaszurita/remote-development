---
description: Implementa la siguiente tarea pendiente de docs/plan.md (o la que indiques por ID)
argument-hint: "[ID opcional, por ejemplo F1-05]"
---

Lee `CLAUDE.md`, `docs/plan.md` y las secciones de `docs/arquitectura.md` que afectan a la tarea.

Tarea a implementar: si se indicó un ID ($ARGUMENTS), usa esa; si no, la primera casilla sin marcar de `docs/plan.md`.

1. Resume en 3 a 5 líneas qué vas a hacer y qué archivos vas a tocar. Si algo contradice la arquitectura, detente y pregúntame.
2. Implementa la tarea con sus tests.
3. Corre `npm run typecheck`, `npm run lint` y `npm test` y corrige lo que falle.
4. Comprueba el criterio "Listo" de la tarea y dime cómo lo verificaste.
5. Marca la casilla en `docs/plan.md` y haz un commit con Conventional Commits que cite el ID. No hagas push.
