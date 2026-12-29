# Guía de DevPod

DevPod es una estación de desarrollo con Claude Code que se maneja desde el celular o el escritorio. Un pod en Coolify ejecuta Claude sobre los repos de tus proyectos, y una app web (PWA) te deja chatear con él, revisar los cambios, publicarlos a una rama de preview y ver el deploy.

Esta guía es para quien **usa** DevPod. Si quieres saber cómo está hecho o qué falta construir, mira `docs/` (diseño, plan y notas de trabajo): esta guía no lo repite y enlaza a él cuando hace falta.

## Índice

| # | Tema | Para qué lo lees |
| --- | --- | --- |
| 1 | [Instalación](01-instalacion.md) | Poner DevPod en tu servidor con Coolify, o probarlo en tu computador |
| 2 | [Acceso y personas](02-acceso-y-personas.md) | Cómo se entra, quién es admin y cómo se comparte un proyecto |
| 3 | [Sesión de Claude](03-sesion-de-claude.md) | Iniciar sesión con tu suscripción desde la app y renovarla |
| 4 | [Proyectos](04-proyectos.md) | Tokens de GitHub, crear, editar, archivar y eliminar un proyecto |
| 5 | [Varios repos en un proyecto](05-varios-repos.md) | Front y backend (u otros) trabajando juntos, cada uno con su git |
| 6 | [Chat y cambios](06-chat-y-cambios.md) | Pedir cosas a Claude, revisar el diff, publicar y traer de GitHub |
| 7 | [Spec-Driven](07-spec-driven.md) | Trabajar por fases (especificación, plan, tareas) con aprobación |
| 8 | [Preview y Coolify](08-preview-y-coolify.md) | Ver el deploy y crear la app de un repo en Coolify desde DevPod |
| 9 | [Probar en el navegador](09-probar-en-el-navegador.md) | Que Claude levante tu app y la pruebe |
| 10 | [Conectores y agentes](10-conectores-y-agentes.md) | Jira, Gmail y otros servicios; agentes y orquestaciones |
| 11 | [Seguridad](11-seguridad.md) | Qué se guarda, dónde, y qué puede y no puede hacer Claude |
| 12 | [Problemas comunes](12-problemas-comunes.md) | Mensajes que verás y cómo resolverlos |
| 13 | [Cursor como segundo proveedor](13-cursor.md) | Usar Cursor además de Claude en una conversación |
| 14 | [Base de datos del proyecto](14-base-de-datos.md) | Ver las tablas de tu PostgreSQL de Coolify desde la app (solo lectura) |
| 15 | [Versiones y actualizaciones](15-versiones-y-actualizaciones.md) | Cómo se numera y se etiqueta cada despliegue, y cómo la app obliga a actualizar |
| 16 | [Contexto para la IA](16-contexto-para-la-ia.md) | Un texto por proyecto que Claude y Cursor reciben en todas las conversaciones |
| 17 | [Configuración](17-configuracion.md) | Dónde está cada ajuste de la app, en un solo lugar y en orden |
| 18 | [Apariencia](18-apariencia.md) | Tema de día, de noche o el del dispositivo |

## Para empezar rápido

1. Instala el pod y entra a la app ([1](01-instalacion.md), [2](02-acceso-y-personas.md)).
2. Un admin inicia sesión con Claude ([3](03-sesion-de-claude.md)).
3. Guarda un token de GitHub y crea tu primer proyecto ([4](04-proyectos.md)).
4. Pídele algo a Claude, revisa **Cambios** y pulsa **Publicar** ([6](06-chat-y-cambios.md)).
5. Si quieres que el preview se despliegue solo, conecta Coolify ([8](08-preview-y-coolify.md)).

## Conceptos que se repiten

- **Proyecto:** una carpeta en el servidor con uno o varios repos de GitHub, sus chats y su configuración. Los proyectos son independientes entre sí.
- **Rama de preview:** la rama a la que **Publicar** sube los cambios (por defecto `preview`). Coolify despliega esa rama.
- **Turno:** un mensaje tuyo y todo lo que Claude hace para responderlo. En un proyecto corre un turno a la vez; proyectos distintos corren en paralelo.
- **Configuración:** el único lugar donde se ajusta la app (cuenta, GitHub, conectores, Claude, Cursor, agentes, Coolify, personas, versión). Los ajustes de un proyecto están en **Editar proyecto**. [Tema 17](17-configuracion.md).
- **Admin:** persona con permiso para cambiar lo que afecta a todo el pod (la sesión de Claude, la conexión con Coolify, las personas).

> Los textos de la interfaz están en español. Los nombres de botones y pantallas que aparecen en esta guía son los que verás en pantalla.
