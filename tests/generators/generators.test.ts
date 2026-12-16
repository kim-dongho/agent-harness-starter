import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';
import { setupDocker } from '../../src/generators/docker.js';
import { setupTestFramework } from '../../src/generators/post-process.js';
import { generateEnvExample } from '../../src/generators/env.js';

describe('generators P1 회귀 테스트', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahs-gen-'));
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('Vite FE docker-compose는 nginx 포트 80으로 매핑하고 .dockerignore가 lockfile을 보존한다', async () => {
    await setupDocker(tmpDir, {
      projectName: 'vite-app',
      agent: 'claude',
      repoStructure: 'polyrepo',
      stack: 'react-vite',
      graphify: false,
      docker: true,
      autoInstall: false,
    });

    const compose = await fs.readFile(path.join(tmpDir, 'docker-compose.yml'), 'utf-8');
    const dockerignore = await fs.readFile(path.join(tmpDir, '.dockerignore'), 'utf-8');
    expect(compose).toContain('"3000:80"');
    expect(dockerignore).not.toContain('package-lock.json');
    expect(dockerignore).not.toContain('pnpm-lock.yaml');
  });

  it('Node JS Dockerfile은 tsx 대신 node src/index.js와 PORT=4000을 사용한다', async () => {
    await setupDocker(tmpDir, {
      projectName: 'node-js',
      agent: 'claude',
      repoStructure: 'polyrepo',
      stack: 'node-express',
      language: 'javascript',
      graphify: false,
      docker: true,
      autoInstall: false,
    });

    const dockerfile = await fs.readFile(path.join(tmpDir, 'Dockerfile'), 'utf-8');
    expect(dockerfile).toContain('ENV PORT=4000');
    expect(dockerfile).toContain('CMD ["node", "src/index.js"]');
    expect(dockerfile).not.toContain('tsx');
  });

  it('Rust Dockerfile은 BusyBox/GNU 호환 -perm /111을 사용한다', async () => {
    await setupDocker(tmpDir, {
      projectName: 'rust-api',
      agent: 'claude',
      repoStructure: 'polyrepo',
      stack: 'rust-axum',
      graphify: false,
      docker: true,
      autoInstall: false,
    });

    const dockerfile = await fs.readFile(path.join(tmpDir, 'Dockerfile'), 'utf-8');
    expect(dockerfile).toContain('-perm /111');
    expect(dockerfile).not.toContain('-perm +111');
  });

  it('setupTestFramework(vitest)는 Node BE에 React testing library를 추가하지 않고 React FE에 jsdom을 추가한다', async () => {
    const nodeDir = path.join(tmpDir, 'node-api');
    const reactDir = path.join(tmpDir, 'react-app');
    await fs.ensureDir(nodeDir);
    await fs.ensureDir(reactDir);
    await fs.writeJson(path.join(nodeDir, 'package.json'), { name: 'node-api' });
    await fs.writeJson(path.join(reactDir, 'package.json'), { name: 'react-app' });

    await setupTestFramework(nodeDir, { stack: 'node-express', testFramework: 'vitest', language: 'typescript' });
    await setupTestFramework(reactDir, { stack: 'react-vite', testFramework: 'vitest', language: 'typescript' });

    const nodePkg = await fs.readJson(path.join(nodeDir, 'package.json'));
    const reactPkg = await fs.readJson(path.join(reactDir, 'package.json'));
    expect(nodePkg.devDependencies['@testing-library/react']).toBeUndefined();
    expect(nodePkg.devDependencies['jsdom']).toBeUndefined();
    expect(reactPkg.devDependencies['@testing-library/react']).toBeDefined();
    expect(reactPkg.devDependencies['jsdom']).toBeDefined();
  });

  it('generateEnvExample은 gitPlatform=github일 때 GitLab 변수를 강제 추가하지 않는다', async () => {
    await generateEnvExample(tmpDir, {
      projectName: 'gh-app',
      agent: 'claude',
      gitPlatform: 'github',
      issueTracker: 'github',
      repoStructure: 'polyrepo',
      stack: 'react-vite',
      graphify: false,
      docker: false,
      autoInstall: false,
    });

    const envExample = await fs.readFile(path.join(tmpDir, '.env.example'), 'utf-8');
    expect(envExample).toContain('GitHub');
    expect(envExample).not.toContain('GITLAB_URL');
  });
});
