import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';
import { getSkillsTargetDir, replaceSkillPlaceholders } from '../../src/scaffolder/agent-rules.js';

describe('agent-rules skills 경로 및 플레이스홀더 치환', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahs-rules-'));
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('Codex skills 경로가 .codex/skills로 통일된다', () => {
    expect(getSkillsTargetDir(tmpDir, 'codex')).toBe(path.join(tmpDir, '.codex/skills'));
  });

  it('replaceSkillPlaceholders가 .codex/skills, .codex/rules, AGENTS.md를 치환한다', async () => {
    await fs.ensureDir(path.join(tmpDir, '.codex/skills/lint'));
    await fs.ensureDir(path.join(tmpDir, '.codex/rules'));
    await fs.writeFile(path.join(tmpDir, '.codex/skills/lint/SKILL.md'), 'Run {{LINT_COMMAND}} and {{TEST_COMMAND}}');
    await fs.writeFile(path.join(tmpDir, '.codex/rules/stack-react.md'), 'Styling: {{STYLING}}');
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), 'Project: {{PROJECT_NAME}}');

    await replaceSkillPlaceholders(tmpDir, {
      projectName: 'codex-demo',
      agent: 'codex',
      repoStructure: 'polyrepo',
      stack: 'react-vite',
      packageManager: 'pnpm',
      style: 'tailwind',
      graphify: false,
      docker: false,
      autoInstall: false,
    });

    expect(await fs.readFile(path.join(tmpDir, '.codex/skills/lint/SKILL.md'), 'utf-8'))
      .toBe('Run pnpm run lint and pnpm run test');
    expect(await fs.readFile(path.join(tmpDir, '.codex/rules/stack-react.md'), 'utf-8'))
      .toBe('Styling: tailwind');
    expect(await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8'))
      .toBe('Project: codex-demo');
  });
});
