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

  it('GitHub 플랫폼과 Jira 동적 transition 조회 커맨드를 치환한다', async () => {
    await fs.ensureDir(path.join(tmpDir, '.claude/skills/done'));
    await fs.ensureDir(path.join(tmpDir, '.claude/skills/lint'));
    await fs.writeFile(path.join(tmpDir, '.claude/skills/done/SKILL.md'), '{{PR_CREATE_COMMAND}}\n{{ISSUE_DONE_COMMAND}}');
    await fs.writeFile(path.join(tmpDir, '.claude/skills/lint/SKILL.md'), '{{LINT_COMMAND}}\n{{TYPECHECK_COMMAND}}');

    await replaceSkillPlaceholders(tmpDir, {
      projectName: 'gh-go',
      agent: 'claude',
      gitPlatform: 'github',
      issueTracker: 'jira',
      repoStructure: 'polyrepo',
      stack: 'go-gin',
      graphify: false,
      docker: false,
      autoInstall: false,
    });

    const doneSkill = await fs.readFile(path.join(tmpDir, '.claude/skills/done/SKILL.md'), 'utf-8');
    const lintSkill = await fs.readFile(path.join(tmpDir, '.claude/skills/lint/SKILL.md'), 'utf-8');
    expect(doneSkill).toContain('gh pr create');
    expect(doneSkill).toContain('/transitions');
    expect(doneSkill).not.toContain('"id":"31"');
    expect(lintSkill).toContain('golangci-lint run');
    expect(lintSkill).toContain('go vet ./...');
  });
});
