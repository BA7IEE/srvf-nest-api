#!/usr/bin/env bash
# 推送前一键自检：权限清单摘要 → 权限说明绑定 → 验收索引 → 类型检查 → 格式检查。
# 任一步失败即停；不替代受影响模块的定向测试，冷 lint 与 E2E 仍由 GitHub CI 执行。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CURRENT_STEP="初始化"
on_error() {
  printf '\n✗ 推送前自检失败：%s\n' "$CURRENT_STEP" >&2
}
trap on_error ERR

step() {
  CURRENT_STEP="$1"
  printf '\n==> %s\n' "$1"
}

step "1/7 权限清单摘要（pnpm docs:authz && pnpm docs:authz:check）"
pnpm docs:authz
pnpm docs:authz:check

step "2/7 权限说明 ↔ 管辖面绑定"
pnpm exec tsx scripts/check-permission-surface-binding.ts

step "3/7 验收索引核对（activity-business-overhaul-acceptance.spec.ts）"
pnpm test --runInBand --runTestsByPath \
  src/modules/activities/activity-business-overhaul-acceptance.spec.ts

step "4/7 类型检查（pnpm typecheck）"
pnpm typecheck

step "5/7 Prettier 格式检查"
pnpm exec prettier --check "src/**/*.ts" "test/**/*.ts" "prisma/**/*.ts"

step "6/7 ESLint（本次改动 TS；全仓冷 lint 交 CI）"
if git rev-parse --verify --quiet origin/main >/dev/null; then
  ESLINT_BASE="$(git merge-base origin/main HEAD 2>/dev/null || git rev-parse HEAD)"
else
  ESLINT_BASE="$(git rev-parse HEAD)"
fi
CHANGED_TS=()
while IFS= read -r file; do
  case "$file" in
    src/*.ts | test/*.ts | prisma/*.ts) CHANGED_TS+=("$file") ;;
  esac
done < <(
  {
    git diff --name-only --diff-filter=ACMR "$ESLINT_BASE"
    git ls-files --others --exclude-standard
  } | sort -u
)
if [ "${#CHANGED_TS[@]}" -gt 0 ]; then
  pnpm exec eslint --max-warnings 0 "${CHANGED_TS[@]}"
else
  printf '未发现本次改动或新增的 TS 文件，跳过 ESLint（全仓冷 lint 由 GitHub CI 执行）\n'
fi

step "7/7 git diff 空白/冲突标记检查（git diff --check）"
git diff --check
git diff --cached --check

printf '\n✓ 推送前自检全部通过\n'
