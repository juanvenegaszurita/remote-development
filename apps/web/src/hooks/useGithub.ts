import {
  githubRepoListSchema,
  githubTokenDtoSchema,
  type GithubRepoList,
  type GithubTokenDto,
} from '@devpod/shared';
import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { api, ApiError } from '../api.js';

export const TOKENS_URL = '/api/github/tokens';

/**
 * The person's saved GitHub tokens, for the forms; null while they load. If they cannot be
 * read the forms still work: the token is pasted, as without saved ones.
 */
export function useGithubTokens(): GithubTokenDto[] | null {
  const [tokens, setTokens] = useState<GithubTokenDto[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api(TOKENS_URL, z.array(githubTokenDtoSchema), { signal: controller.signal }).then(
      setTokens,
      () => {
        if (!controller.signal.aborted) setTokens([]);
      },
    );
    return () => controller.abort();
  }, []);
  return tokens;
}

/** Several repos of one form share the token: its list is asked once a minute at most. */
const FRESH_MS = 60_000;
const cache = new Map<string, { at: number; list: Promise<GithubRepoList> }>();

function loadRepos(tokenId: string): Promise<GithubRepoList> {
  const hit = cache.get(tokenId);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.list;
  const list = api(`${TOKENS_URL}/${encodeURIComponent(tokenId)}/repos`, githubRepoListSchema);
  const entry = { at: Date.now(), list };
  cache.set(tokenId, entry);
  list.catch(() => {
    if (cache.get(tokenId) === entry) cache.delete(tokenId);
  });
  return list;
}

/** A token changed (or a test starts): its list is asked again. */
export const forgetGithubRepos = () => cache.clear();

export type ReposState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | ({ status: 'ready' } & GithubRepoList);

/** The repos of a saved token. One token per mounted caller: mount again for another. */
export function useGithubRepos(tokenId: string): [ReposState, () => void] {
  const [state, setState] = useState<ReposState>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    loadRepos(tokenId).then(
      (list) => current && setState({ status: 'ready', ...list }),
      (error: unknown) =>
        current &&
        setState({
          status: 'error',
          message: error instanceof ApiError ? error.message : 'No se pudo leer la lista de repos.',
        }),
    );
    return () => {
      current = false;
    };
  }, [tokenId, version]);
  const reload = useCallback(() => {
    cache.delete(tokenId);
    setState({ status: 'loading' });
    setVersion((v) => v + 1);
  }, [tokenId]);
  return [state, reload];
}
