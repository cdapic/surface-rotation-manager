// 恢复动作：toggleAutoRotate / setAutoRotate / reclaimAccelerometer（restartSensorProxy 为 V0.3）。
// 每个动作返回统一结构 {action, status, detail, before, after, nextSuggestion}。
// 恢复动作（reclaimAccelerometer）的次数与冷却仅在内存中维护；方向锁定切换是直接用户设置。
import GLib from 'gi://GLib';
import {HealthState, computeHealth} from './healthModel.js';

const LOCK_KEY = 'orientation-lock';
const WAIT_MS = 300;
const MAX_ATTEMPTS = 3;
const SAME_ACTION_COOLDOWN_MS = 60000;
const GLOBAL_COOLDOWN_MS = 10000;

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
        now = null,
        sleep = null,
        log = (msg) => console.log(msg),
    } = {}) {
        this._settings = settings;
        this._probe = probe;
        this._getSnapshot = getSnapshot;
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
    }

    async setAutoRotate(enabled) {
        const action = 'toggleAutoRotate';
        const before = this._snapshotSafe();
        if (this._destroyed || !this._settings)
            return makeResult(action, 'skipped', '扩展未启用。', before, before, '');
        if (this._busy)
            return makeResult(action, 'skipped', '另一恢复动作正在执行，请稍候。', before, before, '稍后再试。');

        const targetLock = enabled !== true;
        try {
            this._settings.set_boolean(LOCK_KEY, targetLock);
        } catch (e) {
            this._log(`[surface-rotation-manager] action ${action} failure: ${e.message}`);
            return makeResult(action, 'failure', `写入方向锁定失败：${e.message}`, before, before,
                '请复制诊断报告或稍后重试。');
        }

        let readback = null;
        try {
            readback = this._settings.get_boolean(LOCK_KEY);
        } catch {
            readback = null;
        }
        if (readback !== targetLock) {
            const detail = `方向锁定写入未生效（期望 ${targetLock ? '锁定' : '解锁'}）。`;
            this._log(`[surface-rotation-manager] action ${action} failure: ${detail}`);
            return makeResult(action, 'failure', detail, before, before, '请稍后重试或复制诊断报告。');
        }

        const after = await this._probeAfter();
        const detail = enabled
            ? '自动旋转已开启（方向锁定已关闭）。'
            : '自动旋转已关闭（方向锁定已开启）。';
        const nextSuggestion = enabled ? '自动旋转已开启。' : '方向已锁定；开启“自动旋转”可解除锁定。';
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
            return makeResult(action, 'skipped', '另一恢复动作正在执行，请稍候。', before, before, '稍后再试。');
        if (!before)
            return makeResult(action, 'skipped', '尚未获取到当前状态。', before, before, '打开菜单刷新后重试。');

        if (before.hardware?.state === 'absent')
            return makeResult(action, 'skipped', '未检测到加速度计，无法重新认领。', before, before, '请复制诊断报告。');

        const beforeHealth = computeHealth(before);
        if (beforeHealth.state === HealthState.OK)
            return makeResult(action, 'skipped', '当前状态健康，无需重新认领。', before, before, '无需操作。');

        if ((this._counts[action] ?? 0) >= MAX_ATTEMPTS) {
            return makeResult(action, 'skipped',
                '已达本会话恢复次数上限（3/3），建议重启会话或复制诊断报告。', before, before,
                '重启会话后再试，或复制诊断报告。');
        }

        const now = this._now();
        const sameLast = this._lastActionAt[action];
        if (sameLast !== undefined && now - sameLast < SAME_ACTION_COOLDOWN_MS) {
            const remain = Math.ceil((SAME_ACTION_COOLDOWN_MS - (now - sameLast)) / 1000);
            return makeResult(action, 'skipped', `同一动作冷却中，请稍后再试（还需 ${remain} s）。`,
                before, before, '稍后再试。');
        }
        if (this._lastAnyActionAt !== null && now - this._lastAnyActionAt < GLOBAL_COOLDOWN_MS) {
            return makeResult(action, 'skipped', '恢复动作冷却中，请稍后再试。', before, before, '稍后再试。');
        }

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
                    '请检查系统设置中的方向锁定状态，并复制诊断报告。');
            } else if (stepError) {
                finalResult = makeResult(action, 'failure',
                    `翻转方向锁定失败：${stepError.message}（已还原原值）。`, before, after,
                    '请稍后重试或复制诊断报告。');
            } else if (!after) {
                finalResult = makeResult(action, 'failure',
                    '恢复后探测失败，无法确认结果（方向锁定已还原）。', before, after,
                    '请稍后重试或复制诊断报告。');
            } else {
                const afterHealth = computeHealth(after);
                if (afterHealth.state === HealthState.OK) {
                    finalResult = makeResult(action, 'success',
                        '已重新认领加速度计，自动旋转恢复。', before, after, '自动旋转已恢复正常。');
                } else if (afterHealth.state === HealthState.LIMITED_BY_POLICY) {
                    finalResult = makeResult(action, 'partial',
                        '已触发重新认领，但仍受 touch-mode 策略限制（原生自动旋转需拔掉 Type Cover）。',
                        before, after, '拔掉 Type Cover 后原生自动旋转可用。');
                } else if (afterHealth.state === HealthState.DEGRADED_CLAIM) {
                    finalResult = makeResult(action, 'failure',
                        '翻转 orientation-lock 未触发重新认领（Mutter 仍未接管）。', before, after,
                        '可稍后重试，或复制诊断报告（V0.3 支持重启传感器代理）。');
                } else {
                    finalResult = makeResult(action, 'failure',
                        `恢复后状态仍异常（${afterHealth.state}）。`, before, after,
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

    // V0.3: 代理重启通过 privileged.js 的受限提权通道实现。
    async restartSensorProxy() {
        return makeResult('restartSensorProxy', 'skipped', '重启传感器代理在 V0.3 提供。',
            this._snapshotSafe(), this._snapshotSafe(), '');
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
