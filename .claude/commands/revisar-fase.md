---
description: Revisa una fase completa del plan contra la arquitectura y las reglas de seguridad
argument-hint: "[fase, por ejemplo 1]"
---

Revisa la fase $ARGUMENTS de `docs/plan.md` como lo haría un revisor exigente que no escribió el código.

1. Para cada tarea marcada de esa fase, comprueba que el código cumple su criterio "Listo" y que tiene tests.
2. Contrasta con las "Reglas de diseño que no se negocian" de `CLAUDE.md`, en especial:
   - ningún token de GitHub llega al proceso `claude`, a logs ni al frontend;
   - no hay `--bare` ni `ANTHROPIC_API_KEY`;
   - toda ruta de archivo pasa por `projects/paths.ts`;
   - el push solo ocurre en el endpoint Publicar.
3. Corre `npm run typecheck`, `npm run lint` y `npm test`.
4. Entrégame una lista de hallazgos ordenada por gravedad, con archivo y línea, y una propuesta de arreglo para cada uno. No cambies código hasta que te lo pida.
