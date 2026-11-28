// src/blueprint/githubReviews.ts
import { z } from 'zod';
import type { ReviewsApi } from './attestations';
export { HeadMovedError, isVerified, deriveAttestations } from './attestations';
export type { ReviewsApi, VerifiedAttestations } from './attestations';

const text = z.string().min(1);
const PullSchema = z.object({ user: z.object({ login: text }), state: z.enum(['open', 'closed']), merged: z.boolean(),
  head: z.object({ sha: text, repo: z.object({ full_name: text }).nullable().optional() }), base: z.object({ sha: text, ref: text }),
});
const ReviewSchema = z.object({ id: z.number().int().positive(), state: text, commit_id: text, submitted_at: text, user: z.object({ login: text }) });
const FileSchema = z.object({ filename: text, status: text });
const apiRoot = () => (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, '');
const repositoryPath = (owner: string, repo: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
async function request(token: string, url: string, init: RequestInit = {}, raw = false): Promise<Response> {
  const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...init.headers },
  });
  if (!response.ok) throw new Error(`GitHub API refused request (${response.status})`);
  return response;
}
export function githubApi(token: string, owner: string, repo: string, pullNumber: number): ReviewsApi {
  const root = apiRoot() + repositoryPath(owner, repo);
  const pullRoot = `${root}/pulls/${pullNumber}`;
  async function pages<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
    let url: string | undefined = `${path}?per_page=100`;
    const visited = new Set<string>(); const items: T[] = [];
    const expected = new URL(path);
    const reposSegment = expected.pathname.indexOf('/repos/');
    const apiPathPrefix = reposSegment >= 0 ? expected.pathname.slice(0, reposSegment) : '';
    const expectedResource = expected.pathname.match(/(\/pulls\/\d+\/(?:reviews|files))$/)?.[1];
    let canonicalPathname: string | undefined;
    while (url) {
      const candidate = new URL(url);
      candidate.searchParams.sort(); candidate.hash = '';
      const key = candidate.href;
      const canonicalMatch = candidate.pathname.match(/^(.*)\/repositories\/\d+(\/pulls\/\d+\/(?:reviews|files))$/);
      const sameResourceViaCanonicalPath = canonicalMatch?.[1] === apiPathPrefix
        && canonicalMatch[2] === expectedResource
        && (!canonicalPathname || canonicalPathname === candidate.pathname);
      if (candidate.pathname !== expected.pathname && sameResourceViaCanonicalPath) canonicalPathname ??= candidate.pathname;
      if (candidate.origin !== expected.origin
        || (candidate.pathname !== expected.pathname && !sameResourceViaCanonicalPath)
        || visited.has(key)) throw new Error('Unsafe or cyclic GitHub pagination');
      if (visited.size >= 100) throw new Error('GitHub pagination exceeds 100 pages');
      visited.add(key);
      const response = await request(token, url);
      items.push(...z.array(schema).parse(await response.json()));
      const next = response.headers.get('link')?.split(',').find(link => /;\s*rel="next"/.test(link));
      url = next ? next.match(/<([^>]+)>/)?.[1] : undefined;
      if (next && !url) throw new Error('Malformed GitHub pagination');
    }
    return items;
  }
  return {
    getPull: async () => PullSchema.parse(await (await request(token, pullRoot)).json()),
    listReviews: () => pages(`${pullRoot}/reviews`, ReviewSchema),
    listFiles: () => pages(`${pullRoot}/files`, FileSchema),
    getBranchHead: async branch => z.object({ commit: z.object({ sha: text }) }).parse(await (await request(token, `${root}/branches/${encodeURIComponent(branch)}`)).json()).commit.sha,
    getFileAtRef: async (path, ref) => (await request(token, `${root}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`, {}, true)).text(),
  };
}
export async function publishStatus(token: string, owner: string, repo: string, headSha: string, state: 'success' | 'failure', description: string): Promise<void> {
  await request(token, `${apiRoot()}${repositoryPath(owner, repo)}/statuses/${encodeURIComponent(headSha)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state, context: 'blueprint-verify', description }),
  });
}
