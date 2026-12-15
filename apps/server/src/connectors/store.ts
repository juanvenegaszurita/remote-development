import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import {
  ADMIN_CONNECTOR_TEMPLATES,
  MAX_CONNECTORS,
  type ConnectorDto,
  type ConnectorInput,
  type ConnectorTemplate,
} from '@devpod/shared';
import type { Vault } from '../credentials/vault.js';
import type { ProbeCheck } from './probe.js';

/** The Atlassian Rovo MCP server (Jira and Confluence Cloud), with an API token. */
export const ATLASSIAN_MCP_URL = 'https://mcp.atlassian.com/v2/mcp';
/** mcp-email-server (IMAP/SMTP), installed in the image with `uv tool install`. */
export const EMAIL_MCP_COMMAND = 'mcp-email-server';

/** An MCP server as Claude Code takes it in `--mcp-config`. */
export type McpServerConfig =
  | { type: 'http'; url: string; headers: Record<string, string> }
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> };

export interface TurnConnectors {
  /** Server name -> config, for the turn's `--mcp-config` file. */
  servers: Record<string, McpServerConfig>;
  /** Secret values, to remove them from whatever the CLI prints. */
  secrets: string[];
  /** Tools denied in the turn on top of what the server itself refuses (`mcp__<name>__<tool>`). */
  deny: string[];
}

export type ConnectorErrorCode =
  'connector_not_found' | 'connector_exists' | 'too_many_connectors' | 'admin_only_template';

export class ConnectorError extends Error {
  override name = 'ConnectorError';
  constructor(
    readonly code: ConnectorErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ConnectorStore {
  list(userId: string): ConnectorDto[];
  add(userId: string, isAdmin: boolean, input: ConnectorInput): ConnectorDto;
  setEnabled(userId: string, id: string, enabled: boolean): ConnectorDto;
  remove(userId: string, id: string): void;
  /** The connector's input, secrets included: only for the server (probe and turns). */
  input(userId: string, id: string): ConnectorInput;
  /**
   * The person's enabled connectors for one turn. `dir` is a folder of the turn that only
   * the server reads (servers that need files write there). A person who is no longer an
   * admin keeps their URL and command connectors, but turns no longer load them.
   */
  forTurn(userId: string, isAdmin: boolean, dir: string): TurnConnectors;
}

interface ConnectorRow {
  id: string;
  user_id: string;
  name: string;
  template: ConnectorTemplate;
  summary: string;
  enabled: number;
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  key_version: number;
  created_at: string;
}

const toDto = (row: ConnectorRow): ConnectorDto => ({
  id: row.id,
  name: row.name,
  template: row.template,
  summary: row.summary,
  enabled: row.enabled === 1,
  createdAt: row.created_at,
});

/** What the list shows: never a secret. */
export function connectorSummary(input: ConnectorInput): string {
  switch (input.template) {
    case 'jira':
    case 'gmail':
      return input.email;
    case 'http':
      // Only the origin and path: a query string may carry a key.
      return (() => {
        const url = new URL(input.url);
        return `${url.origin}${url.pathname}`;
      })();
    case 'command':
      return input.command;
  }
}

/** The MCP server config of a connector. `dir`: a private folder of the turn. */
export function mcpServerOf(input: ConnectorInput, dir: string): McpServerConfig {
  switch (input.template) {
    case 'jira': {
      const basic = Buffer.from(`${input.email}:${input.apiToken}`, 'utf8').toString('base64');
      return { type: 'http', url: ATLASSIAN_MCP_URL, headers: { Authorization: `Basic ${basic}` } };
    }
    case 'gmail': {
      const sends = input.allowedRecipients.length > 0;
      return {
        type: 'stdio',
        command: EMAIL_MCP_COMMAND,
        args: ['stdio'],
        env: {
          // Its config and cache files go to the turn folder, removed when the turn ends.
          MCP_EMAIL_SERVER_CONFIG_PATH: join(dir, input.name, 'config.toml'),
          MCP_EMAIL_SERVER_CREDENTIAL_STORAGE: 'plaintext',
          MCP_EMAIL_SERVER_ACCOUNT_NAME: input.name,
          MCP_EMAIL_SERVER_EMAIL_ADDRESS: input.email,
          MCP_EMAIL_SERVER_PASSWORD: input.appPassword,
          MCP_EMAIL_SERVER_IMAP_HOST: 'imap.gmail.com',
          MCP_EMAIL_SERVER_IMAP_PORT: '993',
          // Read, label, move and write drafts; send only to the allowed recipients; never delete.
          MCP_EMAIL_SERVER_ALLOWED_MUTATIONS: sends ? 'draft,organize,send' : 'draft,organize',
          MCP_EMAIL_SERVER_ALLOWED_RECIPIENTS: input.allowedRecipients.join(','),
          ...(sends
            ? {
                MCP_EMAIL_SERVER_SMTP_HOST: 'smtp.gmail.com',
                MCP_EMAIL_SERVER_SMTP_PORT: '465',
              }
            : {}),
        },
      };
    }
    case 'http':
      return {
        type: 'http',
        url: input.url,
        headers: Object.fromEntries(input.headers.map(({ name, value }) => [name, value])),
      };
    case 'command':
      return {
        type: 'stdio',
        command: input.command,
        args: input.args,
        env: Object.fromEntries(input.env.map(({ name, value }) => [name, value])),
      };
  }
}

/**
 * Gmail's tools that delete, run raw IMAP/SMTP commands or write files in the pod: the
 * server refuses them with this config, and the turn denies them too.
 */
export const GMAIL_DENIED_TOOLS = ['delete_emails', 'email_command', 'download_attachment'];

export function connectorDeny(input: ConnectorInput): string[] {
  return input.template === 'gmail'
    ? GMAIL_DENIED_TOOLS.map((tool) => `mcp__${input.name}__${tool}`)
    : [];
}

/**
 * What "Probar" calls to prove the credentials: the email server lists its tools with any
 * password, and Atlassian's v2 rejects bad ones on connect but the call also proves that the
 * token reaches the account. Both calls only read.
 */
export function connectorCheck(input: ConnectorInput): ProbeCheck | undefined {
  switch (input.template) {
    case 'jira':
      return {
        tool: 'atlassianUserInfo',
        arguments: {},
        failure:
          'Atlassian no aceptó el correo y el token de API. Revisa ambos, que el token tenga los permisos de Rovo MCP v2 y que tu organización permita entrar con token.',
      };
    case 'gmail':
      return {
        tool: 'list_mailboxes',
        arguments: { account_name: input.name, pattern: 'INBOX' },
        failure:
          'El servidor de correo arrancó, pero no pudo entrar a Gmail: revisa el correo y la contraseña de aplicación.',
      };
    default:
      return undefined;
  }
}

/** The values to hide from logs and from the CLI's stderr. */
export function connectorSecrets(input: ConnectorInput): string[] {
  switch (input.template) {
    case 'jira':
      return [
        input.apiToken,
        Buffer.from(`${input.email}:${input.apiToken}`, 'utf8').toString('base64'),
      ];
    case 'gmail':
      return [input.appPassword];
    case 'http':
      return input.headers.map(({ value }) => value);
    case 'command':
      return input.env.map(({ value }) => value);
  }
}

/** Encryption context: a ciphertext copied to another row fails to decrypt. */
const contextOf = (id: string) => `connector:${id}`;

export function createConnectorStore(db: Database, vault: Vault): ConnectorStore {
  const q = {
    list: db.prepare<[string], ConnectorRow>(
      'SELECT * FROM connectors WHERE user_id = ? ORDER BY created_at, rowid, name',
    ),
    enabled: db.prepare<[string], ConnectorRow>(
      'SELECT * FROM connectors WHERE user_id = ? AND enabled = 1 ORDER BY created_at, rowid, name',
    ),
    get: db.prepare<[string, string], ConnectorRow>(
      'SELECT * FROM connectors WHERE id = ? AND user_id = ?',
    ),
    byName: db.prepare<[string, string], { id: string }>(
      'SELECT id FROM connectors WHERE user_id = ? AND name = ?',
    ),
    count: db.prepare<[string], { n: number }>(
      'SELECT COUNT(*) AS n FROM connectors WHERE user_id = ?',
    ),
    insert: db.prepare(
      `INSERT INTO connectors (id, user_id, name, template, summary, enabled, ciphertext, iv,
         auth_tag, key_version) VALUES (@id, @userId, @name, @template, @summary, 1, @ciphertext,
         @iv, @authTag, @keyVersion)`,
    ),
    setEnabled: db.prepare<[number, string, string]>(
      'UPDATE connectors SET enabled = ? WHERE id = ? AND user_id = ?',
    ),
    remove: db.prepare<[string, string]>('DELETE FROM connectors WHERE id = ? AND user_id = ?'),
  };

  const must = (userId: string, id: string): ConnectorRow => {
    const row = q.get.get(id, userId);
    if (!row) throw new ConnectorError('connector_not_found', 'connector not found');
    return row;
  };

  const decrypt = (row: ConnectorRow): ConnectorInput =>
    JSON.parse(
      vault.decrypt(
        {
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.auth_tag,
          keyVersion: row.key_version,
        },
        contextOf(row.id),
      ),
    ) as ConnectorInput;

  return {
    list: (userId) => q.list.all(userId).map(toDto),

    add(userId, isAdmin, input) {
      if (!isAdmin && ADMIN_CONNECTOR_TEMPLATES.includes(input.template)) {
        throw new ConnectorError('admin_only_template', 'only admins add this kind');
      }
      const insert = db.transaction(() => {
        if (q.byName.get(userId, input.name)) {
          throw new ConnectorError('connector_exists', 'connector name taken');
        }
        if ((q.count.get(userId)?.n ?? 0) >= MAX_CONNECTORS) {
          throw new ConnectorError('too_many_connectors', 'too many connectors');
        }
        const id = randomUUID();
        const secret = vault.encrypt(JSON.stringify(input), contextOf(id));
        q.insert.run({
          id,
          userId,
          name: input.name,
          template: input.template,
          summary: connectorSummary(input),
          ciphertext: secret.ciphertext,
          iv: secret.iv,
          authTag: secret.authTag,
          keyVersion: secret.keyVersion,
        });
        return id;
      });
      return toDto(must(userId, insert()));
    },

    setEnabled(userId, id, enabled) {
      must(userId, id);
      q.setEnabled.run(enabled ? 1 : 0, id, userId);
      return toDto(must(userId, id));
    },

    remove(userId, id) {
      must(userId, id);
      q.remove.run(id, userId);
    },

    input: (userId, id) => decrypt(must(userId, id)),

    forTurn(userId, isAdmin, dir) {
      const servers: Record<string, McpServerConfig> = {};
      const secrets: string[] = [];
      const deny: string[] = [];
      for (const row of q.enabled.all(userId)) {
        if (!isAdmin && ADMIN_CONNECTOR_TEMPLATES.includes(row.template)) continue;
        let input: ConnectorInput;
        try {
          input = decrypt(row);
        } catch {
          // A connector that cannot be read (another MASTER_KEY) is skipped, not fatal.
          continue;
        }
        servers[row.name] = mcpServerOf(input, dir);
        secrets.push(...connectorSecrets(input));
        deny.push(...connectorDeny(input));
      }
      return { servers, secrets, deny };
    },
  };
}
