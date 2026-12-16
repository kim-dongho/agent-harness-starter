import { describe, it, expect } from 'vitest';
import { validateProjectName } from '../../src/scaffolder/utils.js';
import { scaffold } from '../../src/scaffolder/index.js';
import type { UserChoices } from '../../src/prompts/types.js';

describe('프로젝트명 검증 및 경로/명령 주입 방어', () => {
  it('정상 프로젝트 이름은 통과한다', () => {
    expect(validateProjectName('my-app')).toBeUndefined();
    expect(validateProjectName('app_123')).toBeUndefined();
    expect(validateProjectName('0abc')).toBeUndefined();
  });

  it('경로 탐색, 선행 하이픈, 셸 메타문자를 차단한다', () => {
    expect(validateProjectName('')).toBeDefined();
    expect(validateProjectName('../evil')).toBeDefined();
    expect(validateProjectName('/etc/passwd')).toBeDefined();
    expect(validateProjectName('--flag')).toBeDefined();
    expect(validateProjectName('app; touch pwned')).toBeDefined();
    expect(validateProjectName('foo/bar')).toBeDefined();
  });

  it('scaffold()는 유효하지 않은 projectName을 즉시 거부한다', async () => {
    const badChoices: UserChoices = {
      projectName: '../escape-dir',
      agent: 'claude',
      repoStructure: 'polyrepo',
      stack: 'node-express',
      graphify: false,
      docker: false,
      autoInstall: false,
    };
    await expect(scaffold(badChoices, { silent: true })).rejects.toThrow('잘못된 프로젝트 이름');
  });
});
