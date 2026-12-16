#!/usr/bin/env bash
# harness: scaffold-guard — nudges AI to use scaffolder for new files
set -euo pipefail
command -v jq &>/dev/null || exit 0
# 에이전트 환경변수 통합 — Claude/Gemini/Codex/Cursor 호환
PROJECT_DIR="${CLAUDE_PROJECT_DIR:-${GEMINI_PROJECT_DIR:-${CODEX_PROJECT_DIR:-${CURSOR_PROJECT_DIR:-$PWD}}}}"

_log() { mkdir -p "$PROJECT_DIR/.harness"; printf "[%s] scaffold-guard: %s\n" "$(TZ=Asia/Seoul date +%H:%M:%S)" "$1" >> "$PROJECT_DIR/.harness/harness.log"; }
_metric() {
  mkdir -p "$PROJECT_DIR/.harness"
  jq -nc \
    --arg ts "$(TZ=Asia/Seoul date +%Y-%m-%dT%H:%M:%S+09:00)" \
    --arg event "$1" \
    --arg file "$2" \
    '{"ts":$ts,"hook":"scaffold-guard","event":$event,"file":$file}' >> "$PROJECT_DIR/.harness/metrics.jsonl"
}
_has_path_traversal() {
  case "$1" in
    ..|../*|*/../*|*/..) return 0 ;;
    *) return 1 ;;
  esac
}
_to_kebab() {
  printf '%s' "$1" | awk '{
    s = $0; out = ""
    for (i = 1; i <= length(s); i++) {
      c = substr(s, i, 1)
      prev = i > 1 ? substr(s, i - 1, 1) : ""
      if (c ~ /[A-Z]/ && i > 1 && prev ~ /[a-z0-9]/) out = out "-" tolower(c)
      else if (c == "_") out = out "-"
      else out = out tolower(c)
    }
    print out
  }'
}
_to_camel() {
  printf '%s' "$1" | awk '{
    s = $0; out = ""; up = 0
    for (i = 1; i <= length(s); i++) {
      c = substr(s, i, 1)
      if (c == "-" || c == "_") { up = 1; continue }
      if (length(out) == 0) out = out tolower(c)
      else if (up) { out = out toupper(c); up = 0 }
      else out = out c
    }
    print out
  }'
}
_to_pascal() {
  printf '%s' "$1" | awk '{
    s = $0; out = ""; up = 1
    for (i = 1; i <= length(s); i++) {
      c = substr(s, i, 1)
      if (c == "-" || c == "_") { up = 1; continue }
      if (up) { out = out toupper(c); up = 0 }
      else out = out c
    }
    print out
  }'
}

INPUT=$(cat)
TOOL_NAME=$(printf '%s' "$INPUT" | jq -r '.tool_name // empty' 2>/dev/null || true)
FILE_PATHS=$(printf '%s' "$INPUT" | jq -r '
  def patch_paths:
    [scan("\\*\\*\\* (?:Add|Update|Delete) File: ([^\\n]+)") | .[0]];
  (.tool_input.file_path // .tool_input.path) as $single |
  if ($single | type) == "string" and ($single | length) > 0 then [$single]
  else ((.tool_input.patch // .tool_input.input // .tool_input) | if type == "string" then patch_paths else [] end)
  end | .[]
' 2>/dev/null || true)

case "$TOOL_NAME" in
  Write|write_file|apply_patch) ;;
  *) exit 0 ;;
esac

if [ -z "$FILE_PATHS" ]; then
  exit 0
fi

CONFIG="$PROJECT_DIR/harness.config.json"
if [ ! -f "$CONFIG" ]; then
  exit 0
fi

while IFS= read -r FILE_PATH; do
  [ -z "$FILE_PATH" ] && continue

  # 상대 경로 변환 + 절대 경로 계산
  if [[ "$FILE_PATH" == /* ]]; then
    ABS_PATH="$FILE_PATH"
    REL_PATH="${FILE_PATH#${PROJECT_DIR%/}/}"
  else
    REL_PATH="$FILE_PATH"
    while [[ "$REL_PATH" == ./* ]]; do REL_PATH="${REL_PATH#./}"; done
    ABS_PATH="$PROJECT_DIR/$REL_PATH"
  fi
  while [[ "$REL_PATH" == ./* ]]; do REL_PATH="${REL_PATH#./}"; done

  # 기존 파일 수정은 통과
  if [ -f "$ABS_PATH" ]; then
    continue
  fi

  # path traversal은 scope-guard에서 차단
  if _has_path_traversal "$REL_PATH"; then
    continue
  fi

  # 아키텍처 — 문자열이면 그대로, 맵(모노레포)이면 파일 경로에서 앱 디렉토리명으로 안전 조회
  APP_DIR=$(printf '%s' "$REL_PATH" | sed -n 's|^apps/\([^/]*\)/.*|\1|p')
  if [ -n "$APP_DIR" ]; then
    ARCH=$(jq -r --arg app "$APP_DIR" '
      if (.architecture.style | type) == "object" then (.architecture.style[$app] // "flat")
      elif (.architecture.style | type) == "string" then .architecture.style
      else "flat" end
    ' "$CONFIG" 2>/dev/null || echo "flat")
    CHECK_PATH="${REL_PATH#apps/${APP_DIR}/}"
  else
    ARCH=$(jq -r '
      if (.architecture.style | type) == "string" then .architecture.style
      else "flat" end
    ' "$CONFIG" 2>/dev/null || echo "flat")
    CHECK_PATH="$REL_PATH"
  fi

  # 공통 scaffoldable 디렉토리 (모든 아키텍처)
  SUGGESTION=""
  case "$CHECK_PATH" in
    src/components/*|src/*/components/*) SUGGESTION="component" ;;
    src/hooks/*|src/*/hooks/*)           SUGGESTION="hook" ;;
    src/utils/*|src/*/utils/*)           SUGGESTION="util" ;;
    src/services/*|src/*/services/*)     SUGGESTION="service" ;;
    src/models/*|src/*/models/*)         SUGGESTION="model" ;;
  esac

  # FSD 전용 디렉토리
  if [ -z "$SUGGESTION" ] && [ "$ARCH" = "fsd" ]; then
    case "$CHECK_PATH" in
      src/features/*/ui/*)    SUGGESTION="component" ;;
      src/features/*/model/*) SUGGESTION="model" ;;
      src/features/*/api/*)   SUGGESTION="service" ;;
      src/widgets/*)          SUGGESTION="component" ;;
      src/shared/ui/*)        SUGGESTION="component" ;;
      src/shared/lib/*)       SUGGESTION="util" ;;
      src/shared/api/*)       SUGGESTION="service" ;;
      src/entities/*)         SUGGESTION="model" ;;
    esac
  fi

  # Clean 전용 디렉토리
  if [ -z "$SUGGESTION" ] && [ "$ARCH" = "clean" ]; then
    case "$CHECK_PATH" in
      src/presentation/*) SUGGESTION="component" ;;
      src/application/*)  SUGGESTION="service" ;;
      src/domain/*)       SUGGESTION="model" ;;
      src/infrastructure/*) SUGGESTION="service" ;;
    esac
  fi

  if [ -n "$SUGGESTION" ]; then
    FILENAME=$(basename "$REL_PATH" | sed 's/\.[^.]*$//')
    _log "BLOCK (scaffold): $REL_PATH → /generate $SUGGESTION $FILENAME"
    _metric "block" "$REL_PATH"
    echo "harness: Instead of creating '$REL_PATH' manually, use the scaffolder:" >&2
    echo "  /generate $SUGGESTION $FILENAME" >&2
    echo "This ensures correct directory structure, naming conventions, and barrel exports." >&2
    exit 2
  fi

  # ── fileNaming 검증 — 새 파일의 이름이 config 규칙에 맞는지 확인 ──
  # 언어/프레임워크 규약으로 강제되는 파일명 패턴은 스킵
  case "$(basename "$REL_PATH")" in
    *_test.go|*_test.rs)   continue ;; # Go/Rust 테스트
    test_*.py|conftest.py) continue ;; # Python 테스트
    mod.rs|lib.rs|main.rs) continue ;; # Rust 필수 파일
    *.module.css|*.module.scss) continue ;; # CSS Module
    __init__.py)           continue ;; # Python 패키지
    index.*|page.*|layout.*|route.*|loading.*|error.*|not-found.*|middleware.*) continue ;; # 프레임워크 엔트리/라우트
    README.*|CLAUDE.md|GEMINI.md|AGENTS.md|SKILL.md|Dockerfile|Makefile) continue ;; # 표준 문서/빌드 파일
  esac
  FILENAME=$(basename "$REL_PATH" | sed 's/\.[^.]*$//')
  EXT=$(basename "$REL_PATH" | grep -o '\.[^.]*$' || true)

  # fileNaming 규칙 조회 — 모노레포: apps/<app> 기준, 폴리레포: convention 필드
  NAMING_RULE=""
  if [ -n "$APP_DIR" ]; then
    NAMING_RULE=$(jq -r --arg app "$APP_DIR" '
      if (.rules.fileNaming | type) == "object" and (.rules.fileNaming[$app] | type) == "string"
      then .rules.fileNaming[$app]
      else empty end
    ' "$CONFIG" 2>/dev/null || true)
  fi
  if [ -z "$NAMING_RULE" ]; then
    NAMING_RULE=$(jq -r '
      if (.rules.fileNaming | type) == "object" and (.rules.fileNaming.convention | type) == "string"
      then .rules.fileNaming.convention
      else empty end
    ' "$CONFIG" 2>/dev/null || true)
  fi

  if [ -n "$NAMING_RULE" ]; then
    IS_VALID="yes"
    SUGGESTED=""

    case "$NAMING_RULE" in
      kebab-case)
        # kebab-case: 소문자 + 하이픈만 허용 (예: password-input)
        if printf '%s' "$FILENAME" | grep -qE '[A-Z]|_'; then
          IS_VALID="no"
          SUGGESTED=$(_to_kebab "$FILENAME")
        fi
        ;;
      camelCase)
        # camelCase: 첫 글자 소문자 + 하이픈/언더스코어 없음 (예: passwordInput)
        if printf '%s' "$FILENAME" | grep -qE '^[A-Z]|[-_]'; then
          IS_VALID="no"
          SUGGESTED=$(_to_camel "$FILENAME")
        fi
        ;;
      PascalCase)
        # PascalCase: 첫 글자 대문자 + 하이픈/언더스코어 없음 (예: PasswordInput)
        if printf '%s' "$FILENAME" | grep -qE '^[a-z]|[-_]'; then
          IS_VALID="no"
          SUGGESTED=$(_to_pascal "$FILENAME")
        fi
        ;;
    esac

    if [ "$IS_VALID" = "no" ] && [ -n "$SUGGESTED" ]; then
      _log "BLOCK (naming): $FILENAME → $SUGGESTED ($NAMING_RULE)"
      _metric "block" "$REL_PATH"
      echo "harness: 파일명 '$FILENAME$EXT'이 naming 규칙($NAMING_RULE)에 맞지 않습니다." >&2
      echo "  → '$SUGGESTED$EXT'로 변경하세요." >&2
      exit 2
    fi
  fi

  _log "ALLOW: $REL_PATH"
done <<< "$FILE_PATHS"

exit 0
