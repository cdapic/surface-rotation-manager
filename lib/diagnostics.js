// 汇总四层状态、版本、关键日志与设备信息，产出纯文本诊断报告（只读）。
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {describeLayers, stateLabel} from './healthModel.js';
import {POLKIT_RULE_PATH} from './privileged.js';

const CLAIM_FAIL_PATTERN = 'Failed to claim accelerometer';

function readTextFile(path) {
    try {
        const file = Gio.File.new_for_path(path);
        const [ok, bytes] = file.load_contents(null);
        if (!ok)
            return null;
        return new TextDecoder().decode(bytes).trim();
    } catch {
        return null;
    }
}

export class DiagnosticsCollector {
    constructor({getPointerDevices = null} = {}) {
        this._getPointerDevices = getPointerDevices;
    }

    async collect(snapshot, health, rotationStatus = null) {
        const [gnomeShellVersion, packages, claimResult] = await Promise.all([
            this._run(['gnome-shell', '--version']),
            this._run(['rpm', '-q', 'mutter', 'iio-sensor-proxy']),
            this._run(['journalctl', '-b', '--no-pager', '-o', 'short-iso', '-g', CLAIM_FAIL_PATTERN, '_COMM=gnome-shell']),
        ]);

        const layers = describeLayers(snapshot);
        const sensor = snapshot?.sensor ?? {};
        const policy = snapshot?.policy ?? {};
        const hardware = snapshot?.hardware ?? {};
        const lines = [];

        lines.push('=== Surface Rotation Manager 诊断报告 ===');
        lines.push(`时间: ${GLib.DateTime.new_now_local().format('%Y-%m-%dT%H:%M:%S%z')}`);
        lines.push('');
        lines.push('版本:');
        lines.push(`  gnome-shell: ${this._firstLine(gnomeShellVersion, '未知')}`);
        lines.push(`  kernel: ${readTextFile('/proc/sys/kernel/osrelease') ?? '未知'}`);
        lines.push(`  packages: ${this._cleanLines(packages, '未知')}`);
        lines.push('');
        lines.push(`整体状态: ${health?.state ?? 'unknown'}（${stateLabel(health?.state)}）`);
        if (health?.suggestion)
            lines.push(`建议: ${health.suggestion}`);
        lines.push('');
        lines.push('四层状态:');
        lines.push(`  Hardware: ${hardware.state ?? 'unknown'} — ${layers.hardware}`);
        const ageText = Number.isFinite(sensor.ageMs) ? `${Math.round(sensor.ageMs / 1000)} s` : 'n/a';
        lines.push(`  Sensor: ${sensor.state ?? 'unknown'} — ${layers.sensor}（age=${ageText}）`);
        lines.push(`  Mutter: ${snapshot?.mutter?.state ?? 'unknown'} — ${layers.mutter}`);
        lines.push(`  Policy: ${policy.state ?? 'unknown'} — ${layers.policy}（orientation-lock=${policy.lock ?? 'unknown'}, touch-mode=${policy.touchMode ?? 'unknown'}）`);
        lines.push(`  方向锁定: ${layers.lock}`);
        lines.push('');

        const rb = rotationStatus ?? {};
        lines.push('路线 B:');
        lines.push(`  激活: ${rb.active === true ? '是' : '否'}`);
        lines.push(`  停用原因: ${rb.reason ?? '无'}`);
        lines.push(`  连续失败停用: ${rb.stoppedReason ?? '无'}`);
        lines.push(`  lastError: ${rb.lastError ?? '无'}`);
        lines.push(`  applied transform: ${rb.appliedTransform ?? 'n/a'}`);
        lines.push(`  baseline: ${rb.baseline ?? 'n/a'}`);
        lines.push('');

        const accel = this._readAccelIioInfo();
        lines.push('代理/传感器:');
        lines.push(`  HasAccelerometer: ${hardware.state ?? 'unknown'}`);
        lines.push(`  AccelerometerOrientation: ${sensor.value ?? 'none'}（state=${sensor.state ?? 'unknown'}）`);
        lines.push(`  IIO 设备: ${accel.device ?? '未找到 accel_3d'}，buffer/enable=${accel.bufferEnable ?? 'n/a'}`);
        lines.push(`  受限 Polkit 规则（重启代理）: ${this._polkitRuleInstalled() ? '已安装' : '未安装'}`);
        lines.push('');

        const claimLines = claimResult.out
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.includes(CLAIM_FAIL_PATTERN));
        lines.push(`认领失败（journalctl -b _COMM=gnome-shell）: count=${claimLines.length}`);
        if (!claimResult.ok && claimResult.err)
            lines.push(`  journalctl 错误: ${claimResult.err.trim()}`);
        for (const line of claimLines.slice(-5))
            lines.push(`  ${line}`);
        lines.push('');

        lines.push('指针设备:');
        const pointers = this._collectPointerDevices();
        if (pointers.length === 0)
            lines.push('  （未枚举到）');
        for (const item of pointers)
            lines.push(`  - ${item}`);
        lines.push('');

        const touchpad = snapshot?.touchpad ?? {state: 'unknown'};
        lines.push('触摸板:');
        lines.push(`  state: ${touchpad.state ?? 'unknown'}`);
        if (touchpad.state === 'degraded') {
            lines.push(`  hidId: ${touchpad.hidId ?? '未知'}`);
            lines.push(`  修复命令: ${touchpad.command ?? '无'}`);
        }
        lines.push('');
        lines.push('=== END ===');
        return lines.join('\n') + '\n';
    }

    _polkitRuleInstalled() {
        try {
            return GLib.file_test(POLKIT_RULE_PATH, GLib.FileTest.EXISTS);
        } catch {
            return false;
        }
    }

    _collectPointerDevices() {
        if (this._getPointerDevices) {
            try {
                return this._getPointerDevices() ?? [];
            } catch (e) {
                return [`seat 枚举失败: ${e.message}`];
            }
        }
        const names = [];
        try {
            const dir = Gio.File.new_for_path('/sys/class/input');
            const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!name.startsWith('event'))
                    continue;
                const devName = readTextFile(`/sys/class/input/${name}/device/name`);
                if (devName)
                    names.push(`${devName} (${name})`);
            }
            enumerator.close(null);
        } catch {
            // 忽略枚举失败
        }
        return names;
    }

    _readAccelIioInfo() {
        try {
            const dir = Gio.File.new_for_path('/sys/bus/iio/devices');
            const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!name.startsWith('iio:device'))
                    continue;
                const devName = readTextFile(`/sys/bus/iio/devices/${name}/name`);
                if (devName !== 'accel_3d')
                    continue;
                const bufferEnable = readTextFile(`/sys/bus/iio/devices/${name}/buffer/enable`);
                enumerator.close(null);
                return {device: name, bufferEnable};
            }
            enumerator.close(null);
        } catch {
            // 忽略 sysfs 不可读
        }
        return {device: null, bufferEnable: null};
    }

    _run(argv) {
        return new Promise(resolve => {
            let proc;
            try {
                proc = Gio.Subprocess.new(argv,
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            } catch (e) {
                resolve({ok: false, out: '', err: e.message});
                return;
            }
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, stdout, stderr] = p.communicate_utf8_finish(res);
                    const ok = p.get_if_exited() && p.get_exit_status() === 0;
                    resolve({ok, out: stdout ?? '', err: stderr ?? ''});
                } catch (e) {
                    resolve({ok: false, out: '', err: e.message});
                }
            });
        });
    }

    _firstLine(result, fallback) {
        const text = (result.ok ? result.out : result.out || result.err).trim();
        if (!text)
            return fallback;
        return text.split('\n')[0].trim();
    }

    _cleanLines(result, fallback) {
        const text = (result.out || result.err).split('\n').map(l => l.trim()).filter(Boolean).join('; ');
        return text || fallback;
    }
}
