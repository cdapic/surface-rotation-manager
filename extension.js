import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {computeHealth} from './lib/healthModel.js';
import {SensorProbe} from './lib/probes/sensorProbe.js';
import {MutterProbe} from './lib/probes/mutterProbe.js';
import {PolicyProbe} from './lib/probes/policyProbe.js';
import {TouchpadProbe} from './lib/probes/touchpadProbe.js';
import {DiagnosticsCollector} from './lib/diagnostics.js';
import {RecoveryController} from './lib/recovery.js';
import {PrivilegedActions} from './lib/privileged.js';
import {RotationController} from './lib/rotationController.js';
import {Indicator} from './lib/indicator.js';

const FALLBACK_INTERVAL_S = 60;
const LOCK_SCHEMA = 'org.gnome.settings-daemon.peripherals.touchscreen';

export default class SurfaceRotationManagerExtension extends Extension {
    enable() {
        this._destroyed = false;
        this._refreshing = false;
        this._refreshAgain = false;
        this._lastHealthState = null;
        this._snapshot = null;
        this._touchpad = null;
        this._rotationController = null;
        this._timerId = 0;
        this._idleId = 0;
        this._sleepSignalId = 0;
        this._sessionModeSignalId = 0;
        this._seat = null;

        try {
            this._seat = global.stage.context.get_backend().get_default_seat();
        } catch (e) {
            console.error(`[surface-rotation-manager] seat unavailable: ${e.message}`);
        }

        this._settings = new Gio.Settings({schema_id: LOCK_SCHEMA});
        this._extensionSettings = null;
        this._panelPositionSignalId = 0;
        try {
            this._extensionSettings = this.getSettings();
        } catch (e) {
            // schema 未编译时不能让整个扩展失效，按默认位置继续运行
            console.error(`[surface-rotation-manager] extension settings unavailable: ${e.message}`);
        }
        this._sensorProbe = new SensorProbe({onChange: () => this._scheduleRefresh()});
        this._mutterProbe = new MutterProbe({onChange: () => this._scheduleRefresh()});
        this._touchpadProbe = new TouchpadProbe();
        this._policyProbe = new PolicyProbe({
            seat: this._seat,
            settings: this._settings,
            onChange: () => this._scheduleRefresh(),
        });
        this._diagnostics = new DiagnosticsCollector({
            getPointerDevices: () => this._getPointerDevices(),
        });
        this._privileged = new PrivilegedActions({log: msg => console.log(msg)});
        this._recovery = new RecoveryController({
            settings: this._settings,
            probe: () => this._probeSnapshot(),
            getSnapshot: () => this._snapshot,
            privileged: this._privileged,
            log: msg => console.log(msg),
        });
        this._rotationController = new RotationController({
            log: msg => console.log(msg),
            onStateChange: () => this._renderIndicator(),
        });
        this._sensorProbe.enable();
        this._mutterProbe.enable();
        this._policyProbe.enable();
        this._createIndicator();
        if (this._extensionSettings) {
            this._panelPositionSignalId = this._extensionSettings.connect(
                'changed::panel-position',
                () => this._onPanelPositionChanged());
        }
        this._sleepSignalId = this._subscribeSleep();
        try {
            this._sessionModeSignalId = Main.sessionMode.connect('updated', () => {
                if (this._destroyed)
                    return;
                this._updateRotationController();
                this._renderIndicator();
            });
        } catch (e) {
            console.error(`[surface-rotation-manager] session mode watch failed: ${e.message}`);
            this._sessionModeSignalId = 0;
        }
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, FALLBACK_INTERVAL_S, () => {
            this._refresh('fallback');
            return GLib.SOURCE_CONTINUE;
        });
        this._scheduleRefresh();
        console.log('[surface-rotation-manager] enabled');
    }

    disable() {
        this._destroyed = true;
        if (this._idleId) {
            GLib.Source.remove(this._idleId);
            this._idleId = 0;
        }
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
        if (this._sleepSignalId) {
            try {
                Gio.DBus.system.signal_unsubscribe(this._sleepSignalId);
            } catch (e) {
                console.error(`[surface-rotation-manager] sleep unsubscribe failed: ${e.message}`);
            }
            this._sleepSignalId = 0;
        }
        if (this._panelPositionSignalId) {
            try {
                this._extensionSettings?.disconnect(this._panelPositionSignalId);
            } catch (e) {
                console.error(`[surface-rotation-manager] settings disconnect failed: ${e.message}`);
            }
            this._panelPositionSignalId = 0;
        }
        if (this._sessionModeSignalId) {
            try {
                Main.sessionMode.disconnect(this._sessionModeSignalId);
            } catch (e) {
                console.error(`[surface-rotation-manager] session mode disconnect failed: ${e.message}`);
            }
            this._sessionModeSignalId = 0;
        }
        try {
            this._rotationController?.destroy();
        } catch (e) {
            console.error(`[surface-rotation-manager] rotation destroy failed: ${e.message}`);
        }
        this._recovery?.destroy();
        this._sensorProbe?.destroy();
        this._mutterProbe?.destroy();
        this._policyProbe?.destroy();
        this._indicator?.disable();
        this._privileged = null;
        this._recovery = null;
        this._sensorProbe = null;
        this._mutterProbe = null;
        this._policyProbe = null;
        this._touchpadProbe = null;
        this._rotationController = null;
        this._indicator = null;
        this._diagnostics = null;
        this._settings = null;
        this._extensionSettings = null;
        this._snapshot = null;
        this._touchpad = null;
        this._seat = null;
        this._lastHealthState = null;
        this._panelPositionSignalId = 0;
        console.log('[surface-rotation-manager] disabled');
    }

    _getPanelPosition() {
        if (!this._extensionSettings)
            return 'right';
        const value = this._extensionSettings.get_string('panel-position');
        return value === 'left' || value === 'right' ? value : 'right';
    }

    _createIndicator() {
        this._indicator = new Indicator({
            onOpen: () => this._refresh('menu-open'),
            onCopyDiagnostics: () => this._copyDiagnostics(),
            onCopyTouchpadFix: command => this._copyTouchpadFix(command),
            onSetAutoRotate: enabled => this._runAction(() => this._recovery?.setAutoRotate(enabled)),
            onReclaimAccelerometer: () => this._runAction(() => this._recovery?.reclaimAccelerometer()),
            onRestartSensorProxy: () => this._runAction(() => this._recovery?.restartSensorProxy()),
        });
        this._indicator.enable(this._getPanelPosition());
        if (this._snapshot) {
            const health = computeHealth(this._snapshot);
            this._indicator.refresh(this._snapshot, health, this._touchpad, this._rotationStatus());
        }
        this._updateRemaining();
    }

    _rotationStatus() {
        return this._rotationController?.getStatus() ?? null;
    }

    _renderIndicator() {
        if (this._destroyed || !this._indicator || !this._snapshot)
            return;
        const health = computeHealth(this._snapshot);
        this._indicator.refresh(this._snapshot, health, this._touchpad, this._rotationStatus());
    }

    _rotationInput(snapshot, health) {
        const sessionMode = Main.sessionMode?.currentMode ?? 'user';
        const screenLocked = sessionMode === 'unlock-dialog'
            || Main.sessionMode?.isLocked === true;
        return {
            sessionMode,
            screenLocked,
            healthState: health.state,
            sensor: {
                hasAccelerometer: snapshot?.hardware?.state === 'present',
                state: snapshot?.sensor?.state ?? 'unknown',
            },
            mutter: {managed: snapshot?.mutter?.state === 'managed'},
            policy: {
                lock: snapshot?.policy?.lock,
                touchMode: snapshot?.policy?.touchMode,
            },
        };
    }

    _updateRotationController(snapshot = this._snapshot, health = null) {
        if (this._destroyed || !this._rotationController || !snapshot)
            return;
        const resolvedHealth = health ?? computeHealth(snapshot);
        const input = this._rotationInput(snapshot, resolvedHealth);
        Promise.resolve(this._rotationController.update(input)).catch(e => {
            console.error(`[surface-rotation-manager] rotation update failed: ${e.message}`);
        });
    }

    _rebuildIndicator() {
        // GNOME Shell 不允许同 role 重复 addToStatusArea，先销毁旧图标再按新位置重建
        this._indicator?.disable();
        this._indicator = null;
        this._createIndicator();
    }

    _onPanelPositionChanged() {
        if (this._destroyed)
            return;
        this._rebuildIndicator();
    }

    _subscribeSleep() {
        try {
            return Gio.DBus.system.signal_subscribe(
                'org.freedesktop.login1',
                'org.freedesktop.login1.Manager',
                'PrepareForSleep',
                '/org/freedesktop/login1',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    let start = null;
                    try {
                        start = params.deepUnpack()[0];
                    } catch {
                        start = null;
                    }
                    if (start === true) {
                        console.log('[surface-rotation-manager] prepare for sleep');
                        return;
                    }
                    console.log('[surface-rotation-manager] resumed: immediate refresh');
                    this._scheduleRefresh();
                });
        } catch (e) {
            console.error(`[surface-rotation-manager] sleep signal subscribe failed: ${e.message}`);
            return 0;
        }
    }

    _scheduleRefresh() {
        if (this._destroyed || this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idleId = 0;
            this._refresh('event');
            return GLib.SOURCE_REMOVE;
        });
    }

    async _probeSnapshot() {
        const [sensorResult, touchpadResult] = await Promise.all([
            this._sensorProbe.probe(),
            this._touchpadProbe.probe(),
        ]);
        const mutterResult = this._mutterProbe.probe();
        const policyResult = this._policyProbe.probe();
        return {
            hardware: sensorResult.hardware,
            sensor: sensorResult.sensor,
            mutter: mutterResult,
            policy: policyResult,
            touchpad: touchpadResult,
        };
    }

    _refresh(reason) {
        if (this._destroyed)
            return;
        if (this._refreshing) {
            this._refreshAgain = true;
            return;
        }
        this._refreshing = true;
        (async () => {
            try {
                const snapshot = await this._probeSnapshot();
                if (this._destroyed)
                    return;
                this._applySnapshot(snapshot, reason);
            } catch (e) {
                console.error(`[surface-rotation-manager] refresh failed: ${e.message}`);
                if (this._destroyed)
                    return;
                // 探测异常不覆盖上次有效层值，整体状态如实归入未知
                const previous = this._snapshot ?? {};
                const snapshot = {
                    hardware: previous.hardware ?? {state: 'unknown'},
                    sensor: previous.sensor ?? {state: 'unknown', value: null, ageMs: null},
                    mutter: previous.mutter ?? {state: 'unknown'},
                    policy: previous.policy ?? {state: 'unknown', lock: null, touchMode: null},
                    touchpad: previous.touchpad ?? {state: 'unknown', hidId: null, command: null},
                    probeError: true,
                };
                this._applySnapshot(snapshot, reason);
            } finally {
                this._refreshing = false;
                if (this._refreshAgain && !this._destroyed) {
                    this._refreshAgain = false;
                    this._scheduleRefresh();
                }
            }
        })();
    }

    _applySnapshot(snapshot, reason) {
        this._snapshot = snapshot;
        this._touchpad = snapshot.touchpad ?? null;
        const health = computeHealth(snapshot);
        this._indicator.refresh(snapshot, health, this._touchpad, this._rotationStatus());
        this._updateRemaining();
        this._updateRotationController(snapshot, health);
        if (health.state !== this._lastHealthState) {
            const summary = [
                `hardware=${snapshot.hardware?.state ?? 'unknown'}`,
                `sensor=${snapshot.sensor?.state ?? 'unknown'}`,
                `mutter=${snapshot.mutter?.state ?? 'unknown'}`,
                `policy=${snapshot.policy?.state ?? 'unknown'}`,
                `lock=${snapshot.policy?.lock ?? 'unknown'}`,
            ].join(' ');
            console.log(`[surface-rotation-manager] state: ${this._lastHealthState ?? 'none'} -> ${health.state} (${reason}; ${summary})`);
            this._lastHealthState = health.state;
        }
    }

    _updateRemaining() {
        if (!this._indicator || !this._recovery)
            return;
        this._indicator.updateRemaining('reclaimAccelerometer', this._recovery.getRemainingCount('reclaimAccelerometer'));
        this._indicator.updateRemaining('restartSensorProxy', this._recovery.getRemainingCount('restartSensorProxy'));
    }

    async _runAction(run) {
        if (this._destroyed || !run)
            return;
        try {
            const result = await run();
            if (this._destroyed || !result)
                return;
            if (result.after)
                this._applySnapshot(result.after, 'recovery');
            this._updateRemaining();
            this._indicator.showActionResult(result);
        } catch (e) {
            console.error(`[surface-rotation-manager] action failed: ${e.message}`);
            if (!this._destroyed) {
                this._indicator.showActionResult({
                    action: 'recovery',
                    status: 'failure',
                    detail: e.message,
                    before: null,
                    after: null,
                    nextSuggestion: '请复制诊断报告。',
                });
            }
        }
    }

    async _copyDiagnostics() {
        try {
            const snapshot = this._snapshot ?? {
                hardware: {state: 'unknown'},
                sensor: {state: 'unknown', value: null, ageMs: null},
                mutter: {state: 'unknown'},
                policy: {state: 'unknown', lock: null, touchMode: null},
            };
            const health = computeHealth(snapshot);
            const text = await this._diagnostics.collect(snapshot, health, this._rotationStatus());
            if (this._destroyed)
                return;
            this._indicator.copyToClipboard(text);
            this._indicator.showCopyResult(true, `${text.length} 字符`);
        } catch (e) {
            console.error(`[surface-rotation-manager] diagnostics failed: ${e.message}`);
            if (!this._destroyed)
                this._indicator.showCopyResult(false, e.message);
        }
    }

    _copyTouchpadFix(command = null) {
        if (this._destroyed)
            return;
        const fix = command ?? this._snapshot?.touchpad?.command ?? null;
        if (!fix)
            return;
        this._indicator.copyToClipboard(fix);
        this._indicator.showTouchpadFixCopied();
    }

    _getPointerDevices() {
        if (!this._seat)
            return [];
        const pointerTypes = new Set([
            Clutter.InputDeviceType.POINTER_DEVICE,
            Clutter.InputDeviceType.TOUCHPAD_DEVICE,
        ]);
        return this._seat.list_devices()
            .filter(device => pointerTypes.has(device.get_device_type()))
            .map(device => {
                const name = device.name ?? '?';
                const type = device.get_device_type();
                return `${name} (type=${type})`;
            });
    }
}
