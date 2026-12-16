#!/usr/bin/env bash
# harness: session-init — injects project context on session start
set -euo pipefail
command -v jq &>/dev/null || exit 0
# 에이전트 환경변수 통합 — Claude/Gemini/Codex/Cursor 호환
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-${GEMINI_PROJECT_DIR:-${CODEX_PROJECT_DIR:-${CURSOR_PROJECT_DIR:-$PWD}}}}"

CONFIG="$PROJECT_DIR/harness.config.json"

if [ ! -f "$CONFIG" ]; then
  exit 0
fi

# .env 안전 로드 — source 대신 KEY=VALUE 파싱으로 임의 명령 실행 방지
_load_env_safe() {
  local env_file="$1"
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    # 선행 공백 제거
    line="${line#"${line%%[![:space:]]*}"}"
    [ -z "$line" ] && continue
    [[ "$line" == \#* ]] && continue
    # optional 'export ' 접두사 제거
    if [[ "$line" == export[[:space:]]* ]]; then
      line="${line#export}"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "$line" != *=* ]] && continue
    key="${line%%=*}"
    val="${line#*=}"
    # 키 공백 제거 및 유효한 식별자 검증
    key="${key%"${key##*[![:space:]]}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    # 값 앞뒤 공백 및 일치하는 따옴표 제거
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ ${#val} -ge 2 ]]; then
      if [[ "${val:0:1}" == '"' && "${val: -1}" == '"' ]]; then
        val="${val:1:${#val}-2}"
      elif [[ "${val:0:1}" == "'" && "${val: -1}" == "'" ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi
    export "$key=$val"
  done < "$env_file"
}

if [ -f "$PROJECT_DIR/.env" ]; then
  _load_env_safe "$PROJECT_DIR/.env"
fi

echo "=== Agent Harness Active ==="
echo ""

# Project summary
FRAMEWORK=$(jq -r 'if (.project.framework | type) == "object" then (.project.framework | to_entries | map("\(.key): \(.value)") | join(", ")) else (.project.framework // "unknown") end' "$CONFIG" 2>/dev/null || echo "unknown")
LANGUAGE=$(jq -r '.project.language // "unknown"' "$CONFIG" 2>/dev/null || echo "unknown")
ARCH=$(jq -r 'if (.architecture.style | type) == "object" then (.architecture.style | to_entries | map("\(.key): \(.value)") | join(", ")) else (.architecture.style // "modular") end' "$CONFIG" 2>/dev/null || echo "modular")
RUNNER=$(jq -r 'if (.testing.runner | type) == "object" then (.testing.runner | to_entries | map("\(.key): \(.value)") | join(", ")) else (.testing.runner // "unknown") end' "$CONFIG" 2>/dev/null || echo "unknown")
PERSONA=$(jq -r '.agent.persona // "senior-developer"' "$CONFIG" 2>/dev/null || echo "senior-developer")

echo "Project: $(jq -r '.project.name // "unknown"' "$CONFIG" 2>/dev/null || echo "unknown")"
echo "Stack: $FRAMEWORK / $LANGUAGE / $ARCH"
echo "Test runner: $RUNNER | Persona: $PERSONA"
echo ""

# Allowed scopes
SCOPES=$(jq -r '(.agent.allowedScopes // []) | join(", ")' "$CONFIG" 2>/dev/null || true)
echo "Allowed scopes: $SCOPES"

# 메트릭 요약 (최근 7일) — WEEK_AGO 이후 라인만 필터
METRICS_FILE="$PROJECT_DIR/.harness/metrics.jsonl"
if [ -f "$METRICS_FILE" ] && [ -s "$METRICS_FILE" ]; then
  WEEK_AGO=$(date -v-7d +%Y-%m-%d 2>/dev/null || date -d '7 days ago' +%Y-%m-%d 2>/dev/null || echo "")
  if [ -n "$WEEK_AGO" ]; then
    RECENT=$(awk -v cutoff="$WEEK_AGO" -F'"ts":"' '{split($2,a,"\""); if(a[1]>=cutoff) print}' "$METRICS_FILE")
    if [ -n "$RECENT" ]; then
      BLOCKS=$(printf '%s' "$RECENT" | grep -c '"event":"block"' 2>/dev/null || true)
      ERRORS=$(printf '%s' "$RECENT" | grep -c '"event":"error"' 2>/dev/null || true)
      CLEANS=$(printf '%s' "$RECENT" | grep -c '"event":"clean"' 2>/dev/null || true)
      BLOCKS=${BLOCKS:-0}; ERRORS=${ERRORS:-0}; CLEANS=${CLEANS:-0}
      TOTAL=$((ERRORS + CLEANS))
      if [ "$TOTAL" -gt 0 ]; then
        FP_PCT=$((CLEANS * 100 / TOTAL))
        echo ""
        echo "📊 차단: ${BLOCKS}회 | first-pass: ${FP_PCT}% | 에러감지: ${ERRORS}회 (최근 7일)"
      fi
    fi
  fi
fi

# Forbidden imports
IMPORTS=$(jq -r '(.architecture.forbiddenImports // {}) | to_entries[]? | "  \(.key) → cannot import from \(.value | join(", "))"' "$CONFIG" 2>/dev/null || true)
if [ -n "$IMPORTS" ]; then
  echo ""
  echo "Import restrictions:"
  echo "$IMPORTS"
fi

# Domain glossary (루트 domain-glossary.json 또는 docs/features/*/glossary.json)
GLOSSARY="$PROJECT_DIR/domain-glossary.json"
if [ ! -f "$GLOSSARY" ] && [ -d "$PROJECT_DIR/docs/features" ]; then
  for g in "$PROJECT_DIR"/docs/features/*/glossary.json; do
    [ -f "$g" ] && GLOSSARY="$g" && break
  done
fi
if [ -f "$GLOSSARY" ]; then
  TERM_COUNT=$(jq '.terms | length' "$GLOSSARY" 2>/dev/null || echo 0)
  TERMS=$(jq -r '(.terms // {}) | keys | join(", ")' "$GLOSSARY" 2>/dev/null || true)
  echo ""
  echo "Domain glossary ($TERM_COUNT terms): $TERMS"
fi

# GitLab 프로젝트 감지 — git remote → fallback .env
GITLAB_PROJECT=""
if [ -n "${GITLAB_URL:-}" ]; then
  REMOTE_URL=$(git -C "$PROJECT_DIR" remote get-url origin 2>/dev/null || true)
  if [ -n "$REMOTE_URL" ]; then
    _R="${REMOTE_URL%.git}"
    case "$_R" in
      *://*) _NS="${_R#*://}"; GITLAB_PROJECT="${_NS#*/}" ;;
      *:*)   GITLAB_PROJECT="${_R##*:}" ;;
    esac
  fi
  if [ -z "$GITLAB_PROJECT" ] && [ -n "${GITLAB_PROJECT_ID:-}" ]; then
    GITLAB_PROJECT="$GITLAB_PROJECT_ID"
  fi
  if [ -n "$GITLAB_PROJECT" ]; then
    echo ""
    echo "GitLab: $GITLAB_URL/$GITLAB_PROJECT"
  fi
fi

# SDLC Pipeline status
echo ""
echo "=== SDLC Pipeline ==="
echo "=== 이슈 기반 ==="
echo "/start <이슈번호> → 이슈 조회 → Figma 분석 → 구현 → /done"
echo "/done              → 품질 게이트 → 커밋 → MR 생성"
echo ""
echo "=== 기획부터 ==="
echo "/plan → /analyze → /design → /generate → /done"
echo ""
echo "=== 개별 스킬 ==="
echo "/fetch-issue  /branch  /figma  /lint  /test  /commit  /create-mr"
echo ""

# SDLC 상태 — docs/features/ 기반
FEATURES_DIR="$PROJECT_DIR/docs/features"
FEATURE_COUNT=0; PLAN_COUNT=0; DESIGN_COUNT=0
if [ -d "$FEATURES_DIR" ]; then
  for fd in "$FEATURES_DIR"/*/; do
    [ -d "$fd" ] || continue
    FEATURE_COUNT=$((FEATURE_COUNT + 1))
    [ -f "${fd}plan.json" ] && PLAN_COUNT=$((PLAN_COUNT + 1))
    [ -f "${fd}design.md" ] && DESIGN_COUNT=$((DESIGN_COUNT + 1))
  done
fi

_code_to_config_rule() {
  local code="$1"
  case "$code" in
    TS2322) echo '{"id":"strict-return-type","description":"함수 반환 타입을 반드시 명시한다","severity":"warning"}' ;;
    TS7006) echo '{"id":"no-implicit-any","description":"파라미터에 타입을 반드시 명시한다","severity":"warning"}' ;;
    TS2345) echo '{"id":"strict-arg-type","description":"함수 호출 시 인자 타입을 확인한다","severity":"warning"}' ;;
    TS2339) echo '{"id":"strict-property-access","description":"존재하지 않는 속성 접근을 금지한다","severity":"warning"}' ;;
    TS2532) echo '{"id":"strict-null-check","description":"null/undefined 가능성을 반드시 처리한다","severity":"warning"}' ;;
    TS6133) echo '{"id":"no-unused-vars","description":"미사용 변수를 선언하지 않는다","severity":"warning"}' ;;
    SWC-115) echo '{"id":"no-tx-origin","description":"tx.origin 대신 msg.sender를 사용한다","severity":"error"}' ;;
    SWC-103) echo '{"id":"fixed-pragma","description":"Solidity pragma 버전을 고정한다","severity":"error"}' ;;
    *)
      local sev="warning"
      case "$code" in SWC-*) sev="error" ;; esac
      jq -nc --arg id "$code" --arg desc "$code" --arg sev "$sev" \
        '{"id":$id,"description":$desc,"severity":$sev}'
      ;;
  esac
}

# Learnings
LEARNINGS="$PROJECT_DIR/.harness/learnings.json"
if [ -f "$LEARNINGS" ]; then
  LEARN_COUNT=$(jq '.learnings | length' "$LEARNINGS" 2>/dev/null || echo 0)
  if [ "$LEARN_COUNT" -gt 0 ]; then
    echo ""
    echo "=== Learnings ($LEARN_COUNT) ==="
    jq -r '.learnings[-5:][] | "⚠️ \(.rule)"' "$LEARNINGS" 2>/dev/null || true
  fi

  # AutoHarness — 반복 에러 패턴 감지 → 규칙 자동 추가
  if [ "$LEARN_COUNT" -ge 3 ]; then
    EXISTING_RULES=$(jq -r '.rules.codingStandards[]?.id // empty' "$CONFIG" 2>/dev/null || true)
    SUGGESTIONS=""

    FREQ=$(jq -r '.learnings[].mistake // empty' "$LEARNINGS" 2>/dev/null | sort | uniq -c | sort -rn || true)

    while IFS= read -r line; do
      COUNT=$(echo "$line" | awk '{print $1}')
      CODE=$(echo "$line" | awk '{$1=""; print $0}' | sed 's/^ //')
      [ -z "$CODE" ] && continue
      [ "${COUNT:-0}" -lt 3 ] && continue

      RULE_JSON=$(_code_to_config_rule "$CODE")
      [ -z "$RULE_JSON" ] && continue
      RULE_ID=$(printf '%s' "$RULE_JSON" | jq -r '.id')

      if printf '%s\n' "$EXISTING_RULES" | grep -Fxq -- "$RULE_ID" 2>/dev/null; then continue; fi

      TMPFILE=$(mktemp "$CONFIG.XXXXXX")
      jq --argjson rule "$RULE_JSON" '.rules.codingStandards = ((.rules.codingStandards // []) + [$rule])' "$CONFIG" > "$TMPFILE" && mv "$TMPFILE" "$CONFIG"
      EXISTING_RULES="${EXISTING_RULES}
${RULE_ID}"
      SUGGESTIONS="${SUGGESTIONS}\n  🔧 ${CODE} (${COUNT}회) → \"${RULE_ID}\" 자동 추가됨"
    done <<< "$FREQ"

    if [ -n "$SUGGESTIONS" ]; then
      echo ""
      echo "=== AutoHarness ==="
      printf '%b\n' "$SUGGESTIONS"
    fi
  fi
fi

echo ""
if [ "$FEATURE_COUNT" -gt 0 ]; then
  echo "Features: ${FEATURE_COUNT}개 | Plan: ${PLAN_COUNT} | Design: ${DESIGN_COUNT}"
else
  echo "→ /plan <기능명> 으로 시작하세요"
fi

echo ""
exit 0
