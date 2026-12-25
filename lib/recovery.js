// 恢复动作：toggleAutoRotate / setAutoRotate / reclaimAccelerometer / restartSensorProxy。
// 每个动作返回统一结构 {action, status, detail, before, after, nextSuggestion}。
// 恢复动作（reclaimAccelerometer / restartSensorProxy）的次数与冷却仅在内存中维护；方向锁定切换是直接用户设置。
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {HealthState, computeHealth, stateLabel} from './healthModel.js';

const LOCK_KEY = 'orientation-lock';
const WAIT_MS = 300;
const MAX_ATTEMPTS = 3;
const SAME_ACTION_COOLDOWN_MS = 60000;
const GLOBAL_COOLDOWN_MS = 10000;
const PROXY_BUS_NAME = 'net.hadess.SensorProxy';
const RESTART_WATCH_TIMEOUT_MS = 12000;
const VERIFY_POLL_INTERVAL_MS = 500;
const VERIFY_POLL_ATTEMPTS = 10;
// 只有代理层确实异常的整状态才值得重启代理；健康、A 闸门限制与无硬件均跳过，避免无意义重启。
const RESTART_ALLOWED_STATES = new Set([
    HealthState.DEGRADED_CLAIM,
    HealthState.BROKEN_SENSOR,
    HealthState.DEGRADED_UNKNOWN,
]);

// 监听代理总线名的消失与重新出现，确认 systemd 重启确实生效。
function startProxyWatch(initiallyReachable, timeoutMs) {
    let vanished = false;
    let appearedCount = 0;
    let settled = false;
    let resolveFn = null;
    let watchId = 0;
    let timerId = 0;
    const promise = new Promise(resolve => {
        resolveFn = resolve;
    });
    const finish = value => {
        if (settled)
            return;
        settled = true;
        if (timerId) {
            GLib.Source.remove(timerId);
            timerId = 0;
        }
        if (watchId) {
            Gio.bus_unwatch_name(watchId);
            watchId = 0;
        }
        resolveFn(value);
    };
    try {
        watchId = Gio.bus_watch_name(
            Gio.BusType.SYSTEM, PROXY_BUS_NAME, Gio.BusNameWatcherFlags.NONE,
            () => {
                appearedCount++;
                // 初始在位时 GLib 会先投递一次 appeared；只有「消失过 + 第二次出现」才算重启完成。
                if (!initiallyReachable) {
                    finish({restarted: true, vanished: false});
                    return;
                }
                if (vanished && appearedCount >= 2)
                    finish({restarted: true, vanished: true});
            },
            () => {
                vanished = true;
            });
    } catch (e) {
        finish({restarted: false, vanished: false, error: e.message});
        return {wait: () => promise, cancel: () => {}};
    }
    timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
        timerId = 0;
        finish({restarted: false, vanished});
        return GLib.SOURCE_REMOVE;
    });
    return {
        wait: () => promise,
        cancel: () => finish({restarted: false, vanished, cancelled: true}),
    };
}

function makeResult(action, status, detail, before, after, nextSuggestion) {
    return {
        action,
        status,
        detail,
        before: before ?? null,
        after: after ?? null,
        nextSuggestion: nextSuggestion ?? '',
    };
}

function defaultSleep(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

export class RecoveryController {
    constructor({
        settings = null,
        probe = null,
        getSnapshot = () => null,
        privileged = null,
        watchProxyRestart = null,
        now = null,
        sleep = null,
        log = (msg) => console.log(msg),
    } = {}) {
        this._settings = settings;
        this._probe = probe;
        this._getSnapshot = getSnapshot;
        this._privileged = privileged;
        this._watchProxyRestart = watchProxyRestart;
        this._now = now ?? (() => GLib.get_monotonic_time() / 1000);
        this._sleep = sleep ?? defaultSleep;
        this._log = log;
        this._busy = false;
        this._destroyed = false;
        this._counts = {};
        this._lastActionAt = {};
        this._lastAnyActionAt = null;
    }

    getRemainingCount(action) {
        return Math.max(0, MAX_ATTEMPTS - (this._counts[action] ?? 0));
    }

    isBusy() {
        return this._busy;
    }

    _snapshotSafe() {
        try {
            return this._getSnapshot() ?? null;
        } catch {
            return null;
        }
    }

    _readLock() {
        try {
            return this._settings ? this._settings.get_boolean(LOCK_KEY) : null;
        } catch {
            return null;
        }
    }

    async _probeAfter() {
        if (!this._probe)
            return null;
        try {
            return await this._probe();
        } catch (e) {
            this._log(`[surface-rotation-manager] probe after action failed: ${e.message}`);
            return null;
        }
    }

    _recordActionTime(action) {
        const t = this._now();
        this._lastActionAt[action] = t;
        this._lastAnyActionAt = t;
    }

    _clearDeps() {
        this._settings = null;
        this._probe = null;
        this._getSnapshot = () => null;
        this._privileged = null;
        this._watchProxyRestart = null;
    }

    async setAutoRotate(enabled) {
        const action = 'toggleAutoRotate';
        const before = this._snapshotSafe();
        if (this._destroyed || !this._settings)
            return makeResult(action, 'skipped', '扩展未启用。', before, before, '');
        if (this._busy)
            return makeResult(action, 'skipped', '另一动作执行中，请稍候。', before, before, '稍后再试。');

        const targetLock = enabled !== true;
        try {
            this._settings.set_boolean(LOCK_KEY, targetLock);
        } catch (e) {
            this._log(`[surface-rotation-manager] action ${action} failure: ${e.message}`);
            return makeResult(action, 'failure', `写入方向锁定失败：${e.message}`, before, before,
                '稍后重试或复制诊断报告。');
        }

        let readback = null;
        try {
            readback = this._settings.get_boolean(LOCK_KEY);
        } catch {
            readback = null;
        }
        if (readback !== targetLock) {
            const detail = `方向锁定写入未生效（期望${targetLock ? '锁定' : '解锁'}）。`;
            this._log(`[surface-rotation-manager] action ${action} failure: ${detail}`);
            return makeResult(action, 'failure', detail, before, before, '稍后重试或复制诊断报告。');
        }

        const after = await this._probeAfter();
        const detail = enabled
            ? '自动旋转已开启。'
            : '自动旋转已关闭（方向锁定已开启）。';
        const nextSuggestion = enabled ? '' : '开启「自动旋转」可解除方向锁定。';
        this._log(`[surface-rotation-manager] action ${action} success: ${detail}`);
        return makeResult(action, 'success', detail, before, after, nextSuggestion);
    }

    async toggleAutoRotate() {
        const currentLock = this._readLock();
        if (currentLock === null) {
            return makeResult('toggleAutoRotate', 'failure', '读取方向锁定失败。', this._snapshotSafe(),
                this._snapshotSafe(), '请复制诊断报告。');
        }
        // 当前已锁定 → 切换为自动旋转开启；当前未锁定 → 切换为关闭（锁定）。
        return this.setAutoRotate(currentLock === true);
    }

    async reclaimAccelerometer() {
        const action = 'reclaimAccelerometer';
        const before = this._snapshotSafe();
        if (this._destroyed || !this._settings)
            return makeResult(action, 'skipped', '扩展未启用。', before, before, '');
        if (this._busy)
            return makeResult(action, 'skipped', '另一动作执行中，请稍候。', before, before, '稍后再试。');
        if (!before)
            return makeResult(action, 'skipped', '尚未获取到当前状态。', before, before, '打开菜单刷新后重试。');

        if (before.hardware?.state === 'absent')
            return makeResult(action, 'skipped', '未检测到加速度计，无法重新认领。', before, before, '请复制诊断报告。');

        const beforeHealth = computeHealth(before);
        if (beforeHealth.state === HealthState.OK)
            return makeResult(action, 'skipped', '当前状态健康，无需重新认领。', before, before, '');

        const limitSkip = this._limitSkip(action, before);
        if (limitSkip)
            return limitSkip;

        this._busy = true;
        this._counts[action] = (this._counts[action] ?? 0) + 1;
        let oldValue = null;
        let stepError = null;
        let restoreError = null;
        let after = null;
        let finalResult = null;

        try {
            try {
                oldValue = this._settings.get_boolean(LOCK_KEY);
                this._settings.set_boolean(LOCK_KEY, !oldValue);
                await this._sleep(WAIT_MS);
                this._settings.set_boolean(LOCK_KEY, oldValue);
                await this._sleep(WAIT_MS);
            } catch (e) {
                stepError = e;
            } finally {
                if (oldValue !== null) {
                    try {
                        if (this._settings.get_boolean(LOCK_KEY) !== oldValue)
                            this._settings.set_boolean(LOCK_KEY, oldValue);
                        if (this._settings.get_boolean(LOCK_KEY) !== oldValue)
                            throw new Error('方向锁定还原校验失败');
                    } catch (e) {
                        restoreError = e;
                    }
                }
            }

            if (!this._destroyed)
                after = await this._probeAfter();

            if (restoreError) {
                finalResult = makeResult(action, 'failure',
                    `回滚失败：方向锁定状态可能已被改变（${restoreError.message}）。`, before, after,
                    '请检查方向锁定设置，或复制诊断报告。');
            } else if (stepError) {
                finalResult = makeResult(action, 'failure',
                    `翻转方向锁定失败：${stepError.message}（已还原原值）。`, before, after,
                    '稍后重试或复制诊断报告。');
            } else if (!after) {
                finalResult = makeResult(action, 'failure',
                    '恢复后探测失败，无法确认结果（方向锁定已还原）。', before, after,
                    '稍后重试或复制诊断报告。');
            } else {
                const afterHealth = computeHealth(after);
                if (afterHealth.state === HealthState.OK) {
                    finalResult = makeResult(action, 'success',
                        '已重新认领，自动旋转恢复。', before, after, '');
                } else if (afterHealth.state === HealthState.LIMITED_BY_POLICY) {
                    finalResult = makeResult(action, 'partial',
                        '已触发重新认领；仍受 touch-mode 限制（需拔掉 Type Cover）。',
                        before, after, '拔掉 Type Cover 后自动旋转可用。');
                } else if (afterHealth.state === HealthState.DEGRADED_CLAIM) {
                    finalResult = makeResult(action, 'failure',
                        '翻转方向锁定未触发重新认领（Mutter 仍未接管）。', before, after,
                        '可点「重启传感器代理」，或复制诊断报告。');
                } else {
                    finalResult = makeResult(action, 'failure',
                        `恢复后仍异常：${stateLabel(afterHealth.state)}。`, before, after,
                        '请复制诊断报告或稍后重试。');
                }
            }
        } finally {
            this._recordActionTime(action);
            this._busy = false;
            if (this._destroyed)
                this._clearDeps();
        }

        this._log(`[surface-rotation-manager] action ${action} ${finalResult.status}: ${finalResult.detail}`);
        return finalResult;
    }

    // V0.3：代理重启（受限 Polkit 规则 + systemd D-Bus RestartUnit，见 privileged.js）。
    async restartSensorProxy() {
        const action = 'restartSensorProxy';
        const before = this._snapshotSafe();
        if (this._destroyed || !this._privileged)
            return makeResult(action, 'skipped', '扩展未启用或提权通道不可用。', before, before, '');
        if (this._busy)
            return makeResult(action, 'skipped', '另一动作执行中，请稍候。', before, before, '稍后再试。');
        if (!before)
            return makeResult(action, 'skipped', '尚未获取到当前状态。', before, before, '打开菜单刷新后重试。');

        const beforeHealth = computeHealth(before);
        if (!RESTART_ALLOWED_STATES.has(beforeHealth.state)) {
            let detail;
            if (beforeHealth.state === HealthState.OK)
                detail = '当前状态健康，无需重启代理。';
            else if (beforeHealth.state === HealthState.LIMITED_BY_POLICY)
                detail = '受 touch-mode 限制（非代理故障），重启代理无效。';
            else
                detail = '未检测到加速度计，重启代理无效。';
            return makeResult(action, 'skipped', detail, before, before, '');
        }

        const limitSkip = this._limitSkip(action, before);
        if (limitSkip)
            return limitSkip;

        this._busy = true;
        this._counts[action] = (this._counts[action] ?? 0) + 1;
        let finalResult = null;

        try {
            const watch = this._watchProxyRestart
                ? this._watchProxyRestart(before.hardware?.state !== 'unknown', RESTART_WATCH_TIMEOUT_MS)
                : startProxyWatch(before.hardware?.state !== 'unknown', RESTART_WATCH_TIMEOUT_MS);
            let outcome;
            try {
                outcome = await this._privileged.restartSensorProxy();
            } catch (e) {
                outcome = {ok: false, code: 'error', detail: `提权通道异常：${e.message}`};
            }

            if (!outcome?.ok) {
                watch?.cancel?.();
                const after = !this._destroyed ? await this._probeAfter() : null;
                const suggestion = outcome?.code === 'denied'
                    ? '请由管理员执行 scripts/install-privileged.sh 安装受限规则，或复制诊断报告。'
                    : '请复制诊断报告或稍后重试。';
                finalResult = makeResult(action, 'failure',
                    outcome?.detail ?? '提权通道未返回结果。', before, after, suggestion);
            } else {
                const watched = await watch.wait();
                if (!watched?.restarted) {
                    const after = !this._destroyed ? await this._probeAfter() : null;
                    finalResult = makeResult(action, 'failure',
                        '已请求重启，但代理未在 12 s 内重新出现。', before, after,
                        '请复制诊断报告或稍后重试。');
                } else {
                    const after = !this._destroyed ? await this._settleProbe() : null;
                    if (!after) {
                        finalResult = makeResult(action, 'failure',
                            '重启后探测失败，无法确认结果。', before, after, '请复制诊断报告。');
                    } else {
                        const afterHealth = computeHealth(after);
                        if (afterHealth.state === HealthState.OK) {
                            finalResult = makeResult(action, 'success',
                                '已重启代理，自动旋转恢复。', before, after, '');
                        } else if (afterHealth.state === HealthState.LIMITED_BY_POLICY) {
                            finalResult = makeResult(action, 'partial',
                                '已重启代理并恢复认领；仍受 touch-mode 限制（需拔掉 Type Cover）。',
                                before, after, '拔掉 Type Cover 后自动旋转可用。');
                        } else {
                            finalResult = makeResult(action, 'failure',
                                `重启代理后仍异常：${stateLabel(afterHealth.state)}。`, before, after,
                                '请复制诊断报告或稍后重试。');
                        }
                    }
                }
            }
        } finally {
            this._recordActionTime(action);
            this._busy = false;
            if (this._destroyed)
                this._clearDeps();
        }

        this._log(`[surface-rotation-manager] action ${action} ${finalResult.status}: ${finalResult.detail}`);
        return finalResult;
    }

    // 重启后 Mutter 重新认领与本扩展重新探测都需要时间：有界轮询到稳定态，不做无限重试。
    async _settleProbe() {
        let last = null;
        for (let i = 0; i < VERIFY_POLL_ATTEMPTS; i++) {
            await this._sleep(VERIFY_POLL_INTERVAL_MS);
            if (this._destroyed)
                return last;
            const snapshot = await this._probeAfter();
            if (snapshot)
                last = snapshot;
            if (last) {
                const state = computeHealth(last).state;
                if (state === HealthState.OK || state === HealthState.LIMITED_BY_POLICY)
                    return last;
            }
        }
        return last;
    }

    _limitSkip(action, before) {
        if ((this._counts[action] ?? 0) >= MAX_ATTEMPTS) {
            return makeResult(action, 'skipped',
                '本会话次数已达上限（3/3）。', before, before,
                '重启会话后再试，或复制诊断报告。');
        }
        const now = this._now();
        const sameLast = this._lastActionAt[action];
        if (sameLast !== undefined && now - sameLast < SAME_ACTION_COOLDOWN_MS) {
            const remain = Math.ceil((SAME_ACTION_COOLDOWN_MS - (now - sameLast)) / 1000);
            return makeResult(action, 'skipped', `冷却中，还需 ${remain} s。`,
                before, before, '稍后再试。');
        }
        if (this._lastAnyActionAt !== null && now - this._lastAnyActionAt < GLOBAL_COOLDOWN_MS) {
            return makeResult(action, 'skipped', '冷却中，请稍后再试。', before, before, '稍后再试。');
        }
        return null;
    }

    destroy() {
        this._destroyed = true;
        this._counts = {};
        this._lastActionAt = {};
        this._lastAnyActionAt = null;
        if (!this._busy) {
            this._clearDeps();
            this._log = () => {};
        }
    }
}
