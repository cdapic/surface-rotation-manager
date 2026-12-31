#!/usr/bin/env bash
# 安装/检查/移除 HID-BPF 修复（KI-1）：屏蔽 Type Cover (045e:09b5) 触摸板报告描述符中 Report 7/16 的
# 3 个 mode-set usage（0x60、0x57、0x58），阻止 hid-multitouch 的 mt_set_modes() 经 ep0 发 SET_REPORT 卡住
# （linux-surface#2382）。Input Mode (0x52) 有意保留：hid-multitouch 需要该特征 usage 才能进入多点触控模式。
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/hid-bpf/0090-Surface-TypeCover-Touchpad.bpf.c"
OBJ_NAME="0090-Surface-TypeCover-Touchpad.bpf.o"
RULE_NAME="99-hid-bpf-0090-Surface-TypeCover-Touchpad.rules"
INSTALL_DIR=/etc/udev-hid-bpf
RULE_FILE="/etc/udev/rules.d/$RULE_NAME"
DEPS=(udev-hid-bpf clang bpftool libbpf-devel)
HID_GLOB="/sys/bus/hid/devices/0003:045E:09B5.*"

usage() {
    cat <<'EOF'
用法: sudo ./scripts/install-hid-bpf.sh [--check|--uninstall]
  （无参数）   安装依赖、编译并附加 HID-BPF 修复（需要 root）
  --check      查看安装与附加状态（只读）
  --uninstall  移除已安装的修复（需要 root，重启后完全解除）
EOF
}

require_root() {
    if [ "$(id -u)" -ne 0 ]; then
        echo "需要 root：请用 sudo 运行 $0" >&2
        exit 1
    fi
}

# 确认报告描述符与 BPF 程序的固定偏移匹配；未连接 Type Cover 时跳过（接入后在 udev 附加时由 probe() 校验）
# 同一 Type Cover 有 4 个 HID 接口（键盘/消费控制/系统控制/触摸板），只有触摸板接口的报告描述符是 614 字节。
check_descriptor() {
    local rd size found=0 mismatch=0 matched_path=""
    for rd in $HID_GLOB/report_descriptor; do
        [ -f "$rd" ] || continue
        found=1
        size=$(wc -c < "$rd")
        [ "$size" -eq 614 ] || continue
        if python3 - "$rd" <<'PY'
import sys
data = open(sys.argv[1], 'rb').read()
if len(data) != 614:
    sys.exit(1)
want = {530: 0x60, 578: 0x52, 597: 0x57, 599: 0x58}
bad = {i: hex(data[i]) for i, v in want.items() if data[i] != v}
if bad:
    print(f"报告描述符字节不匹配（{sys.argv[1]}）: {bad}", file=sys.stderr)
    sys.exit(1)
PY
        then
            matched_path="$rd"
        else
            mismatch=1
        fi
    done
    if [ -n "$matched_path" ]; then
        echo "报告描述符校验通过：614 字节，偏移 530/578/597/599 = 0x60/0x52/0x57/0x58（$(basename "$(dirname "$matched_path")")）"
        return 0
    fi
    if [ "$mismatch" -eq 1 ]; then
        echo "中止：614 字节触摸板接口的报告描述符与 BPF 程序不匹配，未做任何改动。" >&2
        return 1
    fi
    if [ "$found" -eq 1 ]; then
        echo "中止：已连接 Type Cover 但未找到 614 字节触摸板接口（hid-multitouch 未绑定？），未做任何改动。" >&2
        return 1
    fi
    echo "提示：当前未连接 Type Cover；安装照常进行，接入时自动附加。"
    return 0
}

install_fix() {
    require_root
    check_descriptor || exit 1

    local missing=() p
    for p in "${DEPS[@]}"; do
        rpm -q "$p" >/dev/null 2>&1 || missing+=("$p")
    done
    if [ "${#missing[@]}" -gt 0 ]; then
        echo "安装依赖: ${missing[*]}"
        dnf install -y "${missing[@]}" || { echo "依赖安装失败" >&2; exit 1; }
    fi
    for p in udev-hid-bpf clang bpftool; do
        command -v "$p" >/dev/null 2>&1 || { echo "缺少命令: $p" >&2; exit 1; }
    done

    local work
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    bpftool btf dump file /sys/kernel/btf/vmlinux format c > "$work/vmlinux.h" || { echo "生成 vmlinux.h 失败" >&2; exit 1; }
    clang -O2 -g -target bpf -I"$work" -Wno-missing-declarations -c "$SRC" -o "$work/$OBJ_NAME" || { echo "编译 BPF 程序失败" >&2; exit 1; }
    udev-hid-bpf install --force "$work/$OBJ_NAME" || { echo "udev-hid-bpf install 失败" >&2; exit 1; }
    rm -rf "$work"
    trap - EXIT

    local d triggered=0
    for d in $HID_GLOB; do
        [ -d "$d" ] || continue
        udevadm trigger --action=add "$d" || true
        triggered=1
    done
    udevadm settle || true
    sleep 1
    if ls /sys/fs/bpf/hid/ 2>/dev/null | grep -q '045E_09B5'; then
        echo "已附加: $(ls /sys/fs/bpf/hid/ | grep '045E_09B5' | tr '\n' ' ')"
    elif [ "$triggered" -eq 1 ]; then
        echo "警告：Type Cover 在位但 BPF 程序未附加（查看 journalctl -b -g hid-bpf / -g udev-hid-bpf）。" >&2
        exit 1
    else
        echo "未连接 Type Cover：接入后由 udev 自动附加。"
    fi
    echo "提示：热插拔会自动重新附加；建议之后做一次挂起/唤醒复验。"
}

check_fix() {
    echo "包: $(rpm -q udev-hid-bpf 2>&1 | head -1)"
    if [ -f "$INSTALL_DIR/$OBJ_NAME" ]; then
        echo "程序: $(ls -l "$INSTALL_DIR/$OBJ_NAME")"
    else
        echo "程序: 未安装 ($INSTALL_DIR/$OBJ_NAME)"
    fi
    if [ -f "$RULE_FILE" ]; then
        echo "规则: $(ls -l "$RULE_FILE")"
    else
        echo "规则: 未安装 ($RULE_FILE)"
    fi
    echo "描述符修正:"
    python3 - <<'PY'
import glob
want = {530: 0x60, 578: 0x52, 597: 0x57, 599: 0x58}
applied = {530: 0x00, 578: 0x52, 597: 0x00, 599: 0x00}
found = False
for p in sorted(glob.glob('/sys/bus/hid/devices/0003:045E:09B5.*/report_descriptor')):
    try:
        d = open(p, 'rb').read()
    except OSError:
        continue
    if len(d) != 614:
        continue
    found = True
    vals = {i: d[i] for i in (530, 578, 597, 599)}
    detail = ' '.join(f'{i}={hex(v)}' for i, v in vals.items())
    if vals == applied:
        state = '已生效'
    elif vals == want:
        state = '未生效（原始描述符）'
    elif vals[578] == 0x00:
        state = '退化（578=0x00，Input Mode 被屏蔽，仅单指）'
    else:
        state = f'未知（{detail}）'
    print(f"  {p.split('/')[-2]}: {state}")
if not found:
    print('  （未找到 614 字节触摸板接口）')
PY
    echo -n "已附加（sysfs）: "
    if ls /sys/fs/bpf/hid/ >/dev/null 2>&1; then
        ls /sys/fs/bpf/hid/ | grep '045E_09B5' || echo "（无）"
    else
        echo "（需 root 查看 /sys/fs/bpf/hid；用 sudo $0 --check）"
    fi
}

uninstall_fix() {
    require_root
    local d
    for d in $HID_GLOB; do
        [ -d "$d" ] || continue
        udev-hid-bpf remove "$d" >/dev/null 2>&1 || true
    done
    rm -fv "$INSTALL_DIR/$OBJ_NAME" "$RULE_FILE" || true
    udevadm control --reload || true
    echo "已移除；重启后彻底解除。"
}

case "${1:-install}" in
    install)
        install_fix
        ;;
    --uninstall)
        uninstall_fix
        ;;
    --check)
        check_fix
        ;;
    -h|--help)
        usage
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac
