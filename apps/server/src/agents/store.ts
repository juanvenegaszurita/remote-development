import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import {
  MAX_AGENTS,
  type AgentDto,
  type AgentInput,
  type AgentModel,
  type AgentUpdate,
} from '@devpod/shared';

export type AgentErrorCode = 'agent_not_found' | 'agent_exists' | 'too_many_agents';

export class AgentError extends Error {
  override name = 'AgentError';
  constructor(
    readonly code: AgentErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** One agent as the CLI takes it in --agents (Claude Code's subagent format). */
export interface CliAgent {
  description: string;
  prompt: string;
  tools?: string[];
  model?: Exclude<AgentModel, 'inherit'>;
}
export type CliAgents = Record<string, CliAgent>;

interface AgentRow {
  id: string;
  name: string;
  description: string;
  prompt: string;
  tools: string | null;
  model: AgentModel;
  created_at: string;
  updated_at: string;
}

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

function toDto(row: AgentRow): AgentDto {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    prompt: row.prompt,
    tools: row.tools === null ? null : (JSON.parse(row.tools) as string[]),
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type AgentStore = ReturnType<typeof createAgentStore>;

/** The global agents (F10-01). Inputs arrive validated by agentInputSchema. */
export function createAgentStore(db: Database) {
  const q = {
    all: db.prepare<[], AgentRow>('SELECT * FROM agents ORDER BY name'),
    get: db.prepare<[string], AgentRow>('SELECT * FROM agents WHERE id = ?'),
    byName: db.prepare<[string], AgentRow>('SELECT * FROM agents WHERE name = ?'),
    count: db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM agents'),
    insert: db.prepare<[string, string, string, string, string | null, string]>(
      'INSERT INTO agents (id, name, description, prompt, tools, model) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    update: db.prepare<[string, string, string | null, string, string]>(
      `UPDATE agents SET description = ?, prompt = ?, tools = ?, model = ?, updated_at = ${NOW}
       WHERE id = ?`,
    ),
    remove: db.prepare<[string]>('DELETE FROM agents WHERE id = ?'),
  };

  function must(id: string): AgentRow {
    const row = q.get.get(id);
    if (!row) throw new AgentError('agent_not_found', 'agent not found');
    return row;
  }

  const toolsText = (tools: string[] | null) => (tools === null ? null : JSON.stringify(tools));

  return {
    list: (): AgentDto[] => q.all.all().map(toDto),
    get: (id: string): AgentDto => toDto(must(id)),
    byName: (name: string): AgentDto | undefined => {
      const row = q.byName.get(name);
      return row ? toDto(row) : undefined;
    },

    create(input: AgentInput): AgentDto {
      if (q.byName.get(input.name)) throw new AgentError('agent_exists', 'name taken');
      if ((q.count.get()?.n ?? 0) >= MAX_AGENTS) {
        throw new AgentError('too_many_agents', 'too many agents');
      }
      const id = randomUUID();
      q.insert.run(
        id,
        input.name,
        input.description,
        input.prompt,
        toolsText(input.tools),
        input.model,
      );
      return toDto(must(id));
    },

    update(id: string, input: AgentUpdate): AgentDto {
      must(id);
      q.update.run(input.description, input.prompt, toolsText(input.tools), input.model, id);
      return toDto(must(id));
    },

    remove(id: string): void {
      must(id);
      q.remove.run(id);
    },

    /** Every agent in the CLI's --agents format. */
    definitions(): CliAgents {
      const out: CliAgents = {};
      for (const row of q.all.all()) {
        const agent: CliAgent = { description: row.description, prompt: row.prompt };
        if (row.tools !== null) agent.tools = JSON.parse(row.tools) as string[];
        if (row.model !== 'inherit') agent.model = row.model;
        out[row.name] = agent;
      }
      return out;
    },
  };
}
