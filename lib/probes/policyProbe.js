// 只读探测：orientation-lock 与 touch-mode。
import Gio from 'gi://Gio';

const SCHEMA_ID = 'org.gnome.settings-daemon.peripherals.touchscreen';
const LOCK_KEY = 'orientation-lock';

export class PolicyProbe {
    constructor({seat = null, settings = null, onChange = () => {}} = {}) {
        this._seat = seat;
        this._settings = settings;
        this._onChange = onChange;
        this._ids = [];
        this._seatId = 0;
    }

    enable() {
        try {
            if (!this._settings)
                this._settings = new Gio.Settings({schema_id: SCHEMA_ID});
            const id = this._settings.connect(`changed::${LOCK_KEY}`, () => this._onChange());
            if (id)
                this._ids.push(id);
        } catch (e) {
            console.error(`[surface-rotation-manager] orientation-lock watch failed: ${e.message}`);
        }
        try {
            if (this._seat)
                this._seatId = this._seat.connect('notify::touch-mode', () => this._onChange());
        } catch (e) {
            console.error(`[surface-rotation-manager] touch-mode watch failed: ${e.message}`);
        }
    }

    probe() {
        let lock = null;
        let touchMode = null;
        try {
            if (!this._settings)
                this._settings = new Gio.Settings({schema_id: SCHEMA_ID});
            lock = this._settings.get_boolean(LOCK_KEY);
        } catch {
            lock = null;
        }
        try {
            if (this._seat) {
                const value = this._seat.get_touch_mode();
                if (typeof value === 'boolean')
                    touchMode = value;
            }
        } catch {
            touchMode = null;
        }

        let state;
        if (lock === null || touchMode === null)
            state = 'unknown';
        else if (touchMode === false)
            state = 'blocked-by-touch-mode';
        else if (lock)
            state = 'blocked-by-lock';
        else
            state = 'allowed';

        return {state, lock, touchMode};
    }

    destroy() {
        if (this._settings) {
            for (const id of this._ids) {
                try {
                    this._settings.disconnect(id);
                } catch {
                    // 已断开
                }
            }
        }
        this._ids = [];
        if (this._seat && this._seatId) {
            try {
                this._seat.disconnect(this._seatId);
            } catch {
                // 已断开
            }
        }
        this._seatId = 0;
        this._seat = null;
        this._settings = null;
    }
}
