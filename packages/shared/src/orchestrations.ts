import { z } from 'zod';
import { AGENT_NAME } from './agents.js';

/**
 * Orchestrations (F10-02): a Mermaid flowchart whose nodes are global agents. Each node is
 * one turn as its agent, in topological order; a node gets the task and the answers of the
 * nodes that point to it.
 *
 * A node says its agent in its label, `id[agente: instrucción]`, or is named after it:
 * `reviewer` or `id[reviewer]`. Edge labels (`-->|si falla|`) reach the next node as context.
 */

export const MAX_ORCHESTRATION_NODES = 20;

export interface FlowNode {
  /** Mermaid id. */
  id: string;
  agent: string;
  /** What this step must do (may be empty: the agent's own instructions and the task). */
  instruction: string;
}

export interface FlowEdge {
  from: string;
  to: string;
  label: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export type FlowResult =
  { ok: true; graph: FlowGraph; order: string[] } | { ok: false; errors: string[] };

const HEADER = /^(?:flowchart|graph)(?:\s+(?:TD|TB|BT|RL|LR))?\s*;?$/i;
const IGNORED = /^(?:classDef|class|style|linkStyle|click|subgraph|end|direction)\b/;
const ID = /^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/;
/** Openers and their closers, longest first. */
const SHAPES: [string, string][] = [
  ['([', '])'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['((', '))'],
  ['{{', '}}'],
  ['[/', '/]'],
  ['[\\', '\\]'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ['>', ']'],
];
/** `-- texto -->` */
const TEXT_ARROW = /^--\s+([^-][^]*?)\s+--+>/;
const ARROW = /^(?:<?(?:-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-|--o|--x))/;
const PIPE_LABEL = /^\|([^|]*)\|/;

interface Parsed {
  /** Label per node id ('' when it had none), in order of first appearance. */
  labels: Map<string, string>;
  edges: FlowEdge[];
  errors: string[];
}

const unquote = (text: string) =>
  text
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .trim();

function parseStatement(statement: string, line: number, out: Parsed): void {
  let rest = statement.trim();
  let previous: string[] | null = null;
  let pendingLabel = '';
  while (rest !== '') {
    // One group of nodes: a & b & c.
    const group: string[] = [];
    for (;;) {
      const id = ID.exec(rest)?.[0];
      if (!id) {
        out.errors.push(`Línea ${line}: no entiendo «${rest.slice(0, 30)}».`);
        return;
      }
      rest = rest.slice(id.length);
      let label: string | null = null;
      const shape = SHAPES.find(([open]) => rest.startsWith(open));
      if (shape) {
        const [open, close] = shape;
        const end = rest.indexOf(close, open.length);
        if (end < 0) {
          out.errors.push(`Línea ${line}: falta cerrar «${open}» del nodo ${id}.`);
          return;
        }
        label = unquote(rest.slice(open.length, end));
        rest = rest.slice(end + close.length);
      }
      if (!out.labels.has(id) || (label !== null && out.labels.get(id) === '')) {
        out.labels.set(id, label ?? '');
      } else if (label !== null && out.labels.get(id) !== label) {
        out.errors.push(`Línea ${line}: el nodo ${id} tiene dos textos distintos.`);
      }
      group.push(id);
      rest = rest.trimStart();
      if (rest.startsWith('&')) {
        rest = rest.slice(1).trimStart();
        continue;
      }
      break;
    }
    if (previous) {
      for (const from of previous) {
        for (const to of group) out.edges.push({ from, to, label: pendingLabel });
      }
    }
    if (rest === '') return;
    // An arrow, with or without a label.
    const text = TEXT_ARROW.exec(rest);
    if (text) {
      pendingLabel = unquote(text[1] ?? '');
      rest = rest.slice(text[0].length).trimStart();
    } else {
      const arrow = ARROW.exec(rest);
      if (!arrow) {
        out.errors.push(
          `Línea ${line}: esperaba una flecha (-->) y encontré «${rest.slice(0, 20)}».`,
        );
        return;
      }
      rest = rest.slice(arrow[0].length).trimStart();
      const pipe = PIPE_LABEL.exec(rest);
      pendingLabel = pipe ? unquote(pipe[1] ?? '') : '';
      if (pipe) rest = rest.slice(pipe[0].length).trimStart();
    }
    if (rest === '') {
      out.errors.push(`Línea ${line}: la flecha no apunta a ningún nodo.`);
      return;
    }
    previous = group;
  }
}

/** The nodes and edges of a Mermaid flowchart (the subset orchestrations use). */
export function parseFlowchart(source: string): Parsed {
  const out: Parsed = { labels: new Map(), edges: [], errors: [] };
  const lines = source.split(/\r?\n/);
  let header = false;
  lines.forEach((raw, index) => {
    const line = index + 1;
    const text = raw.replace(/%%.*$/, '').trim();
    if (text === '') return;
    if (!header) {
      if (HEADER.test(text)) header = true;
      else out.errors.push(`Línea ${line}: el diagrama debe empezar con «flowchart TD» (o LR).`);
      header = true;
      return;
    }
    for (const statement of text.split(';')) {
      const trimmed = statement.trim();
      if (trimmed === '' || IGNORED.test(trimmed)) continue;
      parseStatement(trimmed, line, out);
    }
  });
  if (!header) out.errors.push('El diagrama está vacío.');
  return out;
}

/** The agent and instruction a node's label (or id) names; null if it names no agent. */
export function nodeAgent(
  id: string,
  label: string,
): { agent: string; instruction: string } | null {
  const text = label.trim();
  if (text === '') return AGENT_NAME.test(id) ? { agent: id, instruction: '' } : null;
  const colon = /^([a-z][a-z0-9-]{1,39})\s*:\s*([^]*)$/.exec(text);
  if (colon?.[1] !== undefined) return { agent: colon[1], instruction: (colon[2] ?? '').trim() };
  return AGENT_NAME.test(text) ? { agent: text, instruction: '' } : null;
}

/**
 * Checks an orchestration against the existing agents and orders its steps: every node
 * names an agent that exists, there are no cycles, and there are 1 to 20 nodes. The order
 * is topological, ties broken by first appearance in the source.
 */
export function planOrchestration(source: string, agents: readonly string[]): FlowResult {
  const parsed = parseFlowchart(source);
  const errors = [...parsed.errors];
  const known = new Set(agents);
  const nodes: FlowNode[] = [];
  for (const [id, label] of parsed.labels) {
    const named = nodeAgent(id, label);
    if (!named) {
      errors.push(`El nodo ${id} no dice qué agente usa: escribe ${id}[agente: instrucción].`);
      continue;
    }
    if (!known.has(named.agent)) {
      errors.push(`El nodo ${id} usa el agente «${named.agent}», que no existe.`);
      continue;
    }
    nodes.push({ id, ...named });
  }
  if (parsed.labels.size === 0 && errors.length === 0) errors.push('El diagrama no tiene nodos.');
  if (parsed.labels.size > MAX_ORCHESTRATION_NODES) {
    errors.push(`Máximo ${MAX_ORCHESTRATION_NODES} nodos.`);
  }
  if (errors.length > 0) return { ok: false, errors };

  // Kahn's algorithm; the queue keeps the order of appearance.
  const ids = nodes.map((n) => n.id);
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const edge of parsed.edges) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  const order: string[] = [];
  const ready = ids.filter((id) => indegree.get(id) === 0);
  while (ready.length > 0) {
    ready.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
    const id = ready.shift() as string;
    order.push(id);
    for (const edge of parsed.edges) {
      if (edge.from !== id) continue;
      const left = (indegree.get(edge.to) ?? 1) - 1;
      indegree.set(edge.to, left);
      if (left === 0) ready.push(edge.to);
    }
  }
  if (order.length < ids.length) {
    const stuck = ids.filter((id) => !order.includes(id));
    return {
      ok: false,
      errors: [
        `Hay un ciclo entre ${stuck.join(', ')}: una orquestación no puede volver a un paso anterior.`,
      ],
    };
  }
  return { ok: true, graph: { nodes, edges: parsed.edges }, order };
}

export const ORCHESTRATION_TEMPLATE = `flowchart TD
  plan[planner: divide la tarea en pasos concretos]
  code[coder: implementa el plan con tests]
  review[reviewer: revisa los cambios y corrige lo necesario]
  plan --> code --> review`;

export const orchestrationInputSchema = z.object({
  name: z.string().trim().min(1, 'Escribe un nombre').max(80, 'Máximo 80 caracteres'),
  description: z.string().trim().max(500, 'Máximo 500 caracteres').default(''),
  source: z.string().trim().min(1, 'Escribe el diagrama').max(10_000, 'Máximo 10.000 caracteres'),
});
export type OrchestrationInput = z.infer<typeof orchestrationInputSchema>;

export const orchestrationDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrchestrationDto = z.infer<typeof orchestrationDtoSchema>;

export const STEP_STATUSES = ['pending', 'running', 'completed', 'failed', 'stopped'] as const;
export const stepSchema = z.object({
  id: z.string(),
  agent: z.string(),
  instruction: z.string(),
  status: z.enum(STEP_STATUSES),
  /** The agent's final answer (cut at 6000 characters). */
  output: z.string().nullable(),
});
export type OrchestrationStep = z.infer<typeof stepSchema>;

export const RUN_STATUSES = ['running', 'completed', 'failed', 'stopped'] as const;
export const orchestrationRunSchema = z.object({
  id: z.string(),
  orchestrationId: z.string().nullable(),
  projectId: z.string(),
  /** The conversation where the steps run (null if it was deleted). */
  sessionId: z.string().nullable(),
  name: z.string(),
  /** The diagram as it was when the run started. */
  source: z.string(),
  task: z.string(),
  status: z.enum(RUN_STATUSES),
  steps: z.array(stepSchema),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrchestrationRun = z.infer<typeof orchestrationRunSchema>;

export const startRunInputSchema = z.object({
  task: z.string().trim().min(1, 'Describe la tarea').max(10_000, 'Máximo 10.000 caracteres'),
});

const STATUS_STYLES: Record<OrchestrationStep['status'], string> = {
  pending: 'fill:#27272a,stroke:#52525b,color:#a1a1aa',
  running: 'fill:#422006,stroke:#f59e0b,color:#fde68a,stroke-width:2px',
  completed: 'fill:#052e16,stroke:#34d399,color:#d1fae5',
  failed: 'fill:#450a0a,stroke:#f87171,color:#fecaca',
  stopped: 'fill:#1c1917,stroke:#a8a29e,color:#d6d3d1,stroke-dasharray:4 3',
};

/** The diagram with each step colored by its state (pending, running, done...). */
export function withStepStatus(source: string, steps: readonly OrchestrationStep[]): string {
  const lines = [source.trimEnd()];
  for (const status of STEP_STATUSES) {
    const ids = steps.filter((s) => s.status === status).map((s) => s.id);
    if (ids.length === 0) continue;
    lines.push(
      `  classDef st_${status} ${STATUS_STYLES[status]}`,
      `  class ${ids.join(',')} st_${status}`,
    );
  }
  return lines.join('\n');
}
