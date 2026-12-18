# DevPod: kit de arranque para Claude Code en VS Code

Este kit trae el diseño, el plan y la configuración para construir DevPod con Claude Code en VS Code. Todavía no hay código: lo construyes con Claude siguiendo `docs/plan.md`.

## Qué trae

| Archivo | Para qué sirve |
| --- | --- |
| `CLAUDE.md` | Contexto y reglas que Claude Code lee al empezar cada sesión |
| `doc/README.md` | Guía de uso: instalación, proyectos, publicar, Coolify, seguridad y problemas comunes (un archivo por tema) |
| `docs/arquitectura.md` | Diseño completo: componentes, flujos, código, API, seguridad, riesgos |
| `docs/arquitectura.png` | Diagrama de arquitectura (también está en Mermaid dentro del documento) |
| `docs/plan.md` | Tareas por fase con ID y criterio de "Listo" |
| `.claude/settings.json` | Permisos del proyecto: comandos permitidos, sin `git push` ni lectura de `.env` |
| `.claude/commands/siguiente-tarea.md` | Comando `/siguiente-tarea [ID]` |
| `.claude/commands/revisar-fase.md` | Comando `/revisar-fase <n>` |
| `.env.example` | Variables de entorno del pod |
| `.gitignore` | Archivos que no se suben |

## Puesta en marcha

1. Crea el repo en GitHub (por ejemplo `devpod`) y clónalo en tu computador.
2. Copia el contenido de este kit en la raíz del repo, incluida la carpeta oculta `.claude/`.
3. En VS Code, instala la extensión **Claude Code** desde el panel de extensiones e inicia sesión con tu cuenta de Claude.
4. Abre la carpeta del repo y luego el panel de Claude Code.
5. Haz un primer commit con el kit: `git add . && git commit -m "chore: kit de arranque"`.

## Primer mensaje para Claude

Pega esto en el panel de Claude Code:

```text
Lee CLAUDE.md, docs/arquitectura.md y docs/plan.md.
Antes de escribir código, dime en pocas líneas:
1) si ves contradicciones o huecos en el diseño,
2) qué versión de Claude Code CLI y de Spec Kit propones fijar en el Dockerfile,
3) qué necesitas de mí para la fase 0.
Después empezamos con /siguiente-tarea.
```

## Ritmo de trabajo sugerido

- `/siguiente-tarea` para avanzar tarea por tarea; cada una termina con tests y un commit.
- `/siguiente-tarea F1-05` para hacer una tarea concreta.
- `/revisar-fase 1` al cerrar cada fase, antes de desplegar.
- Tú haces el `git push`: el kit bloquea que Claude empuje.

## Lo que tienes que hacer tú

- [ ] Generar el token OAuth con `claude setup-token` y guardarlo como secreto `CLAUDE_CODE_OAUTH_TOKEN` en Coolify.
- [ ] Generar `MASTER_KEY` con `openssl rand -hex 32`.
- [ ] Crear el servicio del pod en Coolify desde este repo (docker-compose) y los dos volúmenes.
- [ ] Configurar Tailscale o Cloudflare Access delante del pod.
- [ ] Para cada proyecto: crear un token de GitHub de grano fino con permiso Contents de lectura y escritura solo en su repo, y su app de preview en Coolify con la rama `preview`.
- [ ] No poner `ANTHROPIC_API_KEY` en ningún lado del pod.
