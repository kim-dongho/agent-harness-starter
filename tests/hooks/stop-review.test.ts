import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';
import { execSync } from 'node:child_process';

const STOP_REVIEW = path.resolve('templates/hooks/stop-review.sh');

function runStopReview(projectDir: string): { stdout: string; exitCode: number } {
  try {
    const stdout = execSync(`bash "${STOP_REVIEW}"`, {
      encoding: 'utf-8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
      cwd: projectDir,
      timeout: 15000,
    });
    return { stdout, exitCode: 0 };
  } catch (e: any) {
    return { stdout: e.stdout?.toString() ?? '', exitCode: e.status ?? 1 };
  }
}

describe('stop-review.sh', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahs-stop-'));
    await fs.ensureDir(path.join(tmpDir, 'src'));
    await fs.ensureDir(path.join(tmpDir, 'tests'));
    await fs.writeJson(path.join(tmpDir, 'harness.config.json'), {
      project: { name: 'stop-test', framework: 'unknown', language: 'javascript', packageManager: 'npm' },
      development: { linter: 'none', formatter: 'none' },
      testing: { runner: 'none', requireTestFileWithImplementation: true },
      agent: { allowedScopes: ['src/**/*', 'tests/**/*'] },
      rules: { fileNaming: { testSuffix: '.test' } },
    }, { spaces: 2 });

    execSync('git init && git config user.name test && git config user.email test@example.com && git add . && git commit -m init', {
      cwd: tmpDir,
      stdio: 'pipe',
    });
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('변경사항이 없으면 조기 종료한다', () => {
    const { stdout, exitCode } = runStopReview(tmpDir);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe('');
  });

  it('untracked 신규 파일의 스코프 위반을 감지한다', async () => {
    await fs.ensureDir(path.join(tmpDir, 'outside'));
    await fs.writeFile(path.join(tmpDir, 'outside/bad.js'), 'export const x = 1;\n');

    const { stdout, exitCode } = runStopReview(tmpDir);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Scope violations');
    expect(stdout).toContain('outside/bad.js');
  });

  it('requireTestFileWithImplementation이 tests/ 미러 경로의 테스트 파일을 인정한다', async () => {
    await fs.writeFile(path.join(tmpDir, 'src/calc.js'), 'export const add = (a, b) => a + b;\n');
    await fs.writeFile(path.join(tmpDir, 'tests/calc.test.js'), 'export {};\n');

    const { stdout, exitCode } = runStopReview(tmpDir);
    expect(exitCode).toBe(0);
    expect(stdout).not.toContain('테스트 파일 누락');
  });

  it('대응 테스트 파일이 없으면 누락을 경고한다', async () => {
    await fs.writeFile(path.join(tmpDir, 'src/untested.js'), 'export const x = 1;\n');

    const { stdout, exitCode } = runStopReview(tmpDir);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('테스트 파일 누락');
    expect(stdout).toContain('src/untested.js');
  });
});
