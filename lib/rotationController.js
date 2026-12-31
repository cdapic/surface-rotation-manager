// 路线 B：自建 SensorProxy 认领 + 方向映射 + ApplyMonitorsConfig(method=temporary)。
// 本模块是路线 B 唯一的 claim/release 与 ApplyMonitorsConfig 出口；所有 D-Bus / DisplayConfig
// 调用均可注入，异步完成，不与 Mutter 原生托管同时旋转，也不持久化任何布局。
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HealthState} from './healthModel.js';

const SENSOR_BUS = 'net.hadess.SensorProxy';
const SENSOR_PATH = '/net/hadess/SensorProxy';
const SENSOR_IFACE = 'net.hadess.SensorProxy';
const PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const DISPLAY_BUS = 'org.gnome.Mutter.DisplayConfig';
const DISPLAY_PATH = '/org/gnome/Mutter/DisplayConfig';
const DISPLAY_IFACE = 'org.gnome.Mutter.DisplayConfig';
// GetCurrentState 在 GNOME 51.2 运行时返回 v2 logical monitors（monitor 身份 4 元组）。
const STATE_TYPE = new GLib.VariantType('(ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv})');
const TEMPORARY_METHOD = 1;
const SENSOR_CALL_TIMEOUT_MS = 5000;
const DISPLAY_CALL_TIMEOUT_MS = 8000;
const FAILURE_LIMIT = 3;

export function orientationToTransform(orientation) {
    switch (orientation) {
    case 'normal':
        return 0;
    case 'left-up':
        return 1;
    case 'bottom-up':
        return 2;
    case 'right-up':
        return 3;
    default:
        return null;
    }
}

export function shouldActivate(input = {}) {
    if (input?.sessionMode !== 'user')
        return {ok: false, reason: 'session-mode'};
    if (input?.screenLocked)
        return {ok: false, reason: 'screen-locked'};
    if (input?.healthState === HealthState.BROKEN_HARDWARE)
        return {ok: false, reason: 'broken-hardware'};
    if (input?.healthState === HealthState.BROKEN_SENSOR)
        return {ok: false, reason: 'broken-sensor'};
    // 原生路径在管时不与 Mutter 同时旋转。
    if (input?.mutter?.managed === true)
        return {ok: false, reason: 'mutter-managed'};
    // orientation-lock 是用户意图的最终裁决。
    if (input?.policy?.lock === true)
        return {ok: false, reason: 'orientation-locked'};
    // 只有 A 闸门态（touch_mode=false）才需要路线 B。
    if (input?.policy?.touchMode !== false)
        return {ok: false, reason: 'touch-mode'};
    return {ok: true, reason: 'ok'};
}

function dictGetBool(dict, key) {
    if (!dict)
        return null;
    for (let i = 0; i < dict.n_children(); i++) {
        const entry = dict.get_child_value(i);
        if (entry.get_child_value(0).get_string()[0] !== key)
            continue;
        let inner = entry.get_child_value(1);
        while (inner.get_type_string() === 'v')
            inner = inner.get_variant();
        return inner.get_type_string() === 'b' ? inner.get_boolean() : null;
    }
    return null;
}

function currentModes(monitors) {
    const map = {};
    for (let i = 0; i < monitors.n_children(); i++) {
        const monitor = monitors.get_child_value(i);
        const connector = monitor.get_child_value(0).get_child_value(0).get_string()[0];
        const modes = monitor.get_child_value(1);
        let picked = null;
        for (let j = 0; j < modes.n_children(); j++) {
            const mode = modes.get_child_value(j);
            const modeName = mode.get_child_value(0).get_string()[0];
            if (picked === null)
                picked = modeName;
            if (dictGetBool(mode.get_child_value(6), 'is-current') === true) {
                picked = modeName;
                break;
            }
        }
        if (picked !== null)
            map[connector] = picked;
    }
    return map;
}

function readLogicalTransform(logical) {
    if (!logical || logical.n_children() < 1)
        return null;
    return logical.get_child_value(0).get_child_value(3).get_uint32();
}

// v2 logical monitors → ApplyMonitorsConfig 接受的旧布局（monitor = (connector, mode, {} )）。
export function buildTemporaryRotation(state, transform) {
    if (!Number.isInteger(transform) || transform < 0 || transform > 3)
        return {error: 'invalid-transform'};
    const serial = state?.serial;
    const monitors = state?.monitors;
    const logical = state?.logical;
    const properties = state?.properties ?? state?.props;
    if (typeof serial !== 'number' || !monitors || !logical || !properties)
        return {error: 'invalid-state'};
    const count = logical.n_children();
    if (count > 1)
        return {error: 'multi-monitor'};
    if (count !== 1)
        return {error: 'no-monitor'};

    const modes = currentModes(monitors);
    const logicalMonitor = logical.get_child_value(0);
    const monitorsV2 = logicalMonitor.get_child_value(5);
    const pairs = [];
    for (let i = 0; i < monitorsV2.n_children(); i++) {
        const connector = monitorsV2.get_child_value(i).get_child_value(0).get_string()[0];
        const modeName = modes[connector];
        if (modeName === undefined)
            return {error: `mode-not-found:${connector}`};
        pairs.push([connector, modeName, {}]);
    }

    const oldMonitors = new GLib.Variant('a(ssa{sv})', pairs);
    const oldLogical = GLib.Variant.new_tuple([
        GLib.Variant.new_int32(logicalMonitor.get_child_value(0).get_int32()),
        GLib.Variant.new_int32(logicalMonitor.get_child_value(1).get_int32()),
        GLib.Variant.new_double(logicalMonitor.get_child_value(2).get_double()),
        GLib.Variant.new_uint32(transform),
        GLib.Variant.new_boolean(logicalMonitor.get_child_value(4).get_boolean()),
        oldMonitors,
    ]);
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a(iiduba(ssa{sv}))'));
    builder.add_value(oldLogical);
    const params = GLib.Variant.new_tuple([
        GLib.Variant.new_uint32(serial),
        GLib.Variant.new_uint32(TEMPORARY_METHOD),
        builder.end(),
        properties,
    ]);
    return {serial, params};
}

function errorMessage(error) {
    return error?.message ?? String(error);
}

export class RotationController {
    constructor({
        sensorBus = null,
        sessionBus = null,
        claimAccelerometer = null,
        releaseAccelerometer = null,
        getOrientation = null,
        subscribeOrientation = null,
        getCurrentState = null,
        applyMonitorsConfig = null,
        log = msg => console.log(msg),
        onStateChange = () => {},
    } = {}) {
        this._sensorBus = sensorBus;
        this._sessionConnection = sessionBus;
        this._claimAccelerometer = claimAccelerometer ?? (() => this._callSensor('ClaimAccelerometer'));
        this._releaseAccelerometer = releaseAccelerometer ?? (() => this._callSensor('ReleaseAccelerometer'));
        this._getOrientation = getOrientation ?? (() => this._readOrientation());
        this._subscribeOrientation = subscribeOrientation
            ?? (cb => this._defaultSubscribeOrientation(cb));
        this._getCurrentState = getCurrentState ?? (() => this._defaultGetCurrentState());
        this._applyMonitorsConfig = applyMonitorsConfig
            ?? (params => this._defaultApplyMonitorsConfig(params));
        this._log = log;
        this._onStateChange = onStateChange;

        this._destroyed = false;
        this._destroyPromise = null;
        this._epoch = 0;
        this._queue = Promise.resolve();
        this._lastInput = null;

        this._active = false;
        this._claimed = false;
        this._baselineTransform = null;
        this._appliedTransform = null;
        this._currentOrientation = null;
        this._lastError = null;
        this._failureCount = 0;
        this._stoppedReason = null;
        this._inactiveReason = 'not-evaluated';
        this._unsubscribeOrientation = null;
    }

    getStatus() {
        return {
            active: this._active,
            claimed: this._claimed,
            reason: this._active ? null : (this._stoppedReason ?? this._inactiveReason),
            lastError: this._lastError,
            appliedTransform: this._appliedTransform,
            baseline: this._baselineTransform,
            failureCount: this._failureCount,
            stoppedReason: this._stoppedReason,
        };
    }

    update(input) {
        if (this._destroyed)
            return Promise.resolve(this.getStatus());
        this._lastInput = input;
        return this._enqueue(() => this._updateNow(input))
            .catch(e => {
                this._log(`[surface-rotation-manager] rotation update error: ${errorMessage(e)}`);
            })
            .then(() => this.getStatus());
    }

    destroy() {
        if (this._destroyPromise)
            return this._destroyPromise;
        this._destroyed = true;
        this._epoch++;
        this._lastInput = null;
        this._currentOrientation = null;
        this._unsubscribeOrientationNow();
        this._inactiveReason = 'destroyed';

        // 等当前队列里的异步动作收尾（它们看到 destroyed 会自行中止/释放），再统一还原与 release，避免并发双发。
        const pending = this._queue.catch(() => {});
        this._queue = pending;
        this._destroyPromise = pending.then(async () => {
            const baseline = this._baselineTransform;
            const applied = this._appliedTransform;
            const needRestore = applied !== null && baseline !== null && applied !== baseline;
            const needRelease = this._claimed;
            this._active = false;
            this._claimed = false;
            if (needRestore) {
                try {
                    const state = await this._getCurrentState();
                    const built = buildTemporaryRotation(state, baseline);
                    if (built.error)
                        throw new Error(built.error);
                    await this._applyMonitorsConfig(built.params);
                    this._appliedTransform = baseline;
                } catch (e) {
                    this._recordError('restore', e);
                }
            }
            if (needRelease) {
                try {
                    await this._releaseAccelerometer();
                } catch (e) {
                    this._recordError('release', e);
                }
            }
        }).catch(e => {
            this._recordError('destroy', e);
        }).then(() => {
            this._claimAccelerometer = null;
            this._releaseAccelerometer = null;
            this._getOrientation = null;
            this._subscribeOrientation = null;
            this._getCurrentState = null;
            this._applyMonitorsConfig = null;
            this._queue = Promise.resolve();
            return this.getStatus();
        });
        return this._destroyPromise;
    }

    _enqueue(fn) {
        const run = () => {
            if (this._destroyed)
                return Promise.resolve();
            return fn();
        };
        const next = this._queue.then(run, run);
        this._queue = next.catch(e => {
            this._log(`[surface-rotation-manager] rotation queue error: ${errorMessage(e)}`);
        });
        return next;
    }

    async _updateNow(input) {
        const decision = shouldActivate(input);
        if (!decision.ok) {
            if (this._active || this._claimed)
                await this._deactivate(decision.reason, {countFailures: true});
            else
                this._inactiveReason = decision.reason;
            return;
        }
        if (this._stoppedReason) {
            if (this._active || this._claimed)
                await this._deactivate(this._stoppedReason, {countFailures: false});
            return;
        }
        if (this._active)
            return;
        await this._activate();
    }

    async _activate() {
        const epoch = this._epoch;
        try {
            await this._claimAccelerometer();
        } catch (e) {
            this._recordFailure('claim', e);
            this._inactiveReason = 'claim-failed';
            this._notify();
            return;
        }
        if (this._destroyed || epoch !== this._epoch) {
            await this._safeRelease();
            return;
        }
        this._claimed = true;
        this._active = true;

        try {
            this._unsubscribeOrientation = this._subscribeOrientation(
                orientation => this._onOrientationEvent(orientation));
        } catch (e) {
            this._recordFailure('subscribe', e);
            this._inactiveReason = 'subscribe-failed';
            await this._deactivate('subscribe-failed', {countFailures: false});
            return;
        }

        let orientation = null;
        try {
            orientation = await this._getOrientation();
        } catch (e) {
            this._recordFailure('orientation', e);
            this._inactiveReason = 'orientation-failed';
            await this._deactivate('orientation-failed', {countFailures: false});
            return;
        }
        if (this._destroyed || epoch !== this._epoch || this._stoppedReason) {
            await this._deactivate(this._stoppedReason ?? 'aborted', {countFailures: false});
            return;
        }
        this._currentOrientation = orientation;

        let state;
        try {
            state = await this._getCurrentState();
        } catch (e) {
            this._recordFailure('state', e);
            this._inactiveReason = 'state-failed';
            await this._deactivate('state-failed', {countFailures: false});
            return;
        }
        if (this._destroyed || epoch !== this._epoch || this._stoppedReason) {
            await this._deactivate(this._stoppedReason ?? 'aborted', {countFailures: false});
            return;
        }

        const currentTransform = readLogicalTransform(state.logical);
        if (this._baselineTransform === null)
            this._baselineTransform = currentTransform;

        const transform = orientationToTransform(orientation);
        if (transform === null) {
            // 方向未知（含哨兵 'undefined'）：保持认领，等 PropertiesChanged 推送。
            this._appliedTransform = currentTransform;
            this._notify();
            return;
        }
        if (transform === currentTransform) {
            // 当前配置已是目标朝向：跳过同配置 apply，避免不必要的 modeset/闪烁。
            this._appliedTransform = currentTransform;
            this._failureCount = 0;
            this._lastError = null;
            this._notify();
            return;
        }
        const ok = await this._applyWithState(state, transform, {activation: true});
        if (ok)
            this._notify();
    }

    _onOrientationEvent(orientation) {
        if (this._destroyed)
            return Promise.resolve(this.getStatus());
        return this._enqueue(async () => {
            if (this._destroyed || !this._active || this._stoppedReason)
                return;
            this._currentOrientation = orientation;
            const transform = orientationToTransform(orientation);
            if (transform === null || transform === this._appliedTransform)
                return;

            let state;
            try {
                state = await this._getCurrentState();
            } catch (e) {
                this._recordFailure('state', e);
                if (this._stoppedReason)
                    await this._deactivate(this._stoppedReason, {countFailures: false});
                return;
            }
            if (this._destroyed || !this._active || this._stoppedReason)
                return;
            await this._applyWithState(state, transform, {activation: false});
        }).then(() => {
            this._notify();
            return this.getStatus();
        }).catch(e => {
            this._log(`[surface-rotation-manager] rotation orientation error: ${errorMessage(e)}`);
            return this.getStatus();
        });
    }

    async _applyWithState(state, transform, {activation}) {
        const epoch = this._epoch;
        const built = buildTemporaryRotation(state, transform);
        if (built.error) {
            if (built.error === 'multi-monitor' || built.error === 'no-monitor') {
                // 外接显示器旋转语义未定义：保守不启用，不计入失败次数。
                this._lastError = built.error;
                this._inactiveReason = built.error;
                await this._deactivate(built.error, {countFailures: false});
                return false;
            }
            this._recordFailure('apply', new Error(built.error));
            this._inactiveReason = 'apply-failed';
            if (activation || this._stoppedReason)
                await this._deactivate(this._stoppedReason ?? 'apply-failed', {countFailures: false});
            return false;
        }
        try {
            await this._applyMonitorsConfig(built.params);
        } catch (e) {
            this._recordFailure('apply', e);
            this._inactiveReason = 'apply-failed';
            if (activation || this._stoppedReason)
                await this._deactivate(this._stoppedReason ?? 'apply-failed', {countFailures: false});
            return false;
        }
        if (this._destroyed || epoch !== this._epoch) {
            // destroy 已发生：尽力撤销这次刚应用的 transform。
            if (this._baselineTransform !== null && this._baselineTransform !== transform)
                await this._restoreBaseline();
            return false;
        }
        this._appliedTransform = transform;
        this._failureCount = 0;
        this._lastError = null;
        this._notify();
        return true;
    }

    async _deactivate(reason, {countFailures = true} = {}) {
        this._inactiveReason = reason;
        const baseline = this._baselineTransform;
        const applied = this._appliedTransform;
        const needRestore = applied !== null && baseline !== null && applied !== baseline;

        let restoreFailed = false;
        if (needRestore) {
            try {
                await this._restoreBaseline();
            } catch (e) {
                restoreFailed = true;
                if (countFailures && !this._destroyed)
                    this._recordFailure('restore', e);
                else
                    this._recordError('restore', e);
            }
        }
        if (this._claimed) {
            try {
                await this._releaseAccelerometer();
            } catch (e) {
                if (countFailures && !this._destroyed)
                    this._recordFailure('release', e);
                else
                    this._recordError('release', e);
            }
            this._claimed = false;
        }
        this._unsubscribeOrientationNow();
        this._active = false;
        if (needRestore && !restoreFailed)
            this._appliedTransform = baseline;
        this._notify();
    }

    async _restoreBaseline() {
        const state = await this._getCurrentState();
        const built = buildTemporaryRotation(state, this._baselineTransform);
        if (built.error)
            throw new Error(built.error);
        await this._applyMonitorsConfig(built.params);
        this._appliedTransform = this._baselineTransform;
    }

    async _safeRelease() {
        try {
            await this._releaseAccelerometer();
        } catch (e) {
            this._recordError('release', e);
        }
    }

    _unsubscribeOrientationNow() {
        const unsubscribe = this._unsubscribeOrientation;
        this._unsubscribeOrientation = null;
        if (!unsubscribe)
            return;
        try {
            unsubscribe();
        } catch (e) {
            this._log(`[surface-rotation-manager] rotation unsubscribe failed: ${errorMessage(e)}`);
        }
    }

    _recordFailure(phase, error) {
        const message = errorMessage(error);
        this._lastError = `${phase}: ${message}`;
        this._failureCount += 1;
        this._log(`[surface-rotation-manager] rotation route B ${phase} failed `
            + `(${this._failureCount}/${FAILURE_LIMIT}): ${message}`);
        if (this._failureCount >= FAILURE_LIMIT && !this._stoppedReason)
            this._stoppedReason = 'failure-limit';
    }

    _recordError(phase, error) {
        const message = errorMessage(error);
        this._lastError = `${phase}: ${message}`;
        this._log(`[surface-rotation-manager] rotation route B ${phase} failed: ${message}`);
    }

    _notify() {
        if (this._destroyed)
            return;
        try {
            this._onStateChange(this.getStatus());
        } catch (e) {
            this._log(`[surface-rotation-manager] rotation state callback failed: ${errorMessage(e)}`);
        }
    }

    _bus() {
        return this._sensorBus ?? Gio.DBus.system;
    }

    _callSensor(method) {
        return new Promise((resolve, reject) => {
            try {
                this._bus().call(
                    SENSOR_BUS, SENSOR_PATH, SENSOR_IFACE, method, null, null,
                    Gio.DBusCallFlags.NONE, SENSOR_CALL_TIMEOUT_MS, null,
                    (conn, res) => {
                        try {
                            conn.call_finish(res);
                            resolve();
                        } catch (e) {
                            reject(e);
                        }
                    });
            } catch (e) {
                reject(e);
            }
        });
    }

    _readOrientation() {
        return new Promise((resolve, reject) => {
            try {
                this._bus().call(
                    SENSOR_BUS, SENSOR_PATH, PROPS_IFACE, 'Get',
                    new GLib.Variant('(ss)', [SENSOR_IFACE, 'AccelerometerOrientation']),
                    new GLib.VariantType('(v)'),
                    Gio.DBusCallFlags.NONE, SENSOR_CALL_TIMEOUT_MS, null,
                    (conn, res) => {
                        try {
                            const reply = conn.call_finish(res);
                            let inner = reply.get_child_value(0);
                            while (inner.get_type_string() === 'v')
                                inner = inner.get_variant();
                            resolve(inner.get_string()[0]);
                        } catch (e) {
                            reject(e);
                        }
                    });
            } catch (e) {
                reject(e);
            }
        });
    }

    _defaultSubscribeOrientation(callback) {
        const bus = this._bus();
        let id = 0;
        try {
            id = bus.signal_subscribe(
                SENSOR_BUS, PROPS_IFACE, 'PropertiesChanged', SENSOR_PATH, null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    try {
                        const changed = params.get_child_value(1);
                        for (let i = 0; i < changed.n_children(); i++) {
                            const entry = changed.get_child_value(i);
                            if (entry.get_child_value(0).get_string()[0] !== 'AccelerometerOrientation')
                                continue;
                            let inner = entry.get_child_value(1);
                            while (inner.get_type_string() === 'v')
                                inner = inner.get_variant();
                            if (inner.get_type_string() === 's')
                                callback(inner.get_string()[0]);
                            break;
                        }
                    } catch (e) {
                        this._log(`[surface-rotation-manager] rotation signal parse failed: ${errorMessage(e)}`);
                    }
                });
        } catch (e) {
            throw new Error(`subscribe failed: ${errorMessage(e)}`);
        }
        return () => {
            if (!id)
                return;
            try {
                bus.signal_unsubscribe(id);
            } catch (e) {
                this._log(`[surface-rotation-manager] rotation signal unsubscribe failed: ${errorMessage(e)}`);
            }
            id = 0;
        };
    }

    _sessionBus() {
        return this._sessionConnection ?? Gio.DBus.session;
    }

    _defaultGetCurrentState() {
        return new Promise((resolve, reject) => {
            try {
                this._sessionBus().call(
                    DISPLAY_BUS, DISPLAY_PATH, DISPLAY_IFACE, 'GetCurrentState',
                    null, STATE_TYPE,
                    Gio.DBusCallFlags.NONE, DISPLAY_CALL_TIMEOUT_MS, null,
                    (conn, res) => {
                        try {
                            const reply = conn.call_finish(res);
                            resolve({
                                serial: reply.get_child_value(0).get_uint32(),
                                monitors: reply.get_child_value(1),
                                logical: reply.get_child_value(2),
                                properties: reply.get_child_value(3),
                            });
                        } catch (e) {
                            reject(e);
                        }
                    });
            } catch (e) {
                reject(e);
            }
        });
    }

    _defaultApplyMonitorsConfig(params) {
        return new Promise((resolve, reject) => {
            try {
                this._sessionBus().call(
                    DISPLAY_BUS, DISPLAY_PATH, DISPLAY_IFACE, 'ApplyMonitorsConfig',
                    params, null,
                    Gio.DBusCallFlags.NONE, DISPLAY_CALL_TIMEOUT_MS, null,
                    (conn, res) => {
                        try {
                            conn.call_finish(res);
                            resolve();
                        } catch (e) {
                            reject(e);
                        }
                    });
            } catch (e) {
                reject(e);
            }
        });
    }
}
