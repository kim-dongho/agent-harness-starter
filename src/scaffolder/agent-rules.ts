/**
 * Step 2 — AI 에이전트 룰 세팅 (Adapter 패턴)
 *
 * harness.config.json → 어댑터가 에이전트별 포맷으로 변환한다.
 * 단일 config에서 7개 에이전트 설정을 동적 생성한다.
 */
import path from 'node:path';
import fs from 'fs-extra';
import { getStackRuleDirs, getStackCategory, type AgentValue } from '../constants.js';
import { TEMPLATES_DIR } from './utils.js';
import { getAdapter, type AgentType } from '../engines/adapters/index.js';
import { loadStackRules, loadStackRulesByDir } from '../engines/adapters/loaders.js';
import type { HarnessConfig } from '../engines/adapters/types.js';
import type { UserChoices } from '../prompts/types.js';

/**
 * AI 에이전트 룰 파일을 프로젝트에 세팅한다.
 *
 * 1. harness.config.json 읽기
 * 2. 스택별 rules 로드
 * 3. 어댑터로 에이전트 설정 파일 동적 생성
 * 4. skills 복사 (SKILL.md 공통 포맷)
 * 5. skills 내 플레이스홀더 치환
 *
 * @param projectDir - 프로젝트 루트 디렉토리 절대 경로
 * @param choices - 사용자 선택 결과
 * @returns 생성된 총 파일 수
 */
export async function setupAgentRules(projectDir: string, choices: UserChoices): Promise<number> {
  let fileCount = 0;

  // 1. harness.config.json 읽기
  const configPath = path.join(projectDir, 'harness.config.json');
  if (!(await fs.pathExists(configPath))) return 0;
  const config: HarnessConfig = await fs.readJson(configPath);

  // 2. 스택별 rules 로드
  const stacksToProcess = choices.stacks
    ? choices.stacks.map((s) => s.stack)
    : [choices.stack];
  const stackDirs = [...new Set(stacksToProcess.flatMap((s) => getStackRuleDirs(s as any)))];
  const stackRules = await loadStackRules(TEMPLATES_DIR, stackDirs);
  const stackRulesByDir = await loadStackRulesByDir(TEMPLATES_DIR, stackDirs);

  // 3. 어댑터로 에이전트 설정 파일 동적 생성
  const adapter = getAdapter(choices.agent as AgentType);
  const output = await adapter.generate(projectDir, config, stackRules, stackRulesByDir);

  for (const file of output.files) {
    const dest = path.join(projectDir, file.path);
    await fs.ensureDir(path.dirname(dest));
    await fs.writeFile(dest, file.content);
    if (file.executable) await fs.chmod(dest, 0o755);
    fileCount++;
  }

  // 4. skills 복사 (Aider 제외 — SKILL.md 미지원)
  if (adapter.supportsSkills) {
    fileCount += await copySkills(projectDir, stacksToProcess, choices.agent);
  }

  // 5. skills 내 플레이스홀더 치환
  await replaceSkillPlaceholders(projectDir, choices);

  return fileCount;
}

// ─── Skills 복사 (SKILL.md 오픈 스탠다드) ───

async function copySkills(projectDir: string, stacks: string[], agent: AgentValue): Promise<number> {
  const skillsSrc = path.join(TEMPLATES_DIR, 'skills');
  const skillsDest = getSkillsTargetDir(projectDir, agent);
  if (!(await fs.pathExists(skillsSrc))) return 0;

  let fileCount = 0;

  // common은 하위 폴더를 skills/ 바로 아래로 플랫하게 복사
  const commonSrc = path.join(skillsSrc, 'common');
  if (await fs.pathExists(commonSrc)) {
    const commonEntries = await fs.readdir(commonSrc, { withFileTypes: true });
    for (const entry of commonEntries) {
      if (entry.isDirectory()) {
        await fs.copy(path.join(commonSrc, entry.name), path.join(skillsDest, entry.name), { overwrite: false });
        fileCount += await countFiles(path.join(commonSrc, entry.name));
      }
    }
  }

  // 스택 카테고리별 skills 복사
  const categories = new Set(stacks.map((s) => getStackCategory(s as any)));

  if (categories.has('blockchain')) {
    const bcSrc = path.join(skillsSrc, 'blockchain');
    if (await fs.pathExists(bcSrc)) {
      await fs.copy(bcSrc, skillsDest, { overwrite: false });
      fileCount += await countFiles(bcSrc);
    }
  }

  // workflow skills는 항상 복사 — workflow/ 하위를 skills/ 바로 아래로 플랫하게 복사
  const wfSrc = path.join(skillsSrc, 'workflow');
  if (await fs.pathExists(wfSrc)) {
    const wfEntries = await fs.readdir(wfSrc, { withFileTypes: true });
    for (const entry of wfEntries) {
      if (entry.isDirectory()) {
        await fs.copy(path.join(wfSrc, entry.name), path.join(skillsDest, entry.name), { overwrite: false });
        fileCount += await countFiles(path.join(wfSrc, entry.name));
      }
    }
  }

  return fileCount;
}

async function countFiles(dir: string): Promise<number> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) count += await countFiles(path.join(dir, entry.name));
    else count++;
  }
  return count;
}

export function getSkillsTargetDir(projectDir: string, agent: AgentValue | string): string {
  const map: Record<string, string> = {
    claude: '.claude/skills',
    cursor: '.cursor/skills',
    windsurf: '.windsurf/skills',
    cline: '.cline/skills',
    copilot: '.github/skills',
    gemini: '.gemini/skills',
    codex: '.codex/skills',
  };
  return path.join(projectDir, map[agent] ?? '.agents/skills');
}

// ─── 플레이스홀더 치환 (skills/rules 전용) ───

export async function replaceSkillPlaceholders(projectDir: string, choices: UserChoices): Promise<void> {
  const commands = getStackCommands(choices);
  const wf = getWorkflowCommands(choices);

  const replacements: Record<string, string> = {
    '{{PROJECT_NAME}}': choices.projectName,
    '{{STACK}}': choices.stack,
    '{{BUILD_COMMAND}}': commands.build,
    '{{TEST_COMMAND}}': commands.test,
    '{{LINT_COMMAND}}': commands.lint,
    '{{TYPECHECK_COMMAND}}': commands.typecheck,
    '{{ISSUE_FETCH_COMMAND}}': wf.issueFetch,
    '{{ISSUE_STATUS_COMMAND}}': wf.issueStatus,
    '{{ISSUE_DONE_COMMAND}}': wf.issueDone,
    '{{PR_CREATE_COMMAND}}': wf.prCreate,
    '{{BASE_BRANCH}}': wf.baseBranch,
    '{{STYLING}}': choices.style ?? choices.stacks?.find((s) => getStackCategory(s.stack) === 'frontend')?.style ?? 'CSS Module',
  };

  // skills + rules 디렉토리 내 모든 md 파일 치환
  const skillDirs = [
    '.claude/skills', '.cursor/skills', '.windsurf/skills', '.cline/skills', '.github/skills', '.gemini/skills', '.codex/skills', '.agents/skills',
    '.claude/rules', '.cursor/rules', '.windsurf/rules', '.cline/rules', '.github/rules', '.gemini/rules', '.codex/rules',
  ];
  for (const dir of skillDirs) {
    const fullDir = path.join(projectDir, dir);
    if (await fs.pathExists(fullDir)) {
      await replaceInDirRecursive(fullDir, replacements);
    }
  }

  // 루트 파일 (CONVENTIONS.md, GEMINI.md, AGENTS.md 등) 치환
  for (const file of ['CONVENTIONS.md', 'GEMINI.md', 'AGENTS.md']) {
    const filePath = path.join(projectDir, file);
    if (await fs.pathExists(filePath)) {
      await replaceInFile(filePath, replacements);
    }
  }
}

async function replaceInDirRecursive(dir: string, replacements: Record<string, string>): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) await replaceInDirRecursive(fullPath, replacements);
    else if (/\.(md|mdc|yml|yaml|json|toml|txt)$/.test(entry.name)) await replaceInFile(fullPath, replacements);
  }
}

async function replaceInFile(filePath: string, replacements: Record<string, string>): Promise<void> {
  let content = await fs.readFile(filePath, 'utf-8');
  let changed = false;
  for (const [placeholder, value] of Object.entries(replacements)) {
    if (content.includes(placeholder)) {
      content = content.replaceAll(placeholder, value);
      changed = true;
    }
  }
  if (changed) await fs.writeFile(filePath, content);
}

// ─── 커맨드 매핑 (기존 유지) ───

function getStackCommands(choices: UserChoices): { build: string; test: string; lint: string; typecheck: string } {
  const pm = choices.packageManager ?? 'npm';
  const category = getStackCategory(choices.stack);
  const linter = choices.linter;
  const isTs = choices.language !== 'javascript';

  switch (category) {
    case 'frontend':
    case 'node-backend':
      return {
        build: `${pm} run build`,
        test: `${pm} run test`,
        lint: linter === 'biome' ? 'npx biome check .' : `${pm} run lint`,
        typecheck: isTs ? 'npx tsc --noEmit' : '# JavaScript 프로젝트 — type-check 생략',
      };
    case 'go':
      return { build: 'go build ./...', test: 'go test ./...', lint: 'golangci-lint run', typecheck: 'go vet ./...' };
    case 'python':
      return { build: '-', test: 'pytest', lint: 'ruff check .', typecheck: 'mypy .' };
    case 'java':
      return {
        build: choices.buildTool === 'maven' ? 'mvn package' : 'gradle build',
        test: choices.buildTool === 'maven' ? 'mvn test' : 'gradle test',
        lint: 'checkstyle',
        typecheck: choices.buildTool === 'maven' ? 'mvn compile' : 'gradle compileJava',
      };
    case 'rust':
      return { build: 'cargo build', test: 'cargo test', lint: 'cargo clippy', typecheck: 'cargo check' };
    case 'blockchain':
      if (choices.stack === 'solidity-hardhat') return { build: 'npx hardhat compile', test: 'npx hardhat test', lint: 'npx solhint .', typecheck: 'npx hardhat compile' };
      if (choices.stack === 'solidity-foundry') return { build: 'forge build', test: 'forge test', lint: 'forge fmt --check', typecheck: 'forge build' };
      if (choices.stack === 'solana-anchor') return { build: 'anchor build', test: 'anchor test', lint: 'cargo clippy', typecheck: 'cargo check' };
      if (choices.stack === 'move-sui') return { build: 'sui move build', test: 'sui move test', lint: '-', typecheck: 'sui move build' };
      return { build: '-', test: '-', lint: '-', typecheck: '-' };
    default:
      return {
        build: `${pm} run build`,
        test: `${pm} run test`,
        lint: `${pm} run lint`,
        typecheck: isTs ? 'npx tsc --noEmit' : '# type-check 생략',
      };
  }
}

function getWorkflowCommands(choices: UserChoices) {
  const tracker = choices.issueTracker ?? 'none';
  const platform = choices.gitPlatform ?? 'github';

  const envLoad = 'set -a; [ -f .env ] && . ./.env; set +a; ';
  // Jira Cloud Scoped API Token(ATATT)은 api.atlassian.com/ex/jira/{cloudId} 경로에서만 Basic Auth가 동작함
  const jiraCloudId = `CLOUD_ID=$(curl -s "$JIRA_BASE_URL/_edge/tenant_info" | jq -r .cloudId); `;
  const jiraAuth = '-u "$JIRA_USER_EMAIL:$JIRA_API_TOKEN"';
  const jiraApi = `https://api.atlassian.com/ex/jira/$CLOUD_ID/rest/api/3`;

  const issueFetchMap: Record<string, string> = {
    github: '```bash\ngh issue view <이슈번호> --json title,body,labels,state\n```',
    jira: `\`\`\`bash\n${envLoad}${jiraCloudId}curl -s ${jiraAuth} "${jiraApi}/issue/<이슈번호>" | jq .fields.summary,.fields.description,.fields.issuetype.name\n\`\`\``,
    none: '이슈 트래커가 설정되지 않았다. 사용자에게 작업 내용을 직접 확인한다.',
  };
  const issueStatusMap: Record<string, string> = {
    github: '```bash\ngh issue edit <이슈번호> --add-label "in-progress"\n```',
    jira: `\`\`\`bash\n${envLoad}${jiraCloudId}# 대상 상태명(In Progress / 진행 중)에 해당하는 transition ID를 동적으로 조회\nTRANSITION_ID=$(curl -s ${jiraAuth} "${jiraApi}/issue/<이슈번호>/transitions" | jq -r '.transitions[] | select(.name | test("progress|진행"; "i")) | .id' | head -1)\n[ -n "$TRANSITION_ID" ] && curl -s -X POST ${jiraAuth} "${jiraApi}/issue/<이슈번호>/transitions" -H "Content-Type: application/json" -d "{\\"transition\\":{\\"id\\":\\"$TRANSITION_ID\\"}}"\n\`\`\``,
    none: '생략.',
  };
  const issueDoneMap: Record<string, string> = {
    github: 'PR 본문에 `Closes #<이슈번호>` 포함 또는 `gh issue close <이슈번호>`.',
    jira: `\`\`\`bash\n${envLoad}${jiraCloudId}# 완료 상태명(Done / 완료)에 해당하는 transition ID를 동적으로 조회\nTRANSITION_ID=$(curl -s ${jiraAuth} "${jiraApi}/issue/<이슈번호>/transitions" | jq -r '.transitions[] | select(.name | test("done|완료|close"; "i")) | .id' | head -1)\n[ -n "$TRANSITION_ID" ] && curl -s -X POST ${jiraAuth} "${jiraApi}/issue/<이슈번호>/transitions" -H "Content-Type: application/json" -d "{\\"transition\\":{\\"id\\":\\"$TRANSITION_ID\\"}}"\n\`\`\``,
    none: 'PR/MR 본문에 "Closes #<이슈번호>" 포함.',
  };

  const baseBranch = 'main';
  const prCreate = platform === 'gitlab'
    ? `\`\`\`bash
${envLoad}# GitLab 프로젝트 감지: git remote → fallback GITLAB_PROJECT_ID
_R=$(git remote get-url origin 2>/dev/null); _R=\${_R%.git}
case "$_R" in *://*) _NS=\${_R#*://}; GL_PROJECT=\${_NS#*/} ;; *:*) GL_PROJECT=\${_R##*:} ;; esac
[ -z "$GL_PROJECT" ] && GL_PROJECT="$GITLAB_PROJECT_ID"
GL_ENCODED=\${GL_PROJECT//\\//%2F}
BRANCH=$(git branch --show-current)
PAYLOAD=$(jq -nc --arg sb "$BRANCH" --arg tb "${baseBranch}" --arg t "<제목>" --arg d "<본문>" '{source_branch:$sb,target_branch:$tb,title:$t,description:$d}')
curl -s --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \\
  "$GITLAB_URL/api/v4/projects/$GL_ENCODED/merge_requests" \\
  -X POST -H "Content-Type: application/json" \\
  -d "$PAYLOAD"
\`\`\``
    : `\`\`\`bash
gh pr create --base ${baseBranch} --title "<제목>" --body "<본문>"
\`\`\``;

  return {
    issueFetch: issueFetchMap[tracker] ?? issueFetchMap.none,
    issueStatus: issueStatusMap[tracker] ?? issueStatusMap.none,
    issueDone: issueDoneMap[tracker] ?? issueDoneMap.none,
    prCreate,
    baseBranch,
  };
}
