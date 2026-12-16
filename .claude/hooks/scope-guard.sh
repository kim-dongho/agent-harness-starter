#!/usr/bin/env bash
# harness: scope-guard — blocks file writes outside allowed scopes
set -euo pipefail
command -v jq &>/dev/null || exit 0
# 에이전트 환경변수 통합 — Claude/Gemini/Codex/Cursor 호환
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-${GEMINI_PROJECT_DIR:-${CODEX_PROJECT_DIR:-${CURSOR_PROJECT_DIR:-$PWD}}}}"

_log() { mkdir -p "$PROJECT_DIR/.harness"; printf "[%s] scope-guard: %s\n" "$(TZ=Asia/Seoul date +%H:%M:%S)" "$1" >> "$PROJECT_DIR/.harness/harness.log"; }
_metric() {
  mkdir -p "$PROJECT_DIR/.harness"
  jq -nc \
    --arg ts "$(TZ=Asia/Seoul date +%Y-%m-%dT%H:%M:%S+09:00)" \
    --arg event "$1" \
    --arg file "$2" \
    '{"ts":$ts,"hook":"scope-guard","event":$event,"file":$file}' >> "$PROJECT_DIR/.harness/metrics.jsonl"
}
_has_path_traversal() {
  case "$1" in
    ..|../*|*/../*|*/..) return 0 ;;
    *) return 1 ;;
  esac
}

INPUT=$(cat)
FILE_PATHS=$(printf '%s' "$INPUT" | jq -r '
  def patch_paths:
    [scan("\\*\\*\\* (?:Add|Update|Delete) File: ([^\\n]+)") | .[0]];
  (.tool_input.file_path // .tool_input.path) as $single |
  if ($single | type) == "string" and ($single | length) > 0 then [$single]
  else ((.tool_input.patch // .tool_input.input // .tool_input) | if type == "string" then patch_paths else [] end)
  end | .[]
' 2>/dev/null || true)

if [ -z "$FILE_PATHS" ]; then
  exit 0
fi

CONFIG="$PROJECT_DIR/harness.config.json"
if [ ! -f "$CONFIG" ]; then
  exit 0
fi

# allowedScopes 읽기 (fallback: src tests)
ALLOWED=$(jq -r '(.agent.allowedScopes // ["src/**/*","tests/**/*"])[]' "$CONFIG" 2>/dev/null || echo "src/**/*")
if [ -z "$ALLOWED" ]; then
  ALLOWED="src/**/*
tests/**/*"
fi
SCOPES=$(jq -r '(.agent.allowedScopes // ["src/**/*","tests/**/*"]) | join(", ")' "$CONFIG" 2>/dev/null || echo "src/**/*")

while IFS= read -r FILE_PATH; do
  [ -z "$FILE_PATH" ] && continue

  # 상대 경로 변환 + path traversal 방어
  if [[ "$FILE_PATH" == /* ]]; then
    REL_PATH="${FILE_PATH#${PROJECT_DIR%/}/}"
  else
    REL_PATH="$FILE_PATH"
  fi
  while [[ "$REL_PATH" == ./* ]]; do REL_PATH="${REL_PATH#./}"; done

  if _has_path_traversal "$REL_PATH"; then
    _log "BLOCK path traversal: $REL_PATH"
    _metric "block" "$REL_PATH"
    echo "harness: path traversal detected in '$REL_PATH'" >&2
    exit 2
  fi

  # 루트 설정 파일은 항상 허용
  case "$REL_PATH" in
    harness.config.json|package.json|package-lock.json|tsconfig.json|.gitignore|.env.example|README.md|.npmrc)
      _log "ALLOW (config): $REL_PATH"
      continue ;;
  esac

  MATCHED="no"
  set -f
  for scope in $ALLOWED; do
    PREFIX="${scope%%/**/*}"
    if [ "$PREFIX" != "$scope" ]; then
      if [[ "$REL_PATH" == "$PREFIX/"* ]]; then
        _log "ALLOW (scope $scope): $REL_PATH"
        MATCHED="yes"
        break
      fi
    else
      if [[ "$REL_PATH" == $scope ]]; then
        _log "ALLOW (scope $scope): $REL_PATH"
        MATCHED="yes"
        break
      fi
    fi
  done
  set +f

  if [ "$MATCHED" != "yes" ]; then
    _log "BLOCK (outside scope): $REL_PATH"
    _metric "block" "$REL_PATH"
    echo "harness: '$REL_PATH' is outside allowed scopes ($SCOPES)" >&2
    exit 2
  fi
done <<< "$FILE_PATHS"

exit 0
