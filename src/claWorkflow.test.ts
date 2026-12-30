import { expect, test } from "vitest";

// Exercise the trusted inline script with synthetic GitHub responses and no token.
const fsModule: string = "node:fs";
const vmModule: string = "node:vm";
const bufferModule: string = "node:buffer";
const fs: { readFileSync(path: URL, encoding: "utf8"): string } = await import(/* @vite-ignore */ fsModule);
const vm: { runInNewContext(source: string, scope: object): Promise<void> } = await import(/* @vite-ignore */ vmModule);
const { Buffer } = await import(/* @vite-ignore */ bufferModule);
const up: string = "../";
const file = new URL(".github/workflows/cla.yml", new URL(up, import.meta.url));
const workflow = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const script = workflow.match(/^ +script: &cla \|\n([\s\S]+?)^  verify:/m)?.[1];
const sha = (n: number) => n.toString(16).padStart(40, "0");
const person = (id: number) => ({ id, login: "member-" + id });
const incomplete = "CLA verification could not be completed. Comment `recheck` to try again.";
type Commit = { sha: string; author: ReturnType<typeof person> | null };
type Signature = { id: number; comment: string; sha256: string };

function fixture(count = 264) {
  const pr = {
    state: "open", commits: count, user: person(1),
    base: { ref: "base", sha: sha(count + 1), repo: { id: 8 } },
    head: { ref: "head", sha: sha(count), repo: { id: 9 } },
  };
  const commits: Commit[] = Array.from({ length: count }, (_, i) => ({ sha: sha(i + 1), author: person(1) }));
  const comparison = { base_commit: { sha: pr.base.sha }, total_commits: count, ahead_by: count, behind_by: 3 };
  const signatures: Signature[] = [];
  const pages: number[] = [];
  const waits: number[] = [];
  const faults: { status: number; headers?: Record<string, string> }[] = [];
  const notePages: number[] = [];
  type Status = { sha: string; state: string; context: string; description: string };
  const statuses: (Status & { id: number })[] = [];
  const states: string[] = [];
  const failures: string[] = [];
  const comments: string[] = [];
  const writes: Signature[] = [];
  const options = {
    fail: false, extraPage: false, conflict: false, changeOnRead: 0,
    manyComments: false, failWrite: false, stopAfterPage: 0,
    moving: false, failSignatures: false, closeOnRead: 0, newerOnCheck: 0, omitStatus: false,
    change: (current: typeof pr) => { current.head.sha = sha(0); },
  };
  let reads = 0;
  let statusReads = 0;
  let listings = 0;
  const github = {
    rest: {
      pulls: {
        listCommits: async ({ page, per_page }: { page: number; per_page: number }) => {
          expect(per_page).toBe(100);
          listings++;
          return { data: commits.slice((page - 1) * 100, page * 100), headers: {} };
        },
        get: async () => {
          if (++reads === options.changeOnRead) options.change(pr);
          if (options.moving) pr.base.ref = "base-" + reads;
          if (reads === options.closeOnRead) pr.state = "closed";
          return { data: structuredClone(pr) };
        },
      },
      issues: {
        listComments: async ({ page }: { page: number }) => {
          notePages.push(page);
          const link = options.manyComments ? '<next>; rel="next"' : "";
          return { data: [], headers: { link } };
        },
        createComment: async ({ body }: { body: string }) => comments.push(body),
      },
      repos: {
        createCommitStatus: async (status: Status) => {
          expect(status.context).toBe("CLA");
          states.push(status.state);
          const data = { ...status, id: states.length };
          statuses.push(data);
          return { data, headers: {} };
        },
        listCommitStatusesForRef: async ({ ref, per_page }: { ref: string; per_page: number }) => {
          expect(per_page).toBe(100);
          const data = statuses.filter(s => s.sha === ref).reverse();
          if (options.omitStatus) return { data: [] };
          if (++statusReads === options.newerOnCheck) {
            data.unshift({ ...data[0], context: "cLa", id: 100, state: "success" });
          }
          data.unshift({ ...data[0], context: "unrelated", id: 101 });
          return { data };
        },
        getContent: async () => {
          if (options.failSignatures) throw new Error("Unavailable");
          return { data: { content: Buffer.from(JSON.stringify({ signedContributors: signatures })).toString("base64") } };
        },
        createOrUpdateFileContents: async ({ content }: { content: string }) => {
          if (options.conflict) {
            options.conflict = false;
            throw Object.assign(new Error(), { status: 409 });
          }
          if (options.failWrite) {
            options.failWrite = false;
            throw Object.assign(new Error("Write failed"), { status: 503 });
          }
          writes.push(JSON.parse(Buffer.from(content, "base64").toString()).signedContributors.at(-1));
          return { data: {}, headers: {} };
        },
      },
    },
    request: async (route: string, query: { page: number }) => {
      expect(route).toBe("GET /repos/{owner}/{repo}/compare/{basehead}");
      const page = query.page;
      expect(query).toEqual({
        owner: "sample", repo: "project", basehead: pr.base.sha + "..." + pr.head.sha, page, per_page: 100,
      });
      pages.push(page);
      const fault = faults.shift();
      if (fault) {
        throw Object.assign(new Error("Read failed"), {
          status: fault.status, response: { headers: fault.headers },
        });
      }
      if (options.fail && page === 2) throw new Error("Unavailable");
      const link = page * 100 < count || options.extraPage ? '<next>; rel="next"' : "";
      return {
        data: { ...comparison, commits: commits.slice((page - 1) * 100, page * 100) },
        headers: { link, "x-ratelimit-remaining": page === options.stopAfterPage ? "0" : "20" },
      };
    },
  };
  async function run(job: "record" | "verify", id = 2, body = "agree") {
    if (!script) throw new Error("Missing shared CLA script");
    const env = {
      GITHUB_JOB: job, TEAM_IDS: "1", SENTENCE: "agree", AGREEMENT_SHA256: "current",
      AGREEMENT: "agreement", RECORD: "record", BRANCH: "signatures",
    };
    const context = {
      repo: { owner: "sample", repo: "project" }, issue: { number: 7 },
      payload: { repository: { id: 8 }, comment: { user: person(id), body } },
    };
    await vm.runInNewContext("(async () => {\n" + script + "\n})()", {
      github, context, process: { env }, Buffer,
      core: { setFailed(message: string) { failures.push(message); } },
      setTimeout: (retry: () => void, ms: number) => { waits.push(ms); retry(); },
    });
  }
  return { pr, commits, comparison, signatures, options, states, statuses, comments, writes, failures,
    pages, waits, faults, notePages, listings: () => listings, run };
}

test("the two CLA jobs use one metadata-only script with separate permissions", () => {
  expect(workflow).toContain("permissions: {}");
  expect(workflow).toContain("\n  verify:\n    name: Verify contributor agreements\n");
  expect(workflow).toContain("      contents: write\n      pull-requests: read\n");
  expect(workflow).toContain("      contents: read\n      pull-requests: write\n      statuses: write\n");
  expect(workflow).toMatch(/^  verify:[\s\S]+?^ +script: \*cla$/m);
  expect(workflow).not.toContain("actions/checkout");
  expect(script).not.toContain("$" + "{{");
});

test.each([1, 249, 250, 251, 264, 300, 301])("checks the complete set of %i commits", async count => {
  const f = fixture(count);
  f.commits.reverse();
  await f.run("verify");
  expect(f.failures).toEqual([]);
  expect(f.listings()).toBe(count <= 250 ? Math.ceil(count / 100) : 0);
  expect(f.pages).toEqual(count <= 250 ? [] : Array.from({ length: Math.ceil(count / 100) }, (_, i) => i + 1));
  expect(f.states).toEqual(["pending", "success"]);
  expect(f.comments).toEqual([]);
  expect(f.writes).toEqual([]);
});

test("requires both the submitter and a contributor omitted from the capped listing", async () => {
  const f = fixture();
  f.pr.user = person(3);
  f.commits[0].author = person(2);
  f.signatures.push({ id: 2, comment: "agree", sha256: "old" }, { id: 3, comment: "other", sha256: "current" });
  await f.run("verify");
  expect(f.states).toEqual(["pending", "failure"]);
  expect(f.failures).toEqual(["See the CLA instructions on this pull request"]);
  expect(f.comments[0]).toContain("@member-2");
  expect(f.comments[0]).toContain("@member-3");
});

test("accepts the current agreement for a linked author from the first page", async () => {
  const f = fixture();
  f.commits[0].author = person(2);
  f.signatures.push({ id: 2, comment: "agree", sha256: "current" });
  await f.run("verify");
  expect(f.states).toEqual(["pending", "success"]);
});

type Fixture = ReturnType<typeof fixture>;
const invalid: [string, (f: Fixture) => void][] = [
  ["missing page entry", f => { f.commits.pop(); }],
  ["duplicate across pages", f => { f.commits[100] = f.commits[0]; }],
  ["unexpected base commit", f => { f.commits[100].sha = f.pr.base.sha; }],
  ["unlinked contributor", f => { f.commits[100].author = null; }],
  ["invalid account", f => { f.commits[100].author = person(0); }],
  ["malformed commit", f => { f.commits[100].sha = ""; }],
  ["missing head", f => { f.commits[263].sha = sha(400); }],
  ["wrong comparison base", f => { f.comparison.base_commit.sha = sha(400); }],
  ["wrong comparison total", f => { f.comparison.total_commits++; }],
  ["wrong ahead count", f => { f.comparison.ahead_by--; }],
  ["unexpected next page", f => { f.options.extraPage = true; }],
  ["foreign base repository", f => { f.pr.base.repo.id++; }],
];

test.each(invalid)("does not approve or record on %s", async (_, change) => {
  for (const job of ["verify", "record"] as const) {
    const f = fixture();
    f.commits[0].author = person(2);
    if (job === "verify") f.signatures.push({ id: 2, comment: "agree", sha256: "current" });
    change(f);
    await f.run(job);
    if (job === "verify") expect(f.failures).toEqual([incomplete]);
    expect(f.states).toEqual(job === "record" ? [] : ["pending", "failure"]);
    expect(f.writes).toEqual([]);
  }
});

const changed: [string, Fixture["options"]["change"]][] = [
  ["state", pr => { pr.state = "closed"; }],
  ["submitter", pr => { pr.user = person(3); }],
  ["count", pr => { pr.commits++; }],
  ["base", pr => { pr.base.sha = sha(0); }],
  ["head", pr => { pr.head.sha = sha(0); }],
  ["base ref", pr => { pr.base.ref = "other"; }],
  ["head ref", pr => { pr.head.ref = "other"; }],
  ["base repository", pr => { pr.base.repo.id++; }],
  ["head repository", pr => { pr.head.repo.id++; }],
];

test.each(changed)("discards a decision if the PR changes its %s", async (_, change) => {
  for (const job of ["verify", "record"] as const) {
    const f = fixture();
    if (job === "record") f.commits[0].author = person(2);
    f.options.changeOnRead = 2;
    f.options.change = change;
    f.options.closeOnRead = 3;
    await f.run(job);
    if (job === "verify") {
      expect(f.failures).toEqual([incomplete]);
      expect(f.states.at(-1)).toBe("error");
      expect(f.states).not.toContain("success");
    } else {
      expect(f.states).toEqual([]);
    }
    expect(f.writes).toEqual([]);
    expect(f.comments).toEqual([]);
  }
});

test("skips a stale comment after the status was posted", async () => {
  const f = fixture();
  f.commits[0].author = person(2);
  f.options.closeOnRead = 3;
  await f.run("verify");
  expect(f.states).toEqual(["pending", "failure", "error"]);
  expect(f.comments).toEqual([]);
});

test("also rejects a truncated small listing", async () => {
  const f = fixture(250);
  f.commits.shift();
  await f.run("verify");
  expect(f.states).toEqual(["pending", "failure"]);
});

test("a comparison error cannot authorize the PR or a signature", async () => {
  for (const job of ["verify", "record"] as const) {
    const f = fixture();
    f.commits[0].author = person(2);
    f.options.fail = true;
    await f.run(job);
    expect(f.failures).toEqual([incomplete]);
    expect(f.states).toEqual(job === "record" ? [] : ["pending", "error"]);
    expect(f.writes).toEqual([]);
    expect(f.comments).toEqual([]);
  }
});

test("only records exact consent from a participating account", async () => {
  const f = fixture();
  f.commits[0].author = person(2);
  await f.run("record", 2, "agree ");
  await f.run("record", 1);
  expect(f.pages).toEqual([]);
  const unrelated = fixture();
  await unrelated.run("record", 3);
  expect(unrelated.writes).toEqual([]);
  await f.run("record", 2);
  expect(f.writes).toMatchObject([{ id: 2, comment: "agree", sha256: "current" }]);
  expect(f.states).toEqual([]);
  expect(f.comments).toEqual([]);
});

test("records an eligible submitter just once across a conflict and a repeated request", async () => {
  const f = fixture(249);
  f.pr.user = person(2);
  f.options.conflict = true;
  await f.run("record");
  expect(f.writes).toHaveLength(1);
  f.signatures.push(f.writes[0]);
  await f.run("record");
  expect(f.writes).toHaveLength(1);
});

test("rechecks the PR before retrying a conflicting signature write", async () => {
  const f = fixture();
  f.pr.user = person(2);
  f.options.conflict = true;
  f.options.changeOnRead = 3;
  await f.run("record");
  expect(f.options.conflict).toBe(false);
  expect(f.writes).toEqual([]);
});

test("waits for the requested retry delay and reuses the same pinned page", async () => {
  const f = fixture();
  f.faults.push({ status: 429, headers: { "retry-after": "3" } });
  await f.run("verify");
  expect(f.waits).toEqual([3000]);
  expect(f.pages).toEqual([1, 1, 2, 3]);
  expect(f.states).toEqual(["pending", "success"]);
});

test("limits transient read retries across the job", async () => {
  const f = fixture();
  f.faults.push({ status: 503 }, { status: 502 });
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.pages).toEqual([1, 1]);
  expect(f.waits).toEqual([1000]);
  expect(f.states).not.toContain("success");
});

test.each(["75", "invalid"])("stops immediately for a retry delay of %s", async delay => {
  const f = fixture();
  f.faults.push({ status: 403, headers: { "retry-after": delay } });
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.waits).toEqual([]);
  expect(f.pages).toEqual([1]);
  expect(f.states).toEqual(["pending"]);
  expect(f.comments).toEqual([]);
});

test("does not use a shorter delay when the primary quota is exhausted", async () => {
  const f = fixture();
  f.faults.push({ status: 429, headers: {
    "retry-after": "1", "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 90),
  } });
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.waits).toEqual([]);
  expect(f.pages).toEqual([1]);
  expect(f.states).toEqual(["pending"]);
});

test("rejects a comparison outside the job budget before fetching a partial list", async () => {
  for (const job of ["record", "verify"] as const) {
    const f = fixture(5001);
    f.pr.user = person(2);
    await f.run(job);
    expect(f.failures).toEqual([incomplete]);
    expect(f.pages).toEqual([]);
    expect(f.states).not.toContain("success");
    expect(f.writes).toEqual([]);
  }
});

test("bounds the number of pages read for the existing CLA comment", async () => {
  const f = fixture();
  f.options.manyComments = true;
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.notePages.length).toBeGreaterThan(0);
  expect(f.notePages.length).toBeLessThan(50);
  expect(f.comments).toEqual([]);
});

test("does not replay a signature write after a service error", async () => {
  const f = fixture();
  f.pr.user = person(2);
  f.options.failWrite = true;
  await f.run("record");
  expect(f.failures).toEqual([incomplete]);
  expect(f.options.failWrite).toBe(false);
  expect(f.waits).toEqual([]);
  expect(f.writes).toEqual([]);
});

test.each([403, 429])("makes no further calls on a %i without a safe reset time", async status => {
  const f = fixture();
  f.faults.push({ status });
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.waits).toEqual([]);
  expect(f.pages).toEqual([1]);
  expect(f.states).toEqual(["pending"]);
});

test("stops even when a successful response used the last request", async () => {
  const f = fixture();
  f.options.stopAfterPage = 1;
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.pages).toEqual([1]);
  expect(f.states).toEqual(["pending"]);
});

test("an unfinished check fails the job without disclosing the API error", async () => {
  const f = fixture();
  f.faults.push({ status: 422 });
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.states).not.toContain("success");
  expect(f.comments).toEqual([]);
});

test.each([2, 264])("rebuilds coverage for a changed base with %i commits", async count => {
  const f = fixture(count);
  f.options.changeOnRead = 2;
  f.options.change = pr => {
    pr.base.sha = sha(count + 2);
    f.comparison.base_commit.sha = pr.base.sha;
    f.commits[0].author = person(3);
  };
  await f.run("verify");
  expect(f.states).toEqual(["pending", "failure"]);
  expect(f.comments).toHaveLength(1);
  expect(f.comments[0]).toContain("@member-3");
  expect(f.listings() + f.pages.length).toBe(2 * Math.ceil(count / 100));
});

test("settles the old head and checks a stable new head from scratch", async () => {
  const f = fixture();
  f.commits[0].author = person(2);
  f.options.changeOnRead = 2;
  f.options.change = pr => {
    pr.head.sha = sha(300);
    f.commits[0] = { sha: pr.head.sha, author: person(1) };
  };
  await f.run("verify");
  expect(f.statuses.map(s => [s.sha, s.state])).toEqual([
    [sha(264), "pending"], [sha(264), "error"], [sha(300), "pending"], [sha(300), "success"],
  ]);
  expect(f.pages).toEqual([1, 2, 3, 1, 2, 3]);
  expect(f.failures).toEqual([]);
  expect(f.comments).toEqual([]);
});

test("does not leave a positive decision on a revision that changes during publication", async () => {
  const f = fixture();
  f.options.changeOnRead = 3;
  f.options.change = pr => { pr.user = person(2); };
  await f.run("verify");
  expect(f.states).toEqual(["pending", "success", "error", "pending", "failure"]);
  expect(f.comments[0]).toContain("@member-2");
});

test("settles an interrupted signature lookup without publishing a guessed decision", async () => {
  const f = fixture();
  f.commits[0].author = person(2);
  f.options.failSignatures = true;
  await f.run("verify");
  expect(f.states).toEqual(["pending", "error"]);
  expect(f.statuses.at(-1)?.description).toBe(incomplete);
  expect(f.failures).toEqual([incomplete]);
  expect(f.comments).toEqual([]);
});

test.each([1, 2])("leaves a newer status alone at ownership check %i", async newerOnCheck => {
  const f = fixture();
  f.commits[0].author = person(2);
  f.options.newerOnCheck = newerOnCheck;
  await f.run("verify");
  expect(f.failures).toEqual([incomplete]);
  expect(f.states).toEqual(newerOnCheck === 1 ? ["pending"] : ["pending", "failure"]);
  expect(f.comments).toEqual([]);
});

test("cannot publish when the pending status is not visible", async () => {
  const f = fixture();
  f.options.omitStatus = true;
  await f.run("verify");
  expect(f.states).toEqual(["pending"]);
  expect(f.failures).toEqual([incomplete]);
});

test("stops after one fresh check even if the pull request keeps changing", async () => {
  const f = fixture();
  f.options.moving = true;
  await f.run("verify");
  expect(f.pages).toEqual([1, 2, 3, 1, 2, 3]);
  expect(f.states).toEqual(["pending", "error"]);
  expect(f.failures).toEqual([incomplete]);
  expect(f.comments).toEqual([]);
});

const unrecorded = "Your CLA signature was not recorded. GitHub could not identify every commit author. " +
  "Once all commit authors are identified, please post the signing sentence again.";

test.each([2, 264])("requires fresh consent after linking the missing author in %i commits", async count => {
  const f = fixture(count);
  f.pr.user = person(2);
  f.commits[0].author = null;
  await f.run("record");
  expect(f.failures).toEqual([unrecorded]);
  expect(f.writes).toEqual([]);
  expect(f.comments).toEqual([]);
  expect(f.states).toEqual([]);

  await f.run("verify");
  expect(f.states.at(-1)).toBe("failure");
  expect(f.comments).toHaveLength(1);
  expect(f.comments[0]).toContain("GitHub could not identify every commit author.");
  expect(f.comments[0]).not.toContain("signature was not recorded");
  expect(f.comments[0]).not.toContain("@member-2");

  f.commits[0].author = person(1);
  await f.run("verify", 2, "recheck");
  expect(f.writes).toEqual([]);
  expect(f.states.at(-1)).toBe("failure");
  expect(f.comments.at(-1)).toContain("@member-2");

  await f.run("record");
  expect(f.writes).toMatchObject([{ id: 2, comment: "agree", sha256: "current" }]);
  f.signatures.push(f.writes[0]);
  await f.run("verify");
  expect(f.states.at(-1)).toBe("success");
  expect(f.writes).toHaveLength(1);
});

test("recognizes a participant on a later page without accepting an incomplete set", async () => {
  const f = fixture();
  f.commits[0].author = null;
  f.commits[263].author = person(2);
  await f.run("record");
  expect(f.pages).toEqual([1, 2, 3]);
  expect(f.failures).toEqual([unrecorded]);
  expect(f.writes).toEqual([]);
});

test("does not address the recording warning to an unrelated account or an inexact request", async () => {
  const f = fixture();
  f.commits[0].author = null;
  f.commits[1].author = person(2);
  await f.run("record", 2, "agree ");
  await f.run("record", 3);
  await f.run("record", 1);
  expect(f.failures).toEqual([]);
  expect(f.comments).toEqual([]);
  expect(f.writes).toEqual([]);
});

test.each(["moved", "truncated", "invalid"])("distinguishes an unlinked author from a snapshot marked as %s", async reason => {
  const f = fixture();
  f.pr.user = person(2);
  f.commits[0].author = null;
  if (reason === "moved") f.options.changeOnRead = 2;
  if (reason === "truncated") f.commits.pop();
  if (reason === "invalid") f.commits[100].author = person(0);
  await f.run("record");
  expect(f.failures).toEqual([incomplete]);
  expect(f.writes).toEqual([]);
  expect(f.comments).toEqual([]);
});
