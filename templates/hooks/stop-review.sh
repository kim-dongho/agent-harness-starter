#!/usr/bin/env bash
# harness: stop-review — build + lint + 변경분 테스트 + scope check
set -euo pipefail
command -v jq &>/dev/null || exit 0
# 에이전트 환경변수 통합 — Claude/Gemini/Codex/Cursor 호환
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-${GEMINI_PROJECT_DIR:-${CODEX_PROJECT_DIR:-${CURSOR_PROJECT_DIR:-$PWD}}}}"

CONFIG="$PROJECT_DIR/harness.config.json"
if [ ! -f "$CONFIG" ]; then
  exit 0
fi

# 변경된 파일 수집 (tracked 수정 + untracked 신규 파일 모두 포함)
CHANGED=""
if git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree &>/dev/null; then
  TRACKED=""
  if git -C "$PROJECT_DIR" rev-parse HEAD &>/dev/null; then
    TRACKED=$(git -C "$PROJECT_DIR" diff --name-only HEAD 2>/dev/null || true)
  fi
  UNTRACKED=$(git -C "$PROJECT_DIR" ls-files --others --exclude-standard 2>/dev/null || true)
  CHANGED=$(printf '%s\n%s\n' "$TRACKED" "$UNTRACKED" | sed '/^$/d' | sort -u)
fi

if [ -z "$CHANGED" ]; then
  exit 0
fi

CONTEXT=""
HAS_ERRORS=false

# 1. Build check (TypeScript만, 로컬 tsc만 사용)
LANGUAGE=$(jq -r '.project.language // "typescript"' "$CONFIG" 2>/dev/null || echo "typescript")
if [ "$LANGUAGE" = "typescript" ]; then
  BUILD_RESULT=""
  if [ -x "$PROJECT_DIR/node_modules/.bin/tsc" ]; then
    BUILD_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/tsc" --noEmit --pretty false 2>&1) || true
  elif command -v tsc &>/dev/null; then
    BUILD_RESULT=$(cd "$PROJECT_DIR" && tsc --noEmit --pretty false 2>&1) || true
  fi
  ERROR_COUNT=$(printf '%s\n' "$BUILD_RESULT" | grep -c "error TS" || true)
  if [ "$ERROR_COUNT" -gt 0 ]; then
    ERRORS=$(printf '%s\n' "$BUILD_RESULT" | grep "error TS" | head -5)
    CONTEXT="$CONTEXT\n❌ Build: $ERROR_COUNT type errors\n$ERRORS"
    HAS_ERRORS=true
  fi
fi

# 2. Lint check (로컬 설치된 린터만 실행)
LINTER=$(jq -r '.development.linter // "none"' "$CONFIG" 2>/dev/null || echo "none")
LINT_RESULT=""
LINT_TARGET=""
for candidate in src apps packages; do
  [ -d "$PROJECT_DIR/$candidate" ] && LINT_TARGET="$LINT_TARGET $candidate"
done
LINT_TARGET="${LINT_TARGET# }"
if [ -n "$LINT_TARGET" ]; then
  case "$LINTER" in
    biome)  [ -x "$PROJECT_DIR/node_modules/.bin/biome" ] && LINT_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/biome" check $LINT_TARGET 2>&1) || true ;;
    eslint) [ -x "$PROJECT_DIR/node_modules/.bin/eslint" ] && LINT_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/eslint" $LINT_TARGET --no-error-on-unmatched-pattern 2>&1) || true ;;
    *)      LINT_RESULT="" ;;
  esac
fi

if [ -n "$LINT_RESULT" ] && printf '%s\n' "$LINT_RESULT" | grep -qiE "(^|[[:space:]])error([[:space:]:]|$)|[1-9][0-9]* error|✖|×"; then
  LINT_SUMMARY=$(printf '%s\n' "$LINT_RESULT" | grep -iE "(^|[[:space:]])error([[:space:]:]|$)|[1-9][0-9]* error|✖|×" | head -3)
  CONTEXT="$CONTEXT\n⚠️ Lint errors:\n$LINT_SUMMARY"
  HAS_ERRORS=true
fi

# 3. 변경분 테스트 — runner 화이트리스트 + 로컬 바이너리 우선
RUNNER=$(jq -r 'if (.testing.runner | type) == "string" then .testing.runner else "none" end' "$CONFIG" 2>/dev/null || echo "none")
TEST_RESULT=""
case "$RUNNER" in
  vitest)
    if [ -x "$PROJECT_DIR/node_modules/.bin/vitest" ]; then
      TEST_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/vitest" run --changed HEAD 2>&1) || true
    fi ;;
  jest)
    if [ -x "$PROJECT_DIR/node_modules/.bin/jest" ]; then
      TEST_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/jest" --changedSince=HEAD 2>&1) || true
    fi ;;
  mocha)
    if [ -x "$PROJECT_DIR/node_modules/.bin/mocha" ]; then
      TEST_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/mocha" 2>&1) || true
    fi ;;
  playwright)
    if [ -x "$PROJECT_DIR/node_modules/.bin/playwright" ]; then
      TEST_RESULT=$(cd "$PROJECT_DIR" && "$PROJECT_DIR/node_modules/.bin/playwright" test 2>&1) || true
    fi ;;
  *)
    TEST_RESULT="" ;;
esac

if [ -n "$TEST_RESULT" ] && printf '%s\n' "$TEST_RESULT" | grep -qE "(^|[[:space:]])FAIL([[:space:]]|$)|[1-9][0-9]* failed|✗|×"; then
  FAILED=$(printf '%s\n' "$TEST_RESULT" | grep -E "(^|[[:space:]])FAIL([[:space:]]|$)|[1-9][0-9]* failed|✗|×" | head -5)
  CONTEXT="$CONTEXT\n❌ Tests failed:\n$FAILED"
  HAS_ERRORS=true
fi

# 4. Scope check
set -f
ALLOWED=$(jq -r '(.agent.allowedScopes // ["src/**/*","tests/**/*"])[]' "$CONFIG" 2>/dev/null || echo "src/**/*")
ALWAYS_ALLOW="harness.config.json package.json package-lock.json tsconfig.json .gitignore .env.example README.md .npmrc"
VIOLATIONS=""
while IFS= read -r file; do
  [ -z "$file" ] && continue
  SKIP=false
  for allow in $ALWAYS_ALLOW; do
    if [ "$file" = "$allow" ]; then SKIP=true; break; fi
  done
  if [ "$SKIP" = true ]; then continue; fi

  MATCHED=false
  for scope in $ALLOWED; do
    PREFIX="${scope%%/**/*}"
    if [ "$PREFIX" != "$scope" ]; then
      if [[ "$file" == "$PREFIX/"* ]]; then MATCHED=true; break; fi
    else
      if [[ "$file" == $scope ]]; then MATCHED=true; break; fi
    fi
  done
  if [ "$MATCHED" = false ]; then
    VIOLATIONS="$VIOLATIONS\n  $file"
  fi
done <<< "$CHANGED"
set +f

if [ -n "$VIOLATIONS" ]; then
  CONTEXT="$CONTEXT\n⚠️ Scope violations:$VIOLATIONS"
  HAS_ERRORS=true
fi

# 5. 테스트 파일 존재 여부 체크 (requireTestFileWithImplementation이 true일 때)
REQUIRE_TEST=$(jq -r '.testing.requireTestFileWithImplementation // false' "$CONFIG" 2>/dev/null || echo "false")
if [ "$REQUIRE_TEST" = "true" ]; then
  TEST_SUFFIX=$(jq -r '.rules.fileNaming.testSuffix // ".test"' "$CONFIG" 2>/dev/null || echo ".test")
  MISSING_TESTS=""
  while IFS= read -r file; do
    [ -z "$file" ] && continue
    case "$file" in
      *"${TEST_SUFFIX}"*|tests/*|__tests__/*) continue ;;
      *.config.*|*/index.*|*.json|*.md|*.sh|*.yml|*.yaml|*.toml|*.css|*.scss) continue ;;
      */page.*|*/layout.*|*/loading.*|*/error.*|*/not-found.*) continue ;;
      */components/*|*/ui/*) continue ;;
      */dto/*|*/dtos/*|*/types/*|*/interfaces/*) continue ;;
      */scripts/*) continue ;;
    esac
    case "$file" in
      *.ts|*.tsx|*.js|*.jsx) ;;
      *) continue ;;
    esac
    BASE=$(printf '%s' "$file" | sed "s/\.[^.]*$/${TEST_SUFFIX}&/")
    MIRROR_BASE="tests/${BASE#src/}"
    if [ ! -f "$PROJECT_DIR/$BASE" ] && [ ! -f "$PROJECT_DIR/$MIRROR_BASE" ]; then
      MISSING_TESTS="$MISSING_TESTS\n  $file → $BASE"
    fi
  done <<< "$CHANGED"

  if [ -n "$MISSING_TESTS" ]; then
    CONTEXT="$CONTEXT\n⚠️ 테스트 파일 누락:$MISSING_TESTS"
    HAS_ERRORS=true
  fi
fi

# 6. 에러 있으면 errors.log에 축적
if [ "$HAS_ERRORS" = true ]; then
  mkdir -p "$PROJECT_DIR/.harness"
  printf -- "--- %s ---\n%b\n\n" "$(TZ=Asia/Seoul date +%Y-%m-%dT%H:%M:%S+09:00)" "$CONTEXT" >> "$PROJECT_DIR/.harness/errors.log"
fi

if [ -n "$CONTEXT" ]; then
  printf "=== Harness Review ===%b\n" "$CONTEXT"
fi

exit 0
