import { Octokit } from "@octokit/rest";

/**
 * People type any repository name here, so the platform's own token must never open one that is not public. GitHub is
 * asked without a token first; the token is only used, for its higher request allowance, on a repository that an
 * anonymous visitor has just been shown.
 */
const CONFIRMED_FOR_MS = 2 * 60_000;
const confirmedPublic = new Map<string, number>();
const repoKey = (owner: string, repo: string) => `${owner}/${repo}`.toLowerCase();

let _anonymous: Octokit | null = null;
function anonymous() {
  return (_anonymous ??= new Octokit());
}

let _gh: Octokit | null = null;
/** For reading a repository's contents: anonymous unless `getRepoMeta` has just found it to be public. */
function reader(owner: string, repo: string) {
  if ((confirmedPublic.get(repoKey(owner, repo)) ?? 0) < Date.now()) return anonymous();
  return (_gh ??= new Octokit({ auth: process.env.GITHUB_TOKEN }));
}

const notFound = () =>
  new Error(
    "Repository not found. It may be private, or does not exist. (If private, please make sure the repository is public so KernelHub can access it.)"
  );

export function parseRepoUrl(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/, "");
  const m = trimmed.match(
    /^(?:https?:\/\/github\.com\/|git@github\.com:)?([^/\s]+)\/([^/\s]+?)\/?$/
  );
  // "." and ".." would point the request at another GitHub address.
  if (!m || /^\.\.?$/.test(m[1]) || /^\.\.?$/.test(m[2])) return null;
  return { owner: m[1], repo: m[2] };
}

export async function getRepoMeta(owner: string, repo: string) {
  confirmedPublic.delete(repoKey(owner, repo));
  try {
    const { data } = await anonymous().repos.get({ owner, repo });
    if (data.private !== false) throw notFound();
    const now = Date.now();
    for (const [k, until] of confirmedPublic) if (until < now) confirmedPublic.delete(k);
    confirmedPublic.set(repoKey(owner, repo), now + CONFIRMED_FOR_MS);
    return {
      name: data.name,
      description: data.description,
      defaultBranch: data.default_branch,
      language: data.language,
      stars: data.stargazers_count,
    };
  } catch (err: unknown) {
    const errorWithStatus = err as { status?: number };
    if (errorWithStatus.status === 404) {
      throw notFound();
    }
    throw err;
  }
}

export async function getFileTree(owner: string, repo: string, branch: string) {
  const { data: ref } = await reader(owner, repo).git.getRef({
    owner,
    repo,
    ref: `heads/${branch}`,
  });
  const { data: tree } = await reader(owner, repo).git.getTree({
    owner,
    repo,
    tree_sha: ref.object.sha,
    recursive: "1",
  });
  return tree.tree
    .filter((n) => n.type === "blob" && n.path)
    .map((n) => ({ path: n.path!, size: n.size ?? 0 }));
}

export async function getFile(owner: string, repo: string, path: string, ref?: string) {
  const { data } = await reader(owner, repo).repos.getContent({ owner, repo, path, ref });
  if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
    throw new Error(`Not a file: ${path}`);
  }
  return Buffer.from(data.content, "base64").toString("utf-8");
}

const SOURCE_EXT = /\.(ts|tsx|js|jsx|py|go|rs|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|sh|sql)$/i;

export function pickSourceFiles(
  files: { path: string; size: number }[],
  cap = 8
): { path: string; size: number }[] {
  return files
    .filter((f) => SOURCE_EXT.test(f.path) && f.size > 0 && f.size < 60_000)
    .sort((a, b) => b.size - a.size)
    .slice(0, cap);
}
