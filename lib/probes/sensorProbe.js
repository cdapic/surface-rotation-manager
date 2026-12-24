// 只读探测：系统总线 net.hadess.SensorProxy。不得 Claim/Release。
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS_NAME = 'net.hadess.SensorProxy';
const OBJECT_PATH = '/net/hadess/SensorProxy';
const INTERFACE = 'net.hadess.SensorProxy';
const DEFAULT_STALE_MS = 60000;

export class SensorProbe {
    constructor({onChange = () => {}, staleThresholdMs = DEFAULT_STALE_MS, bus = null, now = null} = {}) {
        this._onChange = onChange;
        this._staleThresholdMs = staleThresholdMs;
        this._bus = bus ?? Gio.DBus.system;
        this._now = now ?? (() => GLib.get_monotonic_time() / 1000);
        this._watchId = 0;
        this._signalId = 0;
        this._lastValue = null;
        this._lastChangeAtMs = null;
    }

    enable() {
        try {
            this._watchId = Gio.bus_watch_name(
                Gio.BusType.SYSTEM, BUS_NAME, Gio.BusNameWatcherFlags.NONE,
                () => this._onChange(), () => this._onChange());
        } catch (e) {
            console.error(`[surface-rotation-manager] sensor bus watch failed: ${e.message}`);
        }
        try {
            this._signalId = this._bus.signal_subscribe(
                BUS_NAME, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                OBJECT_PATH, null, Gio.DBusSignalFlags.NONE,
                () => this._onChange());
        } catch (e) {
            console.error(`[surface-rotation-manager] sensor signal subscribe failed: ${e.message}`);
        }
    }

    async probe() {
        const nowMs = this._now();
        let props;
        try {
            props = await this._getAll();
        } catch (e) {
            return {
                hardware: {state: 'unknown', error: e.message},
                sensor: {state: 'unknown', value: null, ageMs: null, error: e.message},
            };
        }

        if (!('HasAccelerometer' in props)) {
            return {
                hardware: {state: 'unknown'},
                sensor: {state: 'unknown', value: null, ageMs: null},
            };
        }
        if (props.HasAccelerometer !== true) {
            this._lastValue = null;
            this._lastChangeAtMs = null;
            return {
                hardware: {state: 'absent'},
                sensor: {state: 'unknown', value: null, ageMs: null},
            };
        }

        let value = props.AccelerometerOrientation;
        if (value && typeof value === 'object' && typeof value.deepUnpack === 'function')
            value = value.deepUnpack();
        if (typeof value !== 'string' || value.length === 0) {
            this._lastValue = null;
            this._lastChangeAtMs = null;
            return {
                hardware: {state: 'present'},
                sensor: {state: 'silent', value: null, ageMs: null},
            };
        }

        if (this._lastValue !== value || this._lastChangeAtMs === null) {
            this._lastValue = value;
            this._lastChangeAtMs = nowMs;
        }
        const ageMs = nowMs - this._lastChangeAtMs;
        const state = ageMs >= this._staleThresholdMs ? 'stale' : 'live';
        return {
            hardware: {state: 'present'},
            sensor: {state, value: this._lastValue, ageMs},
        };
    }

    _getAll() {
        return new Promise((resolve, reject) => {
            try {
                this._bus.call(
                    BUS_NAME, OBJECT_PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
                    new GLib.Variant('(s)', [INTERFACE]),
                    new GLib.VariantType('(a{sv})'),
                    Gio.DBusCallFlags.NO_AUTO_START, 1500, null,
                    (bus, res) => {
                        try {
                            const reply = bus.call_finish(res);
                            const unpacked = reply.recursiveUnpack();
                            resolve(unpacked[0] ?? {});
                        } catch (e) {
                            reject(e);
                        }
                    });
            } catch (e) {
                reject(e);
            }
        });
    }

    destroy() {
        if (this._watchId) {
            try {
                Gio.bus_unwatch_name(this._watchId);
            } catch (e) {
                console.error(`[surface-rotation-manager] sensor unwatch failed: ${e.message}`);
            }
            this._watchId = 0;
        }
        if (this._signalId && this._bus) {
            try {
                this._bus.signal_unsubscribe(this._signalId);
            } catch (e) {
                console.error(`[surface-rotation-manager] sensor unsubscribe failed: ${e.message}`);
            }
            this._signalId = 0;
        }
        this._lastValue = null;
        this._lastChangeAtMs = null;
    }
}
