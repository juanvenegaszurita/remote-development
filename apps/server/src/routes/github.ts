import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { currentUser } from '../auth/index.js';
import { GitHubError } from '../credentials/github.js';
import {
  GithubTokenError,
  type GithubTokenErrorCode,
  type GithubTokens,
} from '../credentials/tokens.js';
import { githubMessages } from './projects.js';

const messages: Record<GithubTokenErrorCode, [number, string, string?]> = {
  token_name_taken: [409, 'Ya tienes un token con ese nombre.', 'name'],
  too_many_tokens: [409, 'Se llegó al máximo de tokens (20). Quita alguno antes.'],
};

function sendTokenError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    return reply.code(400).send({
      error: 'invalid_input',
      message: first?.message ?? 'Datos inválidos',
      field: first?.path.join('.'),
    });
  }
  if (error instanceof GithubTokenError) {
    const [status, message, field] = messages[error.code];
    return reply.code(status).send({ error: error.code, message, ...(field ? { field } : {}) });
  }
  if (error instanceof GitHubError) {
    const [status, message] = githubMessages[error.code];
    const field =
      error.code === 'invalid_token'
        ? 'token'
        : error.code === 'repo_name_rejected'
          ? 'name'
          : error.code === 'owner_not_found'
            ? 'owner'
            : undefined;
    return reply.code(error.code === 'saved_token_not_found' ? 404 : status).send({
      error: error.code,
      message,
      ...(field ? { field } : {}),
    });
  }
  throw error;
}

/** Each person's saved GitHub tokens (F16): /api/github/tokens. Nobody reaches another's. */
export function registerGithubRoutes(app: FastifyInstance, tokens: GithubTokens): void {
  app.get('/api/github/tokens', async (request) => tokens.list(currentUser(request).id));

  app.post('/api/github/tokens', async (request, reply) => {
    try {
      const added = await tokens.add(currentUser(request).id, (request.body ?? {}) as never);
      return reply.code(201).send(added);
    } catch (error) {
      return sendTokenError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/github/tokens/:id', async (request, reply) => {
    try {
      return await tokens.replace(currentUser(request).id, request.params.id, request.body ?? {});
    } catch (error) {
      return sendTokenError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/github/tokens/:id', async (request, reply) => {
    try {
      tokens.remove(currentUser(request).id, request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendTokenError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/github/tokens/:id/repos', async (request, reply) => {
    try {
      return await tokens.repos(currentUser(request).id, request.params.id);
    } catch (error) {
      return sendTokenError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/github/tokens/:id/repos', async (request, reply) => {
    try {
      const repo = await tokens.createRepo(
        currentUser(request).id,
        request.params.id,
        request.body ?? {},
      );
      request.log.info({ repo: repo.fullName }, 'github repo created');
      return reply.code(201).send(repo);
    } catch (error) {
      return sendTokenError(reply, error);
    }
  });
}
