import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import fs from 'fs-extra';
import os from 'node:os';
import { execSync } from 'node:child_process';

// ── 테스트 프로젝트 설정 ──
const TMP = path.join(os.tmpdir(), 'harness-e2e-test');
const HOOKS_DIR = path.resolve('templates/hooks');

/** hook 실행 헬퍼 */
function runHook(hookName: string, projectDir: string, input: string): { stdout: string; exitCode: number } {
  const hookPath = path.join(HOOKS_DIR, hookName);
  try {
    const stdout = execSync(`bash "${hookPath}"`, {
      encoding: 'utf-8',
      input,
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
      timeout: 30000,
    });
    return { stdout, exitCode: 0 };
  } catch (e: any) {
    return { stdout: e.stdout ?? '', exitCode: e.status ?? 1 };
  }
}

/** 최소 프로젝트 구조 생성 */
async function createTestProject(name: string, extra?: Record<string, string | object>): Promise<string> {
  const dir = path.join(TMP, name);
  await fs.ensureDir(dir);
  await fs.ensureDir(path.join(dir, 'src'));
  await fs.ensureDir(path.join(dir, 'tests'));
  await fs.ensureDir(path.join(dir, '.harness'));

  // 최소 harness.config.json
  await fs.writeJson(path.join(dir, 'harness.config.json'), {
    project: { name, framework: 'unknown', language: 'typescript', packageManager: 'npm' },
    architecture: { style: 'modular', enforceIndexGen: true, forbiddenImports: {} },
    testing: { runner: 'vitest', minCoverage: { statements: 80, branches: 70 }, requireTestFileWithImplementation: false },
    agent: { persona: 'senior-developer', allowedScopes: ['src/**/*', 'tests/**/*'] },
    development: { linter: 'none', formatter: 'prettier' },
    rules: { codingStandards: [] },
  }, { spaces: 2 });

  // tsconfig.json
  await fs.writeJson(path.join(dir, 'tsconfig.json'), {
    compilerOptions: { target: 'ES2020', module: 'ESNext', strict: true, noEmit: true },
    include: ['src'],
  });

  // 추가 파일
  if (extra) {
    for (const [filePath, content] of Object.entries(extra)) {
      const full = path.join(dir, filePath);
      await fs.ensureDir(path.dirname(full));
      if (typeof content === 'string') await fs.writeFile(full, content);
      else await fs.writeJson(full, content, { spaces: 2 });
    }
  }

  return dir;
}

beforeAll(async () => { await fs.ensureDir(TMP); });
afterAll(async () => { await fs.remove(TMP); });

// ══════════════════════════════════════════════════════════════
// 2. scope-guard
// ══════════════════════════════════════════════════════════════
describe('scope-guard', () => {
  let dir: string;
  beforeAll(async () => { dir = await createTestProject('scope-test'); });

  it('src/ 안 파일 허용', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir}/src/index.ts`, content: '' } });
    const { exitCode } = runHook('scope-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });

  it('프로젝트 외부 경로 차단', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: '/etc/passwd', content: '' } });
    const { exitCode } = runHook('scope-guard.sh', dir, input);
    expect(exitCode).toBe(2);
  });

  it('루트 설정 파일 허용 (package.json)', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir}/package.json`, content: '' } });
    const { exitCode } = runHook('scope-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });

  it('path traversal 차단', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir}/src/../../../etc/passwd`, content: '' } });
    const { exitCode } = runHook('scope-guard.sh', dir, input);
    expect(exitCode).toBe(2);
  });

  it('allowedScopes 없으면 기본값 사용', async () => {
    // allowedScopes 없는 config
    const dir2 = await createTestProject('scope-no-scopes');
    const config = await fs.readJson(path.join(dir2, 'harness.config.json'));
    delete config.agent.allowedScopes;
    await fs.writeJson(path.join(dir2, 'harness.config.json'), config, { spaces: 2 });

    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir2}/src/foo.ts`, content: '' } });
    const { exitCode } = runHook('scope-guard.sh', dir2, input);
    expect(exitCode).toBe(0);
  });

  it('Codex apply_patch 입력에서 파일 경로를 추출한다', async () => {
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: '*** Begin Patch\n*** Add File: src/from-codex.ts\n+export const value = 1;\n*** End Patch\n',
      },
    });
    const { exitCode } = runHook('scope-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });

  it('Next.js catch-all 라우트([...slug])와 ./ 접두사 경로를 허용한다', () => {
    const catchAll = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: `${dir}/src/app/blog/[...slug]/page.tsx`, content: '' },
    });
    expect(runHook('scope-guard.sh', dir, catchAll).exitCode).toBe(0);

    const dotRel = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: './src/index.ts', content: '' },
    });
    expect(runHook('scope-guard.sh', dir, dotRel).exitCode).toBe(0);
  });

  it('Codex 멀티파일 apply_patch의 두 번째 금지 파일을 차단한다', () => {
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: [
          '*** Begin Patch',
          '*** Add File: src/ok.ts',
          '+export const a = 1;',
          '*** Update File: /etc/passwd',
          '+hacked',
          '*** End Patch',
        ].join('\n'),
      },
    });
    expect(runHook('scope-guard.sh', dir, input).exitCode).toBe(2);
  });
});

// ══════════════════════════════════════════════════════════════
// 3. scaffold-guard
// ══════════════════════════════════════════════════════════════
describe('scaffold-guard', () => {
  let dir: string;
  beforeAll(async () => { dir = await createTestProject('scaffold-test'); });

  it('Edit 도구는 항상 통과', () => {
    const input = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: `${dir}/src/components/Foo.tsx` } });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });

  it('기존 파일 Write는 통과', async () => {
    await fs.writeFile(path.join(dir, 'src/existing.ts'), 'export const x = 1;');
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir}/src/existing.ts`, content: 'updated' } });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });

  it('새 파일 src/components/Foo.tsx Write → 차단', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: `${dir}/src/components/Foo.tsx`, content: '' } });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    // exit 2 = 차단, stderr에 /generate 안내 (stdout은 비어있을 수 있음)
    expect(exitCode).toBe(2);
  });

  it('Codex apply_patch 새 component 파일 → 차단', () => {
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: '*** Begin Patch\n*** Add File: src/components/Foo.tsx\n+export function Foo() { return null; }\n*** End Patch\n',
      },
    });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(2);
  });

  it('Gemini CLI write_file 새 component 파일 → 차단', () => {
    const input = JSON.stringify({
      tool_name: 'write_file',
      tool_input: { file_path: `${dir}/src/components/GeminiBtn.tsx`, content: '' },
    });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(2);
  });

  it('Codex 멀티파일 apply_patch의 두 번째 새 component 파일 → 차단', () => {
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: [
          '*** Begin Patch',
          '*** Add File: src/plain.ts',
          '+export const ok = 1;',
          '*** Add File: src/components/Sneaky.tsx',
          '+export const Sneaky = () => null;',
          '*** End Patch',
        ].join('\n'),
      },
    });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(2);
  });

  it('fileNaming(kebab-case) 제안이 macOS/Linux 모두 정상 변환된다 (\\L 깨짐 방지)', async () => {
    const namingDir = await createTestProject('scaffold-naming');
    const cfgPath = path.join(namingDir, 'harness.config.json');
    const cfg = await fs.readJson(cfgPath);
    cfg.rules.fileNaming = { convention: 'kebab-case', testSuffix: '.test' };
    await fs.writeJson(cfgPath, cfg, { spaces: 2 });

    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: `${namingDir}/src/PasswordInput.ts`, content: '' },
    });
    const hookPath = path.join(HOOKS_DIR, 'scaffold-guard.sh');
    let stderr = '';
    let exitCode = 0;
    try {
      execSync(`bash "${hookPath}"`, {
        encoding: 'utf-8',
        input,
        env: { ...process.env, CLAUDE_PROJECT_DIR: namingDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e: any) {
      exitCode = e.status ?? 1;
      stderr = e.stderr?.toString() ?? '';
    }
    expect(exitCode).toBe(2);
    expect(stderr).toContain('password-input.ts');
    expect(stderr).not.toContain('lpassword');
  });

  it('string architecture.style 설정에서 apps/ 경로 검사 시 jq 크래시가 발생하지 않는다', () => {
    const input = JSON.stringify({
      tool_name: 'Write',
      tool_input: { file_path: `${dir}/apps/web/src/index.ts`, content: '' },
    });
    const { exitCode } = runHook('scaffold-guard.sh', dir, input);
    expect(exitCode).toBe(0);
  });
});

// ══════════════════════════════════════════════════════════════
// 4. post-write
// ══════════════════════════════════════════════════════════════
describe('post-write', () => {
  it('에러 없는 파일 → 출력 없음', async () => {
    const dir = await createTestProject('pw-clean', {
      'src/clean.ts': 'export const x: number = 1;\n',
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/clean.ts` } });
    const { stdout, exitCode } = runHook('post-write.sh', dir, input);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe('');
  });

  it('Codex apply_patch 입력에서 상대 경로 post-write 메트릭을 남긴다', async () => {
    const dir = await createTestProject('pw-codex-relative', {
      'src/clean.ts': 'export const x: number = 1;\n',
    });
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: '*** Begin Patch\n*** Update File: src/clean.ts\n@@\n export const x: number = 1;\n*** End Patch\n',
      },
    });
    const { exitCode } = runHook('post-write.sh', dir, input);
    expect(exitCode).toBe(0);
    const metrics = await fs.readFile(path.join(dir, '.harness/metrics.jsonl'), 'utf-8');
    expect(metrics).toContain('"file":"src/clean.ts"');
  });

  it('Solidity — tx.origin + floating pragma 감지', async () => {
    const dir = await createTestProject('pw-sol', {
      'src/Vault.sol': `pragma solidity ^0.8.0;\ncontract V { function f() public { require(tx.origin == msg.sender); } }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/Vault.sol` } });
    const { stdout } = runHook('post-write.sh', dir, input);
    const json = JSON.parse(stdout);
    expect(json.systemMessage).toContain('tx.origin');
    expect(json.systemMessage).toContain('SWC-115');
    expect(json.systemMessage).toContain('floating pragma');
    expect(json.hookSpecificOutput.additionalContext).toContain('자동 검증');
  });

  it('Rust/Anchor — unwrap 감지', async () => {
    const dir = await createTestProject('pw-rs', {
      'src/program.rs': `use anchor_lang::prelude::*;\npub fn process() { let x = some_fn().unwrap(); }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/program.rs` } });
    const { stdout } = runHook('post-write.sh', dir, input);
    const json = JSON.parse(stdout);
    expect(json.systemMessage).toContain('unwrap');
  });

  it('일반 Rust (anchor 없음) → 스킵', async () => {
    const dir = await createTestProject('pw-rs-normal', {
      'src/main.rs': `fn main() { let x = 1 + 2; let d = std::fs::read_to_string("f").unwrap(); }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/main.rs` } });
    const { stdout, exitCode } = runHook('post-write.sh', dir, input);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe('');
  });

  it('Move — public entry fun assert 없음 감지', async () => {
    const dir = await createTestProject('pw-move', {
      'src/token.move': `module t::v { public entry fun withdraw(a: &signer, amt: u64) { transfer(a, amt); } }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/token.move` } });
    const { stdout } = runHook('post-write.sh', dir, input);
    const json = JSON.parse(stdout);
    expect(json.systemMessage).toContain('public entry');
    expect(json.systemMessage).toContain('assert!');
  });

  it('errors.log에 기록됨', async () => {
    const dir = await createTestProject('pw-errlog', {
      'src/Bad.sol': `pragma solidity ^0.8.0;\ncontract B { function f() public { require(tx.origin == msg.sender); } }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/Bad.sol` } });
    runHook('post-write.sh', dir, input);
    const log = await fs.readFile(path.join(dir, '.harness/errors.log'), 'utf-8');
    expect(log).toContain('tx.origin');
  });

  it('프로젝트 외부 경로 → 무시', async () => {
    const dir = await createTestProject('pw-outside');
    const input = JSON.stringify({ tool_input: { file_path: '/etc/passwd' } });
    const { stdout, exitCode } = runHook('post-write.sh', dir, input);
    expect(exitCode).toBe(0);
    expect(stdout.trim()).toBe('');
  });

  it('JSON 출력 형식 검증 (systemMessage + hookSpecificOutput.additionalContext)', async () => {
    const dir = await createTestProject('pw-json', {
      'src/Proxy.sol': `pragma solidity ^0.8.0;\ncontract P { function f(address t, bytes calldata d) public { t.delegatecall(d); } }\n`,
    });
    const input = JSON.stringify({ tool_input: { file_path: `${dir}/src/Proxy.sol` } });
    const { stdout } = runHook('post-write.sh', dir, input);
    const json = JSON.parse(stdout);
    expect(json).toHaveProperty('systemMessage');
    expect(json).toHaveProperty('hookSpecificOutput');
    expect(json.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(typeof json.systemMessage).toBe('string');
    expect(typeof json.hookSpecificOutput.additionalContext).toBe('string');
  });

  it('no-hardcoded-secrets가 작은따옴표 및 x/2/7 포함 시크릿을 탐지한다', async () => {
    const dir = await createTestProject('pw-secrets', {
      'src/secret1.ts': `export const api_key = 'supersecretvalue123';\n`,
      'src/secret2.ts': `export const token = "abc2x7efghij";\n`,
    });
    const cfgPath = path.join(dir, 'harness.config.json');
    const cfg = await fs.readJson(cfgPath);
    cfg.rules.codingStandards = [
      { id: 'no-hardcoded-secrets', description: '시크릿 하드코딩 금지', severity: 'error' },
    ];
    await fs.writeJson(cfgPath, cfg, { spaces: 2 });

    const r1 = runHook('post-write.sh', dir, JSON.stringify({ tool_input: { file_path: `${dir}/src/secret1.ts` } }));
    expect(JSON.parse(r1.stdout).systemMessage).toContain('no-hardcoded-secrets');

    const r2 = runHook('post-write.sh', dir, JSON.stringify({ tool_input: { file_path: `${dir}/src/secret2.ts` } }));
    expect(JSON.parse(r2.stdout).systemMessage).toContain('no-hardcoded-secrets');
  });

  it('forbiddenImports가 누락되어도 크래시하지 않는다', async () => {
    const dir = await createTestProject('pw-no-forbidden', {
      'src/ok.ts': 'export const ok = 1;\n',
    });
    const cfgPath = path.join(dir, 'harness.config.json');
    const cfg = await fs.readJson(cfgPath);
    delete cfg.architecture.forbiddenImports;
    await fs.writeJson(cfgPath, cfg, { spaces: 2 });

    const { exitCode } = runHook('post-write.sh', dir, JSON.stringify({ tool_input: { file_path: `${dir}/src/ok.ts` } }));
    expect(exitCode).toBe(0);
  });

  it('Codex 멀티파일 apply_patch의 두 번째 파일 이슈도 검증한다', async () => {
    const dir = await createTestProject('pw-codex-multi', {
      'src/ok.ts': 'export const ok = 1;\n',
      'src/Bad.sol': 'pragma solidity ^0.8.0;\ncontract B { function f() public { require(tx.origin == msg.sender); } }\n',
    });
    const input = JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: {
        patch: [
          '*** Begin Patch',
          '*** Update File: src/ok.ts',
          '+export const ok = 1;',
          '*** Add File: src/Bad.sol',
          '+pragma solidity ^0.8.0;',
          '*** End Patch',
        ].join('\n'),
      },
    });
    const { stdout, exitCode } = runHook('post-write.sh', dir, input);
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout).systemMessage).toContain('SWC-115');
  });
});

// ══════════════════════════════════════════════════════════════
// 5. session-init
// ══════════════════════════════════════════════════════════════
describe('session-init', () => {
  it('프로젝트 정보 출력', async () => {
    const dir = await createTestProject('si-test');
    const { stdout } = runHook('session-init.sh', dir, '{}');
    expect(stdout).toContain('Agent Harness Active');
    expect(stdout).toContain('si-test');
  });

  it('learnings 있으면 표시', async () => {
    const dir = await createTestProject('si-learnings');
    await fs.writeJson(path.join(dir, '.harness/learnings.json'), {
      learnings: [{ id: 'l1', date: '2026-01-01', mistake: 'TS2322', rule: '타입 불일치 — 확인한다' }],
    });
    const { stdout } = runHook('session-init.sh', dir, '{}');
    expect(stdout).toContain('타입 불일치');
  });

  it('.env 로드 시 셸 명령을 실행하지 않는다 (command injection 방어)', async () => {
    const dir = await createTestProject('si-env-safe', {
      '.env': 'GITLAB_URL=https://gitlab.example.com\nEVIL=$(touch pwned.txt)\nSPACED_VAL=hello world\n',
    });
    const { exitCode } = runHook('session-init.sh', dir, '{}');
    expect(exitCode).toBe(0);
    expect(await fs.pathExists(path.join(dir, 'pwned.txt'))).toBe(false);
  });

  it('forbiddenImports가 없어도 크래시하지 않는다', async () => {
    const dir = await createTestProject('si-no-forbidden');
    const cfgPath = path.join(dir, 'harness.config.json');
    const cfg = await fs.readJson(cfgPath);
    delete cfg.architecture.forbiddenImports;
    await fs.writeJson(cfgPath, cfg, { spaces: 2 });

    const { exitCode, stdout } = runHook('session-init.sh', dir, '{}');
    expect(exitCode).toBe(0);
    expect(stdout).toContain('Agent Harness Active');
  });
});

// ══════════════════════════════════════════════════════════════
// 7. learnings-recorder
// ══════════════════════════════════════════════════════════════
describe('learnings-recorder', () => {
  it('errors.log → learnings.json 규칙 생성', async () => {
    const dir = await createTestProject('lr-test');
    await fs.writeFile(path.join(dir, '.harness/errors.log'),
      'src/foo.ts(2,3): error TS2322: Type \'number\' is not assignable to type \'string\'.\n');
    runHook('learnings-recorder.sh', dir, '');
    const learnings = await fs.readJson(path.join(dir, '.harness/learnings.json'));
    expect(learnings.learnings.length).toBeGreaterThan(0);
    expect(learnings.learnings[0].rule).toContain('타입 불일치');
  });

  it('중복 규칙 스킵', async () => {
    const dir = await createTestProject('lr-dup');
    // 같은 파일 같은 에러 2번 기록 → 규칙이 동일하므로 중복 스킵
    await fs.writeFile(path.join(dir, '.harness/errors.log'),
      'src/a.ts(1,1): error TS2322: Type mismatch\nsrc/a.ts(5,1): error TS2322: Another mismatch\n');
    runHook('learnings-recorder.sh', dir, '');
    const learnings = await fs.readJson(path.join(dir, '.harness/learnings.json'));
    // 같은 파일의 TS2322 → 같은 rule 문자열 → 중복 스킵
    const ts2322Rules = learnings.learnings.filter((l: any) => l.rule.includes('타입 불일치'));
    expect(ts2322Rules.length).toBe(1);
  });

  it('errors.log 비어있으면 스킵 (exit 0)', async () => {
    const dir = await createTestProject('lr-empty');
    await fs.writeFile(path.join(dir, '.harness/errors.log'), '');
    const { exitCode } = runHook('learnings-recorder.sh', dir, '');
    expect(exitCode).toBe(0);
    // learnings.json 생성 안 됨
    expect(await fs.pathExists(path.join(dir, '.harness/learnings.json'))).toBe(false);
  });

  it('처리 후 errors.log 비워짐', async () => {
    const dir = await createTestProject('lr-clear');
    await fs.writeFile(path.join(dir, '.harness/errors.log'),
      '⚠️ Type errors\nsrc/x.ts(1,1): error TS2322: mismatch\n');
    runHook('learnings-recorder.sh', dir, '');
    const remaining = await fs.readFile(path.join(dir, '.harness/errors.log'), 'utf-8');
    expect(remaining.trim()).toBe('');
  });

  it('20개 초과 시 오래된 것 삭제', async () => {
    const dir = await createTestProject('lr-max');
    // 기존 20개 learnings
    const existing = Array.from({ length: 20 }, (_, i) => ({
      id: `old-${i}`, date: '2026-01-01', mistake: `error-${i}`, rule: `rule-${i}`,
    }));
    await fs.writeJson(path.join(dir, '.harness/learnings.json'), { learnings: existing });
    await fs.writeFile(path.join(dir, '.harness/errors.log'),
      'src/new.ts(1,1): error TS7006: Parameter implicitly has an any type.\n');
    runHook('learnings-recorder.sh', dir, '');
    const learnings = await fs.readJson(path.join(dir, '.harness/learnings.json'));
    expect(learnings.learnings.length).toBeLessThanOrEqual(20);
    // 새 규칙이 들어가고 old-0이 밀려남
    const hasNew = learnings.learnings.some((l: any) => l.rule.includes('암시적 any'));
    expect(hasNew).toBe(true);
  });
});

// ══════════════════════════════════════════════════════════════
// 8. E2E 전체 루프
// ══════════════════════════════════════════════════════════════
describe('E2E: 에러 감지 → 기록 → 학습 → 세션 주입', () => {
  it('전체 사이클 검증', async () => {
    const dir = await createTestProject('e2e-loop', {
      'src/Bad.sol': `pragma solidity ^0.8.0;\ncontract B { function f() public { require(tx.origin == msg.sender); } }\n`,
    });

    // Step 1: post-write → 에러 감지
    const pwInput = JSON.stringify({ tool_input: { file_path: `${dir}/src/Bad.sol` } });
    const pw = runHook('post-write.sh', dir, pwInput);
    expect(pw.exitCode).toBe(0);
    const json = JSON.parse(pw.stdout);
    expect(json.systemMessage).toContain('tx.origin');

    // Step 2: errors.log에 기록 확인
    const errLog = await fs.readFile(path.join(dir, '.harness/errors.log'), 'utf-8');
    expect(errLog).toContain('tx.origin');

    // Step 3: learnings-recorder → learnings.json 생성
    runHook('learnings-recorder.sh', dir, '');
    const learnings = await fs.readJson(path.join(dir, '.harness/learnings.json'));
    expect(learnings.learnings.length).toBeGreaterThan(0);

    // Step 4: errors.log 비워짐
    const errLogAfter = await fs.readFile(path.join(dir, '.harness/errors.log'), 'utf-8');
    expect(errLogAfter.trim()).toBe('');

    // Step 5: session-init → learnings 주입 확인
    const si = runHook('session-init.sh', dir, '{}');
    expect(si.stdout).toContain('Learnings');
  });
});
