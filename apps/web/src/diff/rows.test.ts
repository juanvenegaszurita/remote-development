import { describe, expect, it } from 'vitest';
import { parseBlocks, splitRows, unifiedRows } from './rows.js';

const patch = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1,4 +1,4 @@
 uno
-dos
-tres
+DOS
 cuatro
+cinco
`;

describe('diff rows', () => {
  it('unified keeps the order and both line numbers', () => {
    expect(unifiedRows(parseBlocks(patch))).toEqual([
      { kind: 'hunk', text: '@@ -1,4 +1,4 @@' },
      { kind: 'context', old: 1, new: 1, text: 'uno' },
      { kind: 'delete', old: 2, new: null, text: 'dos' },
      { kind: 'delete', old: 3, new: null, text: 'tres' },
      { kind: 'insert', old: null, new: 2, text: 'DOS' },
      { kind: 'context', old: 4, new: 3, text: 'cuatro' },
      { kind: 'insert', old: null, new: 4, text: 'cinco' },
    ]);
  });

  it('side by side pairs deletions with the insertions that replace them', () => {
    const rows = splitRows(parseBlocks(patch));
    const show = rows.map((r) =>
      r.kind === 'hunk' ? 'hunk' : `${r.left?.text ?? '·'} | ${r.right?.text ?? '·'}`,
    );
    expect(show).toEqual([
      'hunk',
      'uno | uno',
      'dos | DOS',
      'tres | ·',
      'cuatro | cuatro',
      '· | cinco',
    ]);
  });

  it('a new file and an empty patch', () => {
    const added = `diff --git a/n.txt b/n.txt
new file mode 100644
--- /dev/null
+++ b/n.txt
@@ -0,0 +1,2 @@
+hola
+<script>x</script>
`;
    expect(unifiedRows(parseBlocks(added)).slice(1)).toEqual([
      { kind: 'insert', old: null, new: 1, text: 'hola' },
      { kind: 'insert', old: null, new: 2, text: '<script>x</script>' },
    ]);
    expect(parseBlocks('')).toEqual([]);
  });
});
