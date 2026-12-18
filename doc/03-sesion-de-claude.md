# 3. Sesión de Claude

Claude trabaja con **tu suscripción** de Claude (Pro, Max, Ultra, Team o Enterprise) mediante un token OAuth de un año. No se usa una API key: el pod se niega a arrancar si encuentra `ANTHROPIC_API_KEY`.

Hay dos formas de darle ese token al pod. Solo los **admins** pueden cambiarlo.

## Opción A: iniciar sesión desde la app

Es la forma más cómoda, y sirve también para **renovar** cuando está por vencer.

1. Abre la pantalla **Sesión de Claude** (en el menú, o con el botón **Iniciar sesión** del aviso de vencimiento).
2. Pulsa **Iniciar sesión con Claude**. Tras unos segundos aparece el botón **Abrir Claude**.
3. Ábrelo (se abre en otra pestaña), inicia sesión con tu cuenta de Claude y autoriza. Claude te muestra un **código**.
4. Copia el código **completo** (incluye lo que va después del `#`) y pégalo en la app. Pulsa **Enviar código**.
5. La app verifica el código y guarda la sesión. Los próximos mensajes ya la usan; no hay que reiniciar nada.

Detalles útiles:

- Si te equivocas o cambias de idea, **Cancelar** detiene el proceso y puedes empezar otra vez.
- Todo el proceso tiene un límite de 10 minutos, y la verificación del código, de 90 segundos.
- Solo puede haber un inicio de sesión a la vez.
- El token queda guardado **cifrado** en el servidor. La app solo te dice de dónde viene la sesión y cuándo vence; nunca lo muestra.
- Vence a los 365 días. Un aviso aparece sobre todas las pantallas cuando faltan 30 días o menos.

## Opción B: pegar el token como variable

1. En tu computador, con Claude Code instalado, ejecuta `claude setup-token`, inicia sesión y copia el token que imprime.
2. En Coolify, guárdalo como secreto `CLAUDE_CODE_OAUTH_TOKEN` del pod y despliega de nuevo.
3. Opcional: anota su vencimiento en `CLAUDE_TOKEN_EXPIRES_AT` (`AAAA-MM-DD`) para que la app avise.

Es el camino de respaldo si el inicio de sesión desde la app llegara a fallar (por ejemplo, si una versión nueva de Claude Code cambia su pantalla).

## Cuál gana

Si hay un token guardado desde la app y también la variable, **gana el guardado**: es la decisión más reciente de una persona. En la pantalla **Sesión de Claude**, **Olvidar la sesión guardada** lo borra y el pod vuelve a usar la variable. Si no hay ninguna, los chats no pueden responder y la pantalla dice «Sin sesión».

## Cuando Claude deja de responder por el token

Si el token venció o fue revocado, el chat muestra un aviso de que Claude rechazó el token. Un admin inicia sesión de nuevo (Opción A) o actualiza la variable (Opción B).

## Cuánto llevas gastado

El panel **Uso** muestra qué parte de la sesión de 5 horas y de la semana llevas consumida. Si se agota, el chat se detiene hasta que se renueve; el aviso dice cuándo.
