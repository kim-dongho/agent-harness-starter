# Changelog

All notable changes to this project will be documented in this file.

## [0.2.0](https://github.com/kim-dongho/agent-harness-starter/compare/v0.1.0...v0.2.0) (2026-12-16)

### Features

- **workflow**: GitHub PR / GitHub Issues (`gh` CLI) 지원 추가 및 Git 플랫폼 선택(GitHub / GitLab) 지원
- **workflow**: Jira 상태 변경 시 하드코딩된 transition ID 제거, 동적 transition 조회 적용
- **cli**: `metrics --json` 출력 옵션 및 `--days` 유효성 검증 추가, CLI 버전 `package.json` 동적 로드
- **ci**: GitHub Actions CI(`.github/workflows/ci.yml`), Release Please(`.github/workflows/release.yml`), MIT `LICENSE` 추가

### Bug Fixes

- **security**: CLI 프로젝트명 엄격 검증 및 `execFile()` 전환으로 command injection / path traversal 차단
- **security**: `session-init.sh`의 `source .env` 제거 후 안전한 `KEY=VALUE` 파서 적용
- **hooks**: Codex 멀티파일 `apply_patch` 전체 파일 검증, Gemini `write_file` `scaffold-guard` 지원, macOS BSD `sed`/`grep` 호환 수정
- **hooks**: AutoHarness 반복 학습·규칙 자동 추가 복구, `PostToolUse`/`AfterTool` 공식 `hookSpecificOutput` 스키마 적용
- **hooks**: 에이전트별 훅 패리티(`learnings-recorder`, Gemini `AfterAgent`, Codex `SessionStart`/`Stop`) 및 `stop-review.sh` untracked 신규 파일·`playwright test`·`tests/` 미러 경로 수정
- **init**: 확인 프롬프트 `No` 취소 처리, 재실행 시 기존 `harness.config.json` 커스터마이징 보존, 스킬/규칙 `{{...}}` 플레이스홀더 치환, `bun.lock`·`build.gradle.kts`·`uv.lock`·React Router v7 감지 추가
- **adapters**: `toAdapter()`의 `gemini`/`codex` 매핑 수정, 모노레포 `[object Object]` 출력 수정, Codex skills 경로 `.codex/skills` 통일
- **generators**: Docker Vite nginx 포트(`:80`)·Node JS 실행·Rust `-perm /111`·Gradle `*-plain.jar` 제외·`.dockerignore` lockfile 보존, Vitest React/Node 의존성 분리 및 `jsdom` 추가, Anchor Pubkey·Sui Move `assert!`·Django 안전 기본값 수정

### Refactoring

- **adapters,hooks**: 미사용 에이전트 5개(`cursor`, `windsurf`, `cline`, `copilot`, `aider`) 제거 — 3개 에이전트(`claude`, `gemini`, `codex`)로 단순화
- **stacks,templates**: 미사용 스택 15개 및 관련 룰·프롬프트·생성기 제거 — 20개 지원 스택으로 정리
- **cli,generators**: 중복 헬퍼(`getAppName`, `getStackLabel`) 통합 및 `metrics` 집계 로직 분리

## [0.1.0](https://github.com/kim-dongho/agent-harness-starter/releases/tag/v0.1.0) (2026-12-16)

### Features

- Initial public release of `agent-harness-starter`
