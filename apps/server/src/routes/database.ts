import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  databaseConfigInputSchema,
  databaseModeInputSchema,
  dbQueryInputSchema,
  DB_SQL_MAX,
  dbRowUpdateInputSchema,
} from '@devpod/shared';
import { DatabaseError, type DatabaseErrorCode } from '../database/guard.js';
import type { DatabaseService } from '../database/service.js';

const NETWORK_HELP =
  'Revisa que el host sea el nombre interno que Coolify muestra para la base de datos y que el pod de DevPod esté en la misma red de Docker que ella.';

const messages: Record<DatabaseErrorCode, [number, string]> = {
  project_not_found: [404, 'No existe ese proyecto.'],
  not_configured: [409, 'Este proyecto todavía no tiene una base de datos conectada.'],
  host_blocked: [
    400,
    'Ese host no se puede usar: es este mismo pod (localhost, 127.x) o una dirección reservada.',
  ],
  unreachable: [502, `No se pudo llegar a la base de datos. ${NETWORK_HELP}`],
  auth: [502, 'La base de datos rechazó el usuario o la contraseña.'],
  no_database: [502, 'Esa base de datos no existe en el servidor. Revisa el nombre.'],
  ssl: [
    502,
    'Hay un problema con la conexión segura. Prueba cambiando la opción de TLS (desactivado o requerido).',
  ],
  timeout: [504, 'La consulta tardó demasiado (límite de 10 segundos) y se canceló.'],
  read_only: [400, 'Este panel solo lee: esa consulta intentó cambiar datos.'],
  bad_query: [400, 'La consulta falló.'],
  not_allowed: [400, 'Esa consulta no se puede ejecutar aquí.'],
  too_long: [400, 'La consulta es demasiado larga.'],
  table_not_found: [404, 'Esa tabla ya no existe.'],
  busy: [429, 'Hay varias consultas en curso en este proyecto. Espera un momento.'],
  write_disabled: [
    409,
    'Este proyecto está en modo solo lectura: ahí solo se ejecuta una consulta que lee (SELECT, WITH, SHOW, EXPLAIN…). Para cambiar datos o correr un script, un administrador puede desactivar el modo solo lectura.',
  ],
  no_primary_key: [
    409,
    'Esta tabla no tiene clave primaria: no se puede saber qué fila es, así que no se edita desde aquí.',
  ],
  bad_row: [400, 'No se puede editar esa celda.'],
  row_mismatch: [409, 'El cambio no tocaría exactamente una fila.'],
};

function send(reply: FastifyReply, error: unknown): FastifyReply {
  if (!(error instanceof DatabaseError)) throw error;
  const [status, message] = messages[error.code];
  // What Postgres or the network said (never the password): it is what lets the person fix it.
  const detail = error.detail ? ` ${error.detail}` : '';
  return reply.code(status).send({ error: error.code, message: `${message}${detail}`.trim() });
}

const tableQuery = z.object({
  schema: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  page: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** The PostgreSQL of a project, read only (F32). The password is never in an answer. */
export function registerDatabaseRoutes(app: FastifyInstance, database: DatabaseService): void {
  type Id = { Params: { id: string } };

  app.get<Id>('/api/projects/:id/database', async (request, reply) => {
    try {
      return database.status(request.params.id);
    } catch (error) {
      return send(reply, error);
    }
  });

  // Admins only (see the policy): the address it points at is one of the server's own network.
  app.put<Id>('/api/projects/:id/database', async (request, reply) => {
    const body = databaseConfigInputSchema.safeParse(request.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_input',
        message: issue?.message ?? 'Datos de conexión inválidos.',
        ...(typeof issue?.path[0] === 'string' ? { field: issue.path[0] } : {}),
      });
    }
    try {
      return database.save(request.params.id, body.data);
    } catch (error) {
      return send(reply, error);
    }
  });

  // Admins only (see the policy): the read-only mode, from the card.
  app.patch<Id>('/api/projects/:id/database', async (request, reply) => {
    const body = databaseModeInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Falta el modo.' });
    }
    try {
      return database.setReadOnly(request.params.id, body.data.readOnly);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.delete<Id>('/api/projects/:id/database', async (request, reply) => {
    try {
      database.remove(request.params.id);
      return database.status(request.params.id);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.post<Id>('/api/projects/:id/database/test', async (request, reply) => {
    try {
      return await database.test(request.params.id);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.get<Id>('/api/projects/:id/database/tables', async (request, reply) => {
    try {
      return await database.tables(request.params.id);
    } catch (error) {
      return send(reply, error);
    }
  });

  app.get<Id>('/api/projects/:id/database/table', async (request, reply) => {
    const query = tableQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_input', message: 'Tabla inválida.' });
    }
    try {
      const { schema, name, page } = query.data;
      return await database.table(request.params.id, schema, name, page);
    } catch (error) {
      return send(reply, error);
    }
  });

  // Change one cell of a row of a table (F34); anyone with the project, with write mode on.
  app.post<Id>('/api/projects/:id/database/table/row', async (request, reply) => {
    const body = dbRowUpdateInputSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'bad_row', message: 'Faltan datos del cambio.' });
    }
    try {
      return await database.updateRow(request.params.id, body.data, {
        commit: body.data.commit === true,
      });
    } catch (error) {
      return send(reply, error);
    }
  });

  // A script can be long: this route takes more than the usual 64 KB.
  app.post<Id>(
    '/api/projects/:id/database/query',
    { bodyLimit: 4 * DB_SQL_MAX },
    async (request, reply) => {
      const body = dbQueryInputSchema.safeParse(request.body);
      if (!body.success) {
        return reply
          .code(400)
          .send({ error: 'too_long', message: 'Escribe una consulta (hasta 50 000 caracteres).' });
      }
      try {
        return await database.query(request.params.id, body.data.sql, {
          // Without an explicit true, a statement that changes data is run and undone.
          commit: body.data.commit === true,
        });
      } catch (error) {
        return send(reply, error);
      }
    },
  );
}
