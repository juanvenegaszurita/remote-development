import { describe, expect, it } from 'vitest';
import {
  nodeAgent,
  ORCHESTRATION_TEMPLATE,
  parseFlowchart,
  planOrchestration,
} from '@devpod/shared';

const AGENTS = ['planner', 'coder', 'reviewer', 'test-writer'];

describe('parseFlowchart', () => {
  it('reads nodes with every shape, chains, & groups and edge labels', () => {
    const parsed = parseFlowchart(`flowchart LR
      %% un comentario
      a[planner: arma el plan] --> b(coder)
      b -->|si hay UI| c{{"reviewer: mira la interfaz"}}
      b -- sin UI --> d([test-writer])
      c & d --> e((reviewer: revisión final)); classDef x fill:#000
      style e fill:#111`);
    expect(parsed.errors).toEqual([]);
    expect([...parsed.labels]).toEqual([
      ['a', 'planner: arma el plan'],
      ['b', 'coder'],
      ['c', 'reviewer: mira la interfaz'],
      ['d', 'test-writer'],
      ['e', 'reviewer: revisión final'],
    ]);
    expect(parsed.edges).toEqual([
      { from: 'a', to: 'b', label: '' },
      { from: 'b', to: 'c', label: 'si hay UI' },
      { from: 'b', to: 'd', label: 'sin UI' },
      { from: 'c', to: 'e', label: '' },
      { from: 'd', to: 'e', label: '' },
    ]);
  });

  it('accepts bare ids with hyphens and every arrow style', () => {
    const parsed = parseFlowchart('graph TD\n planner ==> test-writer -.-> reviewer --- coder');
    expect(parsed.errors).toEqual([]);
    expect(parsed.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      'planner>test-writer',
      'test-writer>reviewer',
      'reviewer>coder',
    ]);
  });

  it('explains what it cannot read', () => {
    expect(parseFlowchart('sequenceDiagram\n a->>b: hola').errors[0]).toMatch(/flowchart TD/);
    expect(parseFlowchart('flowchart TD\n a[sin cerrar --> b').errors[0]).toMatch(/cerrar/);
    expect(parseFlowchart('flowchart TD\n a -->').errors[0]).toMatch(/no apunta/);
    expect(parseFlowchart('flowchart TD\n a ~~ b').errors[0]).toMatch(/flecha/);
    expect(parseFlowchart('').errors).toEqual(['El diagrama está vacío.']);
  });
});

describe('nodeAgent', () => {
  it('takes the agent from the label or the id', () => {
    expect(nodeAgent('x', 'coder: haz el login')).toEqual({
      agent: 'coder',
      instruction: 'haz el login',
    });
    expect(nodeAgent('x', 'coder')).toEqual({ agent: 'coder', instruction: '' });
    expect(nodeAgent('reviewer', '')).toEqual({ agent: 'reviewer', instruction: '' });
    expect(nodeAgent('x', 'Revisa todo')).toBeNull();
    expect(nodeAgent('A', '')).toBeNull();
  });
});

describe('planOrchestration', () => {
  it('orders the steps topologically, ties by appearance', () => {
    const plan = planOrchestration(
      `flowchart TD
        a[planner] --> b[coder: api] & c[coder: web]
        c --> d[reviewer]
        b --> d`,
      AGENTS,
    );
    expect(plan.ok && plan.order).toEqual(['a', 'b', 'c', 'd']);
    expect(planOrchestration(ORCHESTRATION_TEMPLATE, AGENTS).ok).toBe(true);
  });

  it('refuses unknown agents, unnamed nodes, cycles and empty diagrams', () => {
    const unknown = planOrchestration('flowchart TD\n a[ghost: x] --> b[Hola]', AGENTS);
    expect(!unknown.ok && unknown.errors).toEqual([
      'El nodo a usa el agente «ghost», que no existe.',
      'El nodo b no dice qué agente usa: escribe b[agente: instrucción].',
    ]);
    const cycle = planOrchestration(
      'flowchart TD\n a[planner] --> b[coder] --> c[reviewer] --> b',
      AGENTS,
    );
    expect(!cycle.ok && cycle.errors[0]).toMatch(/ciclo entre b, c/);
    const empty = planOrchestration('flowchart TD', AGENTS);
    expect(!empty.ok && empty.errors).toEqual(['El diagrama no tiene nodos.']);
    const many = planOrchestration(
      `flowchart TD\n${Array.from({ length: 21 }, (_, i) => `n${i}[coder]`).join('\n')}`,
      AGENTS,
    );
    expect(!many.ok && many.errors).toEqual(['Máximo 20 nodos.']);
  });
});
