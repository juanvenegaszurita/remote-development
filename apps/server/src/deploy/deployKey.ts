import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface DeployKey {
  /** OpenSSH private key; only goes to Coolify. */
  privateKey: string;
  /** `ssh-ed25519 AAAA... comment`; goes to GitHub. */
  publicKey: string;
}

/**
 * A new ed25519 key pair for one repo (F20), made with `ssh-keygen` (in the image: git needs
 * openssh-client). It exists on disk only while ssh-keygen runs, in a folder only this user can
 * enter, and is never logged.
 */
export async function generateDeployKey(comment: string): Promise<DeployKey> {
  const safe = comment.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'devpod';
  const dir = await mkdtemp(join(tmpdir(), 'devpod-key-'));
  try {
    const file = join(dir, 'key');
    await new Promise<void>((resolve, reject) => {
      execFile(
        'ssh-keygen',
        ['-q', '-t', 'ed25519', '-N', '', '-C', safe, '-f', file],
        { env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' }, timeout: 20_000 },
        (error) => (error ? reject(new Error('ssh-keygen failed')) : resolve()),
      );
    });
    return {
      privateKey: await readFile(file, 'utf8'),
      publicKey: (await readFile(`${file}.pub`, 'utf8')).trim(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
