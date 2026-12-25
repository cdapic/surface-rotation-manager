#!/usr/bin/env bash
# 安装/卸载受限 Polkit 规则：只允许本地活动会话用户对 iio-sensor-proxy.service 执行 restart。
set -uo pipefail

RULE_DIR=/etc/polkit-1/rules.d
RULE_FILE="$RULE_DIR/50-surface-rotation-manager.rules"

usage() {
    cat <<'EOF'
用法: sudo ./scripts/install-privileged.sh [--check|--uninstall]
  （无参数）   安装受限 Polkit 规则（需要 root）
  --check      检查安装状态（只读，无需 root）
  --uninstall  移除受限 Polkit 规则（需要 root）
EOF
}

require_root() {
    if [ "$(id -u)" -ne 0 ]; then
        echo "需要 root：请用 sudo 运行 $0" >&2
        exit 1
    fi
}

install_rule() {
    require_root
    install -d -m 0755 "$RULE_DIR" || exit 1
    cat > "$RULE_FILE" <<'RULE' || exit 1
// 仅允许本地活动会话用户重启 iio-sensor-proxy.service（Surface Rotation Manager 唯一提权动作）。
// 由 scripts/install-privileged.sh 安装；--uninstall 移除。
polkit.addRule(function(action, subject) {
    if (action.id !== 'org.freedesktop.systemd1.manage-units')
        return;
    if (action.lookup('unit') !== 'iio-sensor-proxy.service')
        return;
    if (action.lookup('verb') !== 'restart')
        return;
    if (subject.local && subject.active)
        return polkit.Result.YES;
});
RULE
    chmod 0644 "$RULE_FILE" || exit 1
    echo "已安装: $RULE_FILE"
    echo "polkitd 自动重读 rules.d，无需重启服务。"
    echo "验证: busctl call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager RestartUnit ss iio-sensor-proxy.service replace"
}

uninstall_rule() {
    require_root
    rm -f "$RULE_FILE" || exit 1
    echo "已移除: $RULE_FILE"
}

check_rule() {
    if [ -f "$RULE_FILE" ]; then
        echo "已安装: $RULE_FILE"
        grep -c 'org.freedesktop.systemd1.manage-units' "$RULE_FILE" >/dev/null 2>&1 \
            && echo "内容: 已限定 iio-sensor-proxy.service 的 restart" \
            || echo "内容: 未匹配预期规则（建议重新安装）"
    else
        echo "未安装: $RULE_FILE"
    fi
}

case "${1:-install}" in
    install)
        install_rule
        ;;
    --uninstall)
        uninstall_rule
        ;;
    --check)
        check_rule
        ;;
    -h|--help)
        usage
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac
