// 唯一提权出口：受限 Polkit 规则授权的 systemd D-Bus RestartUnit。
// 单元名与调用参数写死（不接受任何外部输入）；授权范围由 /etc/polkit-1/rules.d/50-surface-rotation-manager.rules
// 限定为：本地活动会话用户对 iio-sensor-proxy.service 的 restart。
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const PROXY_UNIT = 'iio-sensor-proxy.service';
export const POLKIT_RULE_PATH = '/etc/polkit-1/rules.d/50-surface-rotation-manager.rules';
const SYSTEMD_BUS_NAME = 'org.freedesktop.systemd1';
const SYSTEMD_OBJECT_PATH = '/org/freedesktop/systemd1';
const SYSTEMD_IFACE = 'org.freedesktop.systemd1.Manager';
const CALL_TIMEOUT_MS = 8000;

export function classifyRestartError(message) {
    const text = String(message ?? '');
    if (/AccessDenied|Not authorized|not authorized|not allowed|Authentication required|No authentication agent|authorization/i.test(text)) {
        return {
            code: 'denied',
            detail: '受限 Polkit 未授权（规则未安装或会话非活动）。',
        };
    }
    if (/No such unit|NoSuchUnit|not loaded|没有该单元/i.test(text))
        return {code: 'no-unit', detail: `systemd 中不存在单元 ${PROXY_UNIT}。`};
    if (/timed out|Timed out|timeout|超时/i.test(text))
        return {code: 'timeout', detail: 'systemd 调用超时。'};
    return {code: 'error', detail: `systemd 调用失败：${text}`};
}

export class PrivilegedActions {
    constructor({
        connection = null,
        timeoutMs = CALL_TIMEOUT_MS,
        rulePath = POLKIT_RULE_PATH,
        ruleExists = null,
        log = msg => console.log(msg),
    } = {}) {
        this._connection = connection;
        this._timeoutMs = timeoutMs;
        this._rulePath = rulePath;
        this._ruleExists = ruleExists;
        this._log = log;
    }

    // 返回 {ok, code, detail}。只发起重启请求；代理是否真正重新出现由 recovery 层观察。
    async restartSensorProxy() {
        // 规则未安装时 systemd 默认策略会要求管理员认证（桌面弹口令框）；直接明确失败，不触发认证提示。
        const hasRule = this._ruleExists
            ? this._ruleExists()
            : GLib.file_test(this._rulePath, GLib.FileTest.EXISTS);
        if (!hasRule) {
            const detail = `受限 Polkit 规则未安装：需管理员执行 scripts/install-privileged.sh。`;
            this._log(`[surface-rotation-manager] privileged restartSensorProxy failed:denied: ${detail}`);
            return {ok: false, code: 'denied', detail};
        }

        let connection;
        try {
            connection = this._connection ?? Gio.DBus.system;
        } catch (e) {
            return {ok: false, code: 'no-bus', detail: `系统总线不可用：${e.message}`};
        }

        return await new Promise(resolve => {
            let settled = false;
            const finish = result => {
                if (settled)
                    return;
                settled = true;
                this._log(`[surface-rotation-manager] privileged restartSensorProxy ${result.ok ? result.code : `failed:${result.code}`}: ${result.detail}`);
                resolve(result);
            };
            try {
                connection.call(
                    SYSTEMD_BUS_NAME,
                    SYSTEMD_OBJECT_PATH,
                    SYSTEMD_IFACE,
                    'RestartUnit',
                    new GLib.Variant('(ss)', [PROXY_UNIT, 'replace']),
                    null,
                    Gio.DBusCallFlags.NONE,
                    this._timeoutMs,
                    null,
                    (conn, res) => {
                        try {
                            conn.call_finish(res);
                            finish({ok: true, code: 'accepted', detail: `已请求重启 ${PROXY_UNIT}。`});
                        } catch (e) {
                            finish({ok: false, ...classifyRestartError(e?.message ?? String(e))});
                        }
                    });
            } catch (e) {
                finish({ok: false, code: 'error', detail: `systemd 调用发起失败：${e.message}`});
            }
        });
    }
}
