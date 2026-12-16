import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';
import { generateHarnessConfig } from '../../src/generators/harness-config.js';

describe('generateHarnessConfig', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahs-config-'));
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('gemini/codex를 generic이 아닌 고유 어댑터명으로 저장한다', async () => {
    const geminiDir = path.join(tmpDir, 'gemini-proj');
    const codexDir = path.join(tmpDir, 'codex-proj');
    await fs.ensureDir(geminiDir);
    await fs.ensureDir(codexDir);

    await generateHarnessConfig(geminiDir, {
      projectName: 'gemini-proj',
      agent: 'gemini',
      repoStructure: 'polyrepo',
      stack: 'react-vite',
      graphify: false,
      docker: false,
      autoInstall: false,
    });
    await generateHarnessConfig(codexDir, {
      projectName: 'codex-proj',
      agent: 'codex',
      repoStructure: 'polyrepo',
      stack: 'react-vite',
      graphify: false,
      docker: false,
      autoInstall: false,
    });

    const geminiCfg = await fs.readJson(path.join(geminiDir, 'harness.config.json'));
    const codexCfg = await fs.readJson(path.join(codexDir, 'harness.config.json'));
    expect(geminiCfg.agent.adapters).toEqual(['gemini']);
    expect(codexCfg.agent.adapters).toEqual(['codex']);
  });

  it('모노레포 스택별 framework/style/runner/fileNaming 맵을 생성한다', async () => {
    await generateHarnessConfig(tmpDir, {
      projectName: 'mono-app',
      agent: 'claude',
      repoStructure: 'monorepo',
      stack: 'nextjs-app',
      stacks: [
        { stack: 'nextjs-app', architecture: 'fsd' },
        { stack: 'go-gin', architecture: 'clean' },
      ],
      namingConvention: 'kebab-case',
      graphify: false,
      docker: false,
      autoInstall: false,
    });

    const cfg = await fs.readJson(path.join(tmpDir, 'harness.config.json'));
    expect(cfg.project.framework).toEqual({ web: 'nextjs', api: 'gin' });
    expect(cfg.architecture.style).toEqual({ web: 'fsd', api: 'clean' });
    expect(cfg.testing.runner).toEqual({ web: 'vitest', api: 'go test' });
    expect(cfg.rules.fileNaming).toEqual({ web: 'kebab-case', api: 'snake_case' });
  });
});
