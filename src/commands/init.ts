/**
 * @fileoverview `harness init` 명령어
 *
 * 기존 프로젝트에 하네스만 세팅한다.
 * 보일러플레이트 생성 없이 harness.config.json + hooks + rules + skills만 추가.
 *
 * 동작:
 *   1. 프로젝트 자동 감지 (package.json, tsconfig.json 등 스캔)
 *   2. 인터랙티브 프롬프트로 에이전트/옵션 선택
 *   3. harness.config.json 생성
 *   4. adapter로 에이전트 설정 파일 동적 생성
 *   5. hooks 복사 + settings.json 등록
 *   6. skills 복사
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import fs from 'fs-extra';
import * as p from '@clack/prompts';
import pc from 'picocolors';
import { AGENTS, ISSUE_TRACKERS, GIT_PLATFORMS } from '../constants.js';
import { getAdapter, type AgentType } from '../engines/adapters/index.js';
import { loadStackRules, loadStackRulesByDir } from '../engines/adapters/loaders.js';
import { setupHarnessHooks } from '../generators/harness-hooks.js';
import { TEMPLATES_DIR } from '../scaffolder/utils.js';
import { getSkillsTargetDir, replaceSkillPlaceholders } from '../scaffolder/agent-rules.js';
import { getStackCategory, getStackRuleDirs, type AgentValue, type StackValue, type IssueTrackerValue, type GitPlatformValue } from '../constants.js';
import type { HarnessConfig } from '../engines/adapters/types.js';

/** JSON 파일을 안전하게 읽는다 (파싱 실패 시 null 반환) */
async function readJsonSafe<T = Record<string, any>>(filePath: string): Promise<T | null> {
  try {
    return await fs.readJson(filePath);
  } catch {
    return null;
  }
}

/** 워크스페이스 패턴(예: "apps/*", "packages/web")을 실제 패키지 디렉토리 목록으로 확장한다 */
async function expandWorkspacePattern(projectDir: string, rawPattern: string): Promise<string[]> {
  const trimmed = rawPattern.trim();
  if (!trimmed || trimmed.startsWith('!')) return [];
  const results: string[] = [];

  if (trimmed.endsWith('/*') || trimmed.endsWith('/**')) {
    const base = trimmed.replace(/\/\*+$/, '');
    const dir = path.join(projectDir, base);
    if (await fs.pathExists(dir)) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) results.push(path.join(dir, entry.name));
      }
    }
  } else {
    const dir = path.join(projectDir, trimmed);
    if (await fs.pathExists(dir)) {
      results.push(dir);
    }
  }
  return results;
}

/** git remote URL에서 Git 플랫폼을 추정한다 */
function detectGitPlatform(projectDir: string): GitPlatformValue {
  try {
    const remote = execFileSync('git', ['-C', projectDir, 'remote', 'get-url', 'origin'], {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    if (remote.toLowerCase().includes('gitlab')) return 'gitlab';
  } catch {
    // git 미설치 또는 remote 없음
  }
  return 'github';
}

/**
 * 모노레포 워크스페이스 하위 패키지 경로를 감지한다.
 * pnpm-workspace.yaml, package.json workspaces 지원.
 */
export async function detectWorkspacePackages(projectDir: string): Promise<string[]> {
  const results: string[] = [];

  // pnpm-workspace.yaml — packages: 섹션 하위 항목만 파싱
  const pnpmWs = path.join(projectDir, 'pnpm-workspace.yaml');
  if (await fs.pathExists(pnpmWs)) {
    const content = await fs.readFile(pnpmWs, 'utf-8');
    const lines = content.split('\n');
    let inPackages = false;
    for (const line of lines) {
      if (/^packages\s*:/.test(line)) {
        inPackages = true;
        continue;
      }
      if (inPackages && /^[A-Za-z0-9_-]+\s*:/.test(line)) {
        inPackages = false;
        continue;
      }
      if (!inPackages) continue;
      const match = line.match(/^\s*-\s*['"]?([^'"]+)['"]?\s*$/);
      if (match) {
        results.push(...await expandWorkspacePattern(projectDir, match[1]));
      }
    }
    return results;
  }

  // npm/yarn workspaces (package.json)
  const pkgPath = path.join(projectDir, 'package.json');
  if (await fs.pathExists(pkgPath)) {
    const pkg = await readJsonSafe(pkgPath);
    const workspaces: string[] = Array.isArray(pkg?.workspaces)
      ? pkg.workspaces
      : pkg?.workspaces?.packages ?? [];
    for (const ws of workspaces) {
      results.push(...await expandWorkspacePattern(projectDir, ws));
    }
  }

  return results;
}

/** 프로젝트 자동 감지 결과 */
interface DetectedProject {
  name: string;
  language: string;
  languages: string[];
  packageManager: string;
  linters: string[];
  testRunner: string;
  architecture: string;
  stacks: string[];
  isMonorepo: boolean;
}

/**
 * 기존 프로젝트를 스캔하여 프레임워크, 언어, 패키지 매니저 등을 자동 감지한다.
 *
 * @param projectDir - 프로젝트 루트 디렉토리
 * @returns 감지된 프로젝트 정보
 */
export async function detectProject(projectDir: string): Promise<DetectedProject> {
  const result: DetectedProject = {
    name: path.basename(projectDir),
    language: 'unknown',
    languages: [],
    packageManager: 'npm',
    linters: [],
    testRunner: 'vitest',
    architecture: 'modular',
    stacks: [],
    isMonorepo: false,
  };

  // 모든 package.json에서 deps 수집 (루트 + 워크스페이스 하위)
  const allDeps: Record<string, string> = {};
  const pkgPath = path.join(projectDir, 'package.json');
  if (await fs.pathExists(pkgPath)) {
    const pkg = await readJsonSafe(pkgPath);
    if (pkg) {
      result.name = pkg.name ?? result.name;
      Object.assign(allDeps, pkg.dependencies ?? {}, pkg.devDependencies ?? {});
    }
  }

  // 모노레포: 워크스페이스 하위 package.json도 스캔
  const workspacePaths = await detectWorkspacePackages(projectDir);
  result.isMonorepo = workspacePaths.length > 0;
  for (const wpPath of workspacePaths) {
    const wpPkg = path.join(wpPath, 'package.json');
    if (await fs.pathExists(wpPkg)) {
      const pkg = await readJsonSafe(wpPkg);
      if (pkg) {
        Object.assign(allDeps, pkg.dependencies ?? {}, pkg.devDependencies ?? {});
      }
    }
  }

  // ── JS/TS deps 기반 스택 감지 (독립 if — 모노레포에서 복수 스택 가능) ──
  if (allDeps['next']) {

    let hasAppDir = await fs.pathExists(path.join(projectDir, 'app'))
      || await fs.pathExists(path.join(projectDir, 'src', 'app'));
    if (!hasAppDir) {
      for (const wp of workspacePaths) {
        if (await fs.pathExists(path.join(wp, 'app')) || await fs.pathExists(path.join(wp, 'src', 'app'))) {
          hasAppDir = true; break;
        }
      }
    }
    result.stacks.push(hasAppDir ? 'nextjs-app' : 'nextjs-pages');
  }
  if (allDeps['@remix-run/react'] || allDeps['remix'] || allDeps['@react-router/dev']) {
    result.stacks.push('remix');
  }
  if (allDeps['nuxt']) {
    result.stacks.push('nuxt');
  }
  if (allDeps['svelte'] || allDeps['@sveltejs/kit']) {
    result.stacks.push('sveltekit');
  }
  if (allDeps['@angular/core']) {
    result.stacks.push('angular');
  }
  if (allDeps['react'] && allDeps['vite'] && !allDeps['next'] && !allDeps['@remix-run/react'] && !allDeps['@react-router/dev']) {
    result.stacks.push('react-vite');
  }
  if (allDeps['vue'] && allDeps['vite'] && !allDeps['nuxt']) {
    result.stacks.push('vue-vite');
  }
  if (allDeps['@nestjs/core']) {
    result.stacks.push('node-nestjs');
  }
  if (allDeps['express']) {
    result.stacks.push('node-express');
  }
  if (allDeps['hardhat']) {
    result.stacks.push('solidity-hardhat');
  }

  // JS/TS 언어 감지
  if (allDeps['typescript'] || await fs.pathExists(path.join(projectDir, 'tsconfig.json'))) {
    result.languages.push('typescript');
  } else if (Object.keys(allDeps).length > 0) {
    result.languages.push('javascript');
  }

  // 린터 감지 (복수 가능)
  if (allDeps['@biomejs/biome'] || allDeps['biome']) result.linters.push('biome');
  if (allDeps['eslint']) result.linters.push('eslint');

  // 테스트 러너 감지
  if (allDeps['vitest']) result.testRunner = 'vitest';
  else if (allDeps['jest']) result.testRunner = 'jest';

  // 패키지 매니저 감지 (lock 파일 기준 — Bun 1.2+ 텍스트 bun.lock 포함)
  if (await fs.pathExists(path.join(projectDir, 'bun.lock')) || await fs.pathExists(path.join(projectDir, 'bun.lockb'))) result.packageManager = 'bun';
  else if (await fs.pathExists(path.join(projectDir, 'pnpm-lock.yaml'))) result.packageManager = 'pnpm';
  else if (await fs.pathExists(path.join(projectDir, 'yarn.lock'))) result.packageManager = 'yarn';

  // ── Non-JS 프로젝트 감지 (루트 + 워크스페이스 + 루트 하위 1depth 전체 스캔) ──
  // 워크스페이스에 포함 안 된 디렉토리도 스캔 (예: python/, go-api/ 등)
  const rootEntries = await fs.readdir(projectDir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
  const rootSubDirs = rootEntries
    .filter((e): e is fs.Dirent => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
    .map((e) => path.join(projectDir, e.name));
  const scanDirs = [...new Set([projectDir, ...workspacePaths, ...rootSubDirs])];
  for (const dir of scanDirs) {
    const goMod = path.join(dir, 'go.mod');
    if (await fs.pathExists(goMod)) {
      if (!result.languages.includes('go')) result.languages.push('go');
      const goModContent = await fs.readFile(goMod, 'utf-8');
      if (goModContent.includes('github.com/gofiber/fiber')) {
        if (!result.stacks.includes('go-fiber')) result.stacks.push('go-fiber');
      } else if (goModContent.includes('github.com/gin-gonic/gin')) {
        if (!result.stacks.includes('go-gin')) result.stacks.push('go-gin');
      }
      const golangci = path.join(dir, '.golangci.yml');
      const golangciYaml = path.join(dir, '.golangci.yaml');
      if ((await fs.pathExists(golangci) || await fs.pathExists(golangciYaml)) && !result.linters.includes('golangci-lint')) result.linters.push('golangci-lint');
    }

    const cargoToml = path.join(dir, 'Cargo.toml');
    if (await fs.pathExists(cargoToml)) {
      if (!result.languages.includes('rust')) result.languages.push('rust');
      const cargoContent = await fs.readFile(cargoToml, 'utf-8');
      if (cargoContent.includes('axum') && !result.stacks.includes('rust-axum')) {
        result.stacks.push('rust-axum');
      } else if (cargoContent.includes('anchor-lang') && !result.stacks.includes('solana-anchor')) {
        result.stacks.push('solana-anchor');
      }
    }

    const pyProject = path.join(dir, 'pyproject.toml');
    const reqTxt = path.join(dir, 'requirements.txt');
    const hasPyProject = await fs.pathExists(pyProject);
    const hasReqTxt = await fs.pathExists(reqTxt);
    if (hasPyProject || hasReqTxt) {
      if (!result.languages.includes('python')) result.languages.push('python');
      // pyproject.toml과 requirements.txt 둘 다 있으면 모두 검사
      const pyContents: string[] = [];
      if (hasPyProject) pyContents.push(await fs.readFile(pyProject, 'utf-8'));
      if (hasReqTxt) pyContents.push(await fs.readFile(reqTxt, 'utf-8'));
      const pyContent = pyContents.join('\n');
      if (pyContent.includes('fastapi') && !result.stacks.includes('python-fastapi')) {
        result.stacks.push('python-fastapi');
      }
      if (pyContent.includes('django') && !result.stacks.includes('python-django')) {
        result.stacks.push('python-django');
      }
      if ((await fs.pathExists(path.join(dir, 'ruff.toml')) || await fs.pathExists(path.join(dir, '.ruff.toml'))) && !result.linters.includes('ruff')) result.linters.push('ruff');
    }

    const pomXml = path.join(dir, 'pom.xml');
    const buildGradle = path.join(dir, 'build.gradle');
    const buildGradleKts = path.join(dir, 'build.gradle.kts');
    const hasPom = await fs.pathExists(pomXml);
    const hasGradle = await fs.pathExists(buildGradle);
    const hasGradleKts = await fs.pathExists(buildGradleKts);
    if (hasPom || hasGradle || hasGradleKts) {
      if (!result.languages.includes('java')) result.languages.push('java');
      const buildContent = hasPom
        ? await fs.readFile(pomXml, 'utf-8')
        : hasGradleKts
          ? await fs.readFile(buildGradleKts, 'utf-8')
          : await fs.readFile(buildGradle, 'utf-8');
      if ((buildContent.includes('spring-boot') || buildContent.includes('org.springframework')) && !result.stacks.includes('java-spring')) {
        result.stacks.push('java-spring');
      }
    }

    if (await fs.pathExists(path.join(dir, 'foundry.toml'))) {
      if (!result.languages.includes('solidity')) result.languages.push('solidity');
      if (!result.stacks.includes('solidity-foundry')) {
        result.stacks.push('solidity-foundry');
      }
    }

    if (await fs.pathExists(path.join(dir, 'Move.toml'))) {
      if (!result.languages.includes('move')) result.languages.push('move');
      if (!result.stacks.includes('move-sui')) {
        result.stacks.push('move-sui');
      }
    }
  }

  // language = 대표 언어 (첫 번째)
  if (result.languages.length > 0) {
    result.language = result.languages[0];
  }

  // non-JS 단독 프로젝트일 때 packageManager/testRunner 보정
  const hasJsDeps = Object.keys(allDeps).length > 0;
  if (!hasJsDeps && result.languages.length > 0) {
    const lang = result.languages[0];
    if (lang === 'go') { result.packageManager = 'go'; result.testRunner = 'go test'; }
    else if (lang === 'rust') { result.packageManager = 'cargo'; result.testRunner = 'cargo test'; }
    else if (lang === 'python') {
      result.testRunner = 'pytest';
      for (const dir of scanDirs) {
        if (await fs.pathExists(path.join(dir, 'uv.lock'))) { result.packageManager = 'uv'; break; }
        if (await fs.pathExists(path.join(dir, 'poetry.lock'))) { result.packageManager = 'poetry'; break; }
      }
      if (result.packageManager === 'npm') result.packageManager = 'pip';
    }
    else if (lang === 'java') {
      result.testRunner = 'junit';
      for (const dir of scanDirs) {
        if (await fs.pathExists(path.join(dir, 'build.gradle')) || await fs.pathExists(path.join(dir, 'build.gradle.kts'))) { result.packageManager = 'gradle'; break; }
        if (await fs.pathExists(path.join(dir, 'pom.xml'))) { result.packageManager = 'maven'; break; }
      }
    }
    else if (lang === 'solidity') { result.packageManager = 'forge'; result.testRunner = 'forge test'; }
    else if (lang === 'move') { result.packageManager = 'sui'; result.testRunner = 'sui move test'; }
  }

  // 아키텍처 감지 (디렉토리 구조 기준) — FSD 최우선, 루트 + 워크스페이스 하위
  const dirsToCheck = [projectDir, ...workspacePaths];
  // 1차: FSD 먼저 찾기 (features + shared가 있으면 FSD 확정)
  for (const dir of dirsToCheck) {
    const srcDir = path.join(dir, 'src');
    if (await fs.pathExists(srcDir)) {
      const entries: string[] = await fs.readdir(srcDir).catch(() => [] as string[]);
      if (entries.includes('features') && entries.includes('shared')) { result.architecture = 'fsd'; break; }
    }
  }
  // 2차: FSD가 아니면 다른 아키텍처 체크
  if (result.architecture === 'modular') {
    for (const dir of dirsToCheck) {
      const srcDir = path.join(dir, 'src');
      if (await fs.pathExists(srcDir)) {
        const entries: string[] = await fs.readdir(srcDir).catch(() => [] as string[]);
        if (entries.includes('domain') && entries.includes('application')) { result.architecture = 'clean'; break; }
        else if (entries.includes('modules')) { result.architecture = 'modular'; break; }
        else if (entries.includes('controllers') && entries.includes('services')) { result.architecture = 'layered'; break; }
      }
      const rootEntries: string[] = await fs.readdir(dir).catch(() => [] as string[]);
      if (rootEntries.includes('internal') && rootEntries.includes('cmd')) { result.architecture = 'clean'; break; }
      else if (rootEntries.includes('domain') && rootEntries.includes('handler')) { result.architecture = 'clean'; break; }
    }
  }

  return result;
}

/**
 * `harness init` 명령어를 실행한다.
 *
 * @param projectDir - 프로젝트 루트 디렉토리 (기본: 현재 디렉토리)
 */
export async function initHarness(projectDir?: string): Promise<void> {
  const root = path.resolve(projectDir ?? process.cwd());

  if (!await fs.pathExists(root) || !(await fs.stat(root)).isDirectory()) {
    p.log.error(`디렉토리가 존재하지 않습니다: ${root}`);
    return;
  }

  p.intro('agent-harness init');

  // 1. 프로젝트 자동 감지
  const spinner = p.spinner();
  spinner.start('프로젝트 스캔 중...');
  const detected = await detectProject(root);
  spinner.stop('프로젝트 스캔 완료');

  p.log.info([
    `  languages:  ${detected.languages.length > 0 ? detected.languages.join(', ') : 'unknown'}`,
    `  stacks:     ${detected.stacks.length > 0 ? detected.stacks.join(', ') : 'none'}`,
    `  package:    ${detected.packageManager}`,
    `  linters:    ${detected.linters.length > 0 ? detected.linters.join(', ') : 'none'}`,
    `  test:       ${detected.testRunner}`,
    `  arch:       ${detected.architecture}`,
  ].join('\n'));

  // 2. 에이전트 선택
  const agent = await p.select({
    message: 'AI 에이전트를 선택하세요',
    options: AGENTS.map((a) => ({ value: a.value, label: a.label })),
  });
  if (p.isCancel(agent)) { p.outro('취소됨'); return; }

  // 3. Git 플랫폼 & 이슈 트래커 선택
  const detectedPlatform = detectGitPlatform(root);
  const gitPlatform = await p.select({
    message: 'Git 플랫폼을 선택하세요',
    initialValue: detectedPlatform,
    options: GIT_PLATFORMS.map((g) => ({ value: g.value, label: g.label })),
  });
  if (p.isCancel(gitPlatform)) { p.outro('취소됨'); return; }

  const issueTracker = await p.select({
    message: '이슈 트래커를 선택하세요',
    options: ISSUE_TRACKERS.map((t) => ({ value: t.value, label: t.label })),
  });
  if (p.isCancel(issueTracker)) { p.outro('취소됨'); return; }

  // 4. 감지 결과 확인
  const confirm = await p.confirm({
    message: `${detected.stacks.join(', ') || 'unknown'} / ${detected.languages.join(', ')} — 맞습니까?`,
    initialValue: true,
  });
  if (p.isCancel(confirm) || !confirm) { p.outro('취소됨'); return; }

  // 5. harness.config.json 생성 (기존 config가 있으면 사용자 커스터마이징 보존 + adapters 병합)
  spinner.start('harness.config.json 생성 중...');
  const existingConfigPath = path.join(root, 'harness.config.json');
  const existingConfig = await fs.pathExists(existingConfigPath)
    ? await readJsonSafe<Partial<HarnessConfig>>(existingConfigPath)
    : null;
  const existingAdapters: string[] = existingConfig?.agent?.adapters ?? [];

  const archForbiddenImports: Record<string, Record<string, string[]>> = {
    fsd: { shared: ['features', 'pages', 'app'], entities: ['features', 'pages', 'app'], features: ['widgets', 'pages', 'app'] },
    clean: { domain: ['infrastructure', 'presentation'], application: ['infrastructure', 'presentation'] },
    layered: { repository: ['controller', 'route'], service: ['controller', 'route'] },
  };

  const defaultAllowedScopes = detected.isMonorepo
    ? ['apps/**/*', 'packages/**/*', 'tests/**/*', 'docs/**/*']
    : ['src/**/*', 'tests/**/*', 'docs/**/*'];
  const defaultStandards: HarnessConfig['rules']['codingStandards'] = [
    { id: 'no-hardcoded-secrets', description: '시크릿/크리덴셜을 코드에 하드코딩하지 않는다', severity: 'error' },
    { id: 'no-console-log', description: 'console.log를 디버깅 용도로 남기지 않는다', severity: 'error' },
    { id: 'no-commented-code', description: '주석 처리된 코드 블록을 커밋하지 않는다', severity: 'error' },
  ];

  const config: HarnessConfig = {
    project: {
      name: existingConfig?.project?.name ?? detected.name,
      framework: existingConfig?.project?.framework ?? (detected.stacks[0] ?? 'unknown'),
      packageManager: existingConfig?.project?.packageManager ?? detected.packageManager,
      language: existingConfig?.project?.language ?? detected.language,
    },
    architecture: {
      style: existingConfig?.architecture?.style ?? detected.architecture,
      enforceIndexGen: existingConfig?.architecture?.enforceIndexGen ?? true,
      forbiddenImports: existingConfig?.architecture?.forbiddenImports ?? (archForbiddenImports[detected.architecture] ?? {}),
    },
    development: {
      linter: existingConfig?.development?.linter ?? (detected.linters[0] ?? 'none'),
      formatter: existingConfig?.development?.formatter ?? (detected.linters.includes('biome') ? 'biome' : detected.linters.includes('eslint') ? 'prettier' : 'none'),
      styling: existingConfig?.development?.styling ?? '',
    },
    testing: {
      runner: existingConfig?.testing?.runner ?? detected.testRunner,
      minCoverage: existingConfig?.testing?.minCoverage ?? { statements: 80, branches: 75, functions: 80, lines: 80 },
      requireTestFileWithImplementation: existingConfig?.testing?.requireTestFileWithImplementation ?? false,
    },
    agent: {
      persona: existingConfig?.agent?.persona ?? 'senior-developer',
      allowedScopes: existingConfig?.agent?.allowedScopes ?? defaultAllowedScopes,
      adapters: [...new Set([...existingAdapters, agent as string])],
    },
    rules: {
      fileNaming: existingConfig?.rules?.fileNaming ?? {
        components: 'PascalCase',
        hooks: 'camelCase',
        utils: 'camelCase',
        services: 'camelCase',
        models: 'camelCase',
        testSuffix: '.test',
      },
      codingStandards: existingConfig?.rules?.codingStandards ?? defaultStandards,
    },
  };

  await fs.writeJson(path.join(root, 'harness.config.json'), config, { spaces: 2 });
  spinner.stop('harness.config.json 생성 완료');

  // 6. adapter로 에이전트 설정 파일 생성
  spinner.start('에이전트 설정 파일 생성 중...');
  const stackDirs = [...new Set(detected.stacks.flatMap((s) => getStackRuleDirs(s as StackValue)))];
  const stackRules = await loadStackRules(TEMPLATES_DIR, stackDirs);
  const stackRulesByDir = await loadStackRulesByDir(TEMPLATES_DIR, stackDirs);

  const adapter = getAdapter(agent as AgentType);
  const output = await adapter.generate(root, config, stackRules, stackRulesByDir);

  let fileCount = 0;
  for (const file of output.files) {
    const dest = path.join(root, file.path);
    await fs.ensureDir(path.dirname(dest));
    await fs.writeFile(dest, file.content);
    if (file.executable) await fs.chmod(dest, 0o755);
    fileCount++;
  }
  spinner.stop(`에이전트 설정 파일 ${fileCount}개 생성 완료`);

  // 7. hooks 복사
  spinner.start('Harness hooks 세팅 중...');
  const hookCount = await setupHarnessHooks(root, agent as string);
  spinner.stop(`Hooks ${hookCount}개 세팅 완료`);

  // 8. skills 복사 + 플레이스홀더 치환
  spinner.start('Skills 복사 중...');
  const skillsSrc = path.join(TEMPLATES_DIR, 'skills');
  const skillsDest = getSkillsTargetDir(root, agent as string);

  // common은 하위 폴더를 skills/ 바로 아래로 플랫하게 복사
  const commonSrc = path.join(skillsSrc, 'common');
  if (await fs.pathExists(commonSrc)) {
    const commonEntries = await fs.readdir(commonSrc, { withFileTypes: true });
    for (const entry of commonEntries) {
      if (entry.isDirectory()) {
        await fs.copy(path.join(commonSrc, entry.name), path.join(skillsDest, entry.name), { overwrite: false });
      }
    }
  }

  // workflow는 하위 폴더를 skills/ 바로 아래로 플랫하게 복사
  const wfSrc = path.join(skillsSrc, 'workflow');
  if (await fs.pathExists(wfSrc)) {
    const wfEntries = await fs.readdir(wfSrc, { withFileTypes: true });
    for (const entry of wfEntries) {
      if (entry.isDirectory()) {
        await fs.copy(path.join(wfSrc, entry.name), path.join(skillsDest, entry.name), { overwrite: false });
      }
    }
  }

  // blockchain이면 blockchain skills도
  const categories = new Set(detected.stacks.map((s) => getStackCategory(s as StackValue)));
  if (categories.has('blockchain')) {
    const bcSrc = path.join(skillsSrc, 'blockchain');
    if (await fs.pathExists(bcSrc)) {
      await fs.copy(bcSrc, skillsDest, { overwrite: false });
    }
  }

  // skills / rules 내 {{...}} 플레이스홀더 치환
  const primaryStack = (detected.stacks[0] ?? 'react-vite') as StackValue;
  await replaceSkillPlaceholders(root, {
    projectName: detected.name,
    agent: agent as AgentValue,
    issueTracker: issueTracker as IssueTrackerValue,
    gitPlatform: gitPlatform as GitPlatformValue,
    repoStructure: detected.isMonorepo ? 'monorepo' : 'polyrepo',
    stack: primaryStack,
    stacks: detected.stacks.length > 0
      ? detected.stacks.map((s) => ({ stack: s as StackValue }))
      : undefined,
    language: detected.languages[0] ?? 'typescript',
    packageManager: detected.packageManager,
    linter: detected.linters[0] === 'biome' ? 'biome' : detected.linters[0] ?? 'none',
    architecture: detected.architecture,
    graphify: false,
    docker: false,
    autoInstall: false,
  });
  spinner.stop('Skills 복사 완료');

  // 9. .env.example에 하네스 변수 추가 (Jira / Git 플랫폼)
  const envExamplePath = path.join(root, '.env.example');
  const existing = await fs.pathExists(envExamplePath) ? await fs.readFile(envExamplePath, 'utf-8') : '';
  const appendLines: string[] = [];

  if (issueTracker === 'jira' && !existing.includes('JIRA_BASE_URL')) {
    appendLines.push('', '# ─── Jira ───', 'JIRA_BASE_URL=https://your-domain.atlassian.net', 'JIRA_USER_EMAIL=', 'JIRA_API_TOKEN=');
  }
  if (gitPlatform === 'gitlab' && !existing.includes('GITLAB_URL')) {
    appendLines.push('', '# ─── GitLab ───', '# glab CLI 사용 시: glab auth login 으로 인증', '# API 직접 호출 시: Personal Access Token (api scope)', 'GITLAB_URL=https://gitlab.example.com', 'GITLAB_TOKEN=', '# git remote에서 자동 감지됨. 감지 실패 시 직접 입력 (예: group/project-name)', 'GITLAB_PROJECT_ID=');
  } else if (gitPlatform === 'github' && !existing.includes('GITHUB_TOKEN')) {
    appendLines.push('', '# ─── GitHub ───', '# gh CLI 사용 시: gh auth login 으로 인증 (토큰 불필요)', '# GITHUB_TOKEN=');
  }

  if (appendLines.length > 0) {
    await fs.appendFile(envExamplePath, appendLines.join('\n') + '\n');
    p.log.success(`${pc.green('✓')} .env.example에 하네스 변수 추가`);
  }

  // 10. 결과 요약
  p.log.success(`${pc.green('✓')} harness.config.json`);
  p.log.success(`${pc.green('✓')} 에이전트 설정 (${adapter.name}) — ${fileCount}개 파일`);
  if (hookCount > 0) p.log.success(`${pc.green('✓')} Hooks — ${hookCount}개`);
  p.log.success(`${pc.green('✓')} Skills`);

  if (output.skipped.length > 0) {
    for (const s of output.skipped) {
      p.log.warn(`⚠️ ${s}`);
    }
  }

  p.outro('하네스 세팅 완료!');
}
