import { describe, expect, it } from 'vitest';
import { emptyExtraRepo, emptyNewProject, isField, validateNewProject } from './newProject.js';

const valid = {
  ...emptyNewProject,
  name: 'Tienda',
  repoUrl: 'https://github.com/ana/tienda',
  token: 'github_pat_0123456789abcdefghij',
};

describe('new project form', () => {
  it('builds the API input, leaving out empty optional fields', () => {
    expect(validateNewProject(valid)).toEqual({
      ok: true,
      input: {
        name: 'Tienda',
        repoUrl: 'https://github.com/ana/tienda',
        token: 'github_pat_0123456789abcdefghij',
        workflowMode: 'chat',
        previewBranch: 'preview',
      },
    });
    const withCoolify = validateNewProject({
      ...valid,
      coolifyAppUuid: ' abc ',
      previewBranch: '',
    });
    expect(withCoolify.ok && withCoolify.input).toMatchObject({ coolifyAppUuid: ' abc ' });
    expect(withCoolify.ok && 'previewBranch' in withCoolify.input).toBe(false);
  });

  it('reports one Spanish message per field', () => {
    const result = validateNewProject({
      ...emptyNewProject,
      repoUrl: 'https://gitlab.com/ana/tienda',
      token: 'corto',
      previewBranch: 'rama con espacios',
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        name: 'Ponle un nombre al proyecto',
        repoUrl: 'Debe ser un link HTTPS de GitHub: https://github.com/usuario/repo',
        token: 'El token de GitHub parece incompleto',
        previewBranch: 'Nombre de rama inválido',
      },
    });
  });

  it('adds the extra repos and the role of the principal (F5)', () => {
    const result = validateNewProject({
      ...valid,
      repoRole: 'backend',
      repos: [
        { ...emptyExtraRepo, repoUrl: 'https://github.com/ana/web', role: 'frontend' },
        {
          repoUrl: 'https://github.com/ana/docs',
          folder: 'manual',
          role: 'other',
          token: 'github_pat_9876543210abcdefghij',
          tokenId: '',
        },
      ],
    });
    expect(result.ok && result.input).toMatchObject({
      repoRole: 'backend',
      repos: [
        { repoUrl: 'https://github.com/ana/web', role: 'frontend' },
        {
          repoUrl: 'https://github.com/ana/docs',
          folder: 'manual',
          token: 'github_pat_9876543210abcdefghij',
        },
      ],
    });
    // Empty folder and token are left out: the server names the folder and reuses the token.
    expect(result.ok && result.input.repos?.[0]).toEqual({
      repoUrl: 'https://github.com/ana/web',
      role: 'frontend',
    });
  });

  it('reports errors of an extra repo under its index', () => {
    const result = validateNewProject({
      ...valid,
      repos: [
        { ...emptyExtraRepo, repoUrl: 'https://github.com/ana/web' },
        { ...emptyExtraRepo, repoUrl: 'no es un link', folder: 'Mala Carpeta' },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(Object.keys(result.errors).sort()).toEqual(['repos.1.folder', 'repos.1.repoUrl']);
  });

  it('knows which server fields belong to the form', () => {
    expect(isField('repos.2.folder')).toBe(true);
    expect(isField('repos.x.folder')).toBe(false);
    expect(isField('token')).toBe(true);
    expect(isField('field')).toBe(false);
    expect(isField(undefined)).toBe(false);
  });
});
