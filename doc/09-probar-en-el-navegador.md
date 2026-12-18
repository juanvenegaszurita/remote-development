# 9. Probar en el navegador

Claude puede **levantar la app de tu proyecto y probarla** en un navegador dentro del mismo turno, para cualquier lenguaje con app web. Después de un cambio de interfaz, levanta la app, la abre, revisa la consola del navegador y saca una captura que ves en el chat (miniatura que se abre en grande al tocarla).

## Cómo le dices cómo arrancar tu app

Con un archivo `devpod.json` en la raíz del proyecto. Claude también puede escribirlo si se lo pides.

```json
{
  "apps": [
    { "name": "web", "cwd": "web", "command": "npm run dev -- --host 127.0.0.1 --port $PORT", "ready": "/" }
  ]
}
```

| Campo | Qué es |
| --- | --- |
| `name` | Nombre de la app |
| `cwd` | Carpeta desde donde se ejecuta (relativa al proyecto) |
| `command` | Comando que la arranca. Debe escuchar en `127.0.0.1` y en el puerto `$PORT` |
| `ready` | Ruta que responde cuando la app ya está lista |

Puedes declarar hasta 10 apps (por ejemplo la API y la web). Cada una recibe su puerto en `$PORT` (desde el 4500), y las direcciones de todas están en las variables `DEVPOD_APP_<NOMBRE>_URL`, para que una app llame a la otra.

## Qué puede hacer Claude

Con estas herramientas, que usa solo durante el turno:

- Levantar las apps, ver su estado y sus logs, y detenerlas.
- Hacer una petición HTTP a una app, para probar una API.
- Abrir la app en un navegador (Chromium), navegar, escribir, hacer clic, leer la página y tomar capturas.

Todo corre **aislado y sin internet**: el navegador solo llega a las apps del proyecto (no a otros sitios, ni a archivos locales), y las apps no ven los secretos del pod. Al terminar el turno, todo se apaga.

## Versiones de Node, Python, etc.

Si el proyecto necesita una versión concreta, decláralo en un `mise.toml` o `.tool-versions` en la raíz (por ejemplo `node = "20"`). DevPod instala las versiones que pide (Node, Python, Go, Java, Rust, Bun, Deno) en un volumen compartido, y quedan disponibles para Claude y para las apps.

## Si algo no funciona

- Las herramientas avisan si el pod no tiene los permisos que necesita el aislamiento (`security_opt` en el `docker-compose.yml`, [tema 1](01-instalacion.md)) y no ejecutan nada.
- Las apps **no tienen acceso a internet**: instalar dependencias lo hace el sandbox de Claude, que permite los registros habituales (npm, PyPI, Go, Maven/Gradle, crates.io, RubyGems y Packagist).
- Si la app no arranca, pídele a Claude que revise los logs: los lee con las mismas herramientas.
