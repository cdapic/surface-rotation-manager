#!/usr/bin/env bash
# 元数据 JSON 与 JS 模块语法检查
set -uo pipefail
cd "$(dirname "$0")/.."

fail=0

python3 - <<'PY' || fail=1
import json, sys
data = json.load(open('metadata.json'))
required = ('uuid', 'name', 'description', 'shell-version', 'settings-schema')
missing = [k for k in required if k not in data]
if missing:
    sys.exit(f'metadata.json 缺少字段: {missing}')
if data['uuid'] != 'surface-rotation-manager@local':
    sys.exit(f"uuid 不匹配: {data['uuid']}")
expected_schema = 'org.gnome.shell.extensions.surface-rotation-manager'
if data['settings-schema'] != expected_schema:
    sys.exit(f"settings-schema 不匹配: {data['settings-schema']}")
PY

if ! glib-compile-schemas --strict --dry-run schemas; then
  echo "FAIL glib-compile-schemas --strict --dry-run schemas" >&2
  fail=1
fi

while IFS= read -r -d '' f; do
  if ! node --input-type=module --check < "$f"; then
    echo "FAIL $f" >&2
    fail=1
  fi
done < <(find . -path ./.git -prune -o -name '*.js' -print0)

for f in scripts/*.sh; do
  if ! bash -n "$f"; then
    echo "FAIL bash -n $f" >&2
    fail=1
  fi
done

if ! gjs -m tests/healthModel.test.js; then
  echo "FAIL tests/healthModel.test.js" >&2
  fail=1
fi

if ! gjs -m tests/recovery.test.js; then
    echo "FAIL tests/recovery.test.js" >&2
    fail=1
fi

if ! gjs -m tests/privileged.test.js; then
    echo "FAIL tests/privileged.test.js" >&2
    fail=1
fi

if ! gjs -m tests/touchpadProbe.test.js; then
    echo "FAIL tests/touchpadProbe.test.js" >&2
    fail=1
fi

if ! gjs -m tests/rotationController.test.js; then
    echo "FAIL tests/rotationController.test.js" >&2
    fail=1
fi

if [ "$fail" -eq 0 ]; then
    echo "OK: metadata.json + GSettings schema + JS 语法 + shell 语法 + 健康模型/恢复/提权/触摸板探测/路线 B 测试通过"
fi
exit "$fail"
