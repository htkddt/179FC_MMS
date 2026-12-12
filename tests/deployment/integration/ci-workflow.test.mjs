import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const workflowsUrl = new URL("../../../.github/workflows/", import.meta.url);

function normalizeWorkflowLineEndings(source) {
  return source.replace(/\r\n/g, "\n");
}

async function readWorkflow(name) {
  return normalizeWorkflowLineEndings(
    await readFile(new URL(name, workflowsUrl), "utf8"),
  );
}

function workflowJobs(source) {
  const jobs = [...source.matchAll(/^  (\w+):\n    name: (.+)\n/gm)];
  return jobs.map((job, index) => ({
    id: job[1], source: source.slice(job.index, jobs[index + 1]?.index ?? source.length),
  }));
}

function revisionGuard(job) {
  const step = job.match(/      - name: Verify checked out revision\n([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(step, "Every job must verify its checkout before installing dependencies");
  assert.match(step[1], /        shell: bash\n/);
  assert.match(step[1], /EXPECTED_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  const run = step[1].match(/        run: \|\n([\s\S]*)/);
  assert.ok(run, "Revision verification must run a shell assertion");
  return run[1].split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
}

test("checks out the immutable PR head and verifies it before dependencies in all five jobs", async () => {
  for (const [name, expectedJobs] of [["backend-ci.yml", ["build", "test", "database"]], ["frontend-ci.yml", ["build", "test"]]]) {
    const jobs = workflowJobs(await readWorkflow(name));
    assert.deepEqual(jobs.map(job => job.id), expectedJobs);
    for (const { id, source } of jobs) {
      assert.match(source, /uses: actions\/checkout@v6\n        with:\n          ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/, `${name}/${id}`);
      revisionGuard(source);
      const verification = source.indexOf('      - name: Verify checked out revision');
      assert.ok(verification > source.indexOf('uses: actions/checkout@v6'));
      assert.ok(verification < source.indexOf('      - name: Set up Node.js'));
      assert.ok(verification < source.indexOf('run: npm ci'));
    }
  }
});

test("revision guards log the full checkout SHA and stop subsequent work on mismatched or missing SHA", async () => {
  const cwd = fileURLToPath(new URL('../../../', import.meta.url));
  const actual = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const different = (actual[0] === '0' ? '1' : '0') + actual.slice(1);
  const bash = process.platform === 'win32'
    ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : '/bin/bash';
  for (const name of ['backend-ci.yml', 'frontend-ci.yml']) {
    for (const { id, source } of workflowJobs(await readWorkflow(name))) {
      const script = revisionGuard(source) + '\nprintf "revision-guard-passed\\n"\n';
      for (const expected of [actual, different, '']) {
        const result = spawnSync(bash, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
          cwd, encoding: 'utf8', env: { ...process.env, EXPECTED_HEAD_SHA: expected }, timeout: 10000,
        });
        assert.ifError(result.error);
        assert.ok(result.stdout.includes(`Checked out revision: ${actual}`), `${name}/${id}: ${result.stderr}`);
        assert.ok(result.stdout.includes(`Expected revision: ${expected}`));
        if (expected === actual) {
          assert.equal(result.status, 0);
          assert.match(result.stdout, /revision-guard-passed/);
        } else {
          assert.notEqual(result.status, 0);
          assert.doesNotMatch(result.stdout, /revision-guard-passed/);
        }
      }
    }
  }
});

test("runs both reusable CI workflows from the single pull-request entrypoint", async () => {
  const caller = await readWorkflow("runs.yml");

  assert.match(
    caller,
    /on:\n  pull_request:\n    branches:\n      - main\n    types: \[opened, synchronize, reopened\]/,
  );
  assert.match(caller, /\n    uses: \.\/\.github\/workflows\/backend-ci\.yml/);
  assert.match(caller, /\n    uses: \.\/\.github\/workflows\/frontend-ci\.yml/);
  assert.doesNotMatch(caller, /\n    (steps|needs|runs-on):/);
});

test("keeps reusable frontend Build and Test gates without duplicate PR triggers", async () => {
  const [frontend, backend] = await Promise.all([
    readWorkflow("frontend-ci.yml"),
    readWorkflow("backend-ci.yml"),
  ]);

  for (const callee of [frontend, backend]) {
    assert.match(callee, /on:\n  workflow_call:\n/);
    assert.doesNotMatch(callee, /\n  (pull_request|push|workflow_dispatch):/);
  }
  assert.match(frontend, /\n  build:\n    name: Build/);
  assert.match(frontend, /\n  test:\n    name: Test\n    needs: build/);
  assert.match(frontend, /cache-dependency-path: frontend\/package-lock\.json/);
  assert.equal((frontend.match(/run: npm ci\n/g) ?? []).length, 2);
  assert.match(frontend, /working-directory: frontend\n        run: npm run build/);
  assert.match(frontend, /working-directory: frontend\n        run: npm test/);
  assert.match(frontend, /run: npx playwright install --with-deps chromium/);
  assert.match(
    frontend,
    /working-directory: frontend\n        env:\n          PLAYWRIGHT_CHANNEL: chromium\n        run: npm run test:browser/,
  );
  assert.equal((frontend.match(/node-version: 26\n/g) ?? []).length, 2);
});

test("gates backend tests on Build and prepares each runner independently", async () => {
  const backend = await readWorkflow("backend-ci.yml");
  const jobs = [...backend.matchAll(/^  (\w+):\n    name: (.+)\n/gm)];
  assert.deepEqual(jobs.map(([, id, name]) => [id, name]), [
    ["build", "Build"], ["test", "Test"], ["database", "Database"],
  ]);
  const build = backend.slice(jobs[0].index, jobs[1].index);
  const testJob = backend.slice(jobs[1].index, jobs[2].index);
  assert.match(testJob, /^  test:\n    name: Test\n    needs: build\n/);
  // Default success gating must not be bypassed at job or step level.
  assert.doesNotMatch(backend, /^\s+(if|continue-on-error):/m);
  for (const job of [build, testJob]) {
    assert.match(job, /runs-on: ubuntu-latest/);
    assert.match(job, /uses: actions\/checkout@v6/);
    assert.match(job, /uses: actions\/setup-node@v6/);
    assert.match(job, /node-version: 26\n/);
    assert.match(job, /cache-dependency-path: backend\/package-lock\.json/);
    assert.match(job, /working-directory: backend\n        run: npm ci\n/);
  }
  assert.match(build, /working-directory: backend\n        run: npm run build\n/);
  assert.doesNotMatch(build, /run: npm (?:test|run test:)/);
  assert.match(testJob, /working-directory: backend\n        run: npm test\n/);
  assert.match(testJob, /working-directory: backend\n        run: npm run test:deployment\n/);
  assert.doesNotMatch(testJob, /run: npm run test:ci/);
  const scripts = JSON.parse(await readFile(
    new URL("../../../backend/package.json", import.meta.url), "utf8",
  )).scripts;
  assert.equal(scripts.test, "npm run test:unit && npm run test:integration");
  assert.equal(scripts["test:deployment"], "npm run build && node --test ../tests/deployment/integration/*.test.mjs");
});

test("isolates explicit Atlas secrets to the read-only Database smoke step", async () => {
  const caller = await readWorkflow("runs.yml");
  const backend = await readWorkflow("backend-ci.yml");
  const database = backend.slice(backend.indexOf('\n  database:'));
  assert.match(database, /name: Database\n    needs: build/);
  for (const secret of ['ATLAS_CI_URI', 'ATLAS_CI_HOST']) {
    assert.ok(caller.slice(caller.indexOf('  backend:'), caller.indexOf('  frontend:'))
      .includes(secret + ': ${{ secrets.' + secret + ' }}'));
    assert.ok(backend.includes(`      ${secret}:\n        required: false`));
  }
  assert.match(database, /DATABASE_URI: \$\{\{ secrets\.ATLAS_CI_URI \}\}/);
  assert.match(database, /ATLAS_CI_HOST: \$\{\{ secrets\.ATLAS_CI_HOST \}\}/);
  assert.match(database, /DATABASE_NAME: 179fc_mms_preview/);
  assert.match(database, /DATABASE_ENABLED: 'true'/);
  assert.match(database, /DATABASE_CONNECT_TIMEOUT_MS: '10000'/);
  assert.match(database, /run: npm run test:atlas/);
  assert.doesNotMatch(database, /services:|mongo:8|python|RUN_DATABASE_TESTS|test:database|seed|migrat|continue-on-error|\n\s+if:/i);
  assert.doesNotMatch(backend.slice(backend.indexOf('\n  build:'), backend.indexOf('\n  database:')), /secrets\.|needs: database|ATLAS_CI/);
  assert.doesNotMatch(caller.slice(caller.indexOf('  frontend:')), /secrets:|ATLAS_CI/);
  assert.doesNotMatch(caller, /pull_request_target|secrets:\s*inherit/);
  const scripts = JSON.parse(await readFile(new URL('../../../backend/package.json', import.meta.url), 'utf8')).scripts;
  assert.match(scripts['test:atlas'], /atlas-readiness\.test\.ts$/);
  assert.doesNotMatch(scripts['test:atlas'], /DATABASE_ENABLED=false|ATLAS_FIXTURE|preload/);
  assert.doesNotMatch(scripts['test:integration'], /atlas-readiness\.test\.ts/);
  // Merging authentication must retain both feature and Atlas regression coverage.
  assert.match(scripts['test:integration'], /auth-http\.test\.ts/);
  assert.match(scripts['test:integration'], /atlas-smoke-regression\.test\.ts/);
  assert.match(scripts['test:unit'], /unit\/\*\.test\.ts/);
  assert.match(scripts['test:database'], /backend-readiness\.test\.ts/);
  assert.match(scripts['test:database'], /auth-mongodb\.test\.ts/);
  assert.match(scripts['test:database'], /auth-manual-account\.test\.ts/);
  assert.doesNotMatch(scripts['test:database'], /atlas-readiness\.test\.ts/);
});

test("owns cancellation in the caller and grants only read permission to callees", async () => {
  const [caller, frontend, backend] = await Promise.all([
    readWorkflow("runs.yml"),
    readWorkflow("frontend-ci.yml"),
    readWorkflow("backend-ci.yml"),
  ]);

  assert.match(
    caller,
    /concurrency:\n  group: ci-\$\{\{ github.event.pull_request.number \}\}\n  cancel-in-progress: true/,
  );
  for (const workflow of [caller, frontend, backend]) {
    assert.match(workflow, /permissions:\n  contents: read\n\n/);
    assert.doesNotMatch(workflow, /:\s*write\b|secrets:\s*inherit/);
  }
  for (const callee of [frontend, backend]) {
    assert.doesNotMatch(callee, /\bconcurrency:/);
  }
});

test("has no GitHub Pages deployment or extra pull-request entrypoints", async () => {
  const files = (await readdir(workflowsUrl)).filter(name => /\.ya?ml$/.test(name));

  for (const name of files) {
    const workflow = await readWorkflow(name);
    assert.doesNotMatch(workflow, /actions\/(configure-pages|upload-pages-artifact|deploy-pages)@/);
    assert.doesNotMatch(workflow, /\bpages:\s*write|github-pages|VITE_BASE_PATH/);
    if (name !== "runs.yml") {
      assert.doesNotMatch(workflow, /\n  pull_request:/, name);
    }
  }
});

test("reads workflow rules from CRLF source files", async () => {
  const source = await readWorkflow("frontend-ci.yml");
  const workflow = normalizeWorkflowLineEndings(
    source.replace(/\r?\n/g, "\r\n"),
  );

  assert.match(workflow, /\n  test:\n    name: Test\n    needs: build/);
});
