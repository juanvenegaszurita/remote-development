import { describe, expect, it } from 'vitest';
import { emptyNewProject, isField, validateNewProject } from './newProject.js';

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

  it('knows which server fields belong to the form', () => {
    expect(isField('token')).toBe(true);
    expect(isField('field')).toBe(false);
    expect(isField(undefined)).toBe(false);
  });
});
