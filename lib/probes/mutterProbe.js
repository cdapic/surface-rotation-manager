// 只读探测：Mutter 托管状态（panel_orientation_managed）。
// GNOME 51 的 Meta-51 typelib 不导出顶层 Meta.get_monitor_manager；
// 管理器从 shell 的 global.backend 获取（见 docs/00-baseline.md §5.1）。
export class MutterProbe {
    constructor({onChange = () => {}, backend = null} = {}) {
        this._onChange = onChange;
        this._backend = backend;
        this._manager = null;
        this._orientationManager = null;
        this._connections = [];
    }

    _getBackend() {
        if (this._backend)
            return this._backend;
        try {
            if (global.backend)
                return global.backend;
        } catch {
            // 回退到 stage 的 backend
        }
        return global.stage.context.get_backend();
    }

    enable() {
        try {
            const backend = this._getBackend();
            this._manager = backend.get_monitor_manager();
            if (this._manager)
                this._connect(this._manager, 'notify::panel-orientation-managed');
        } catch (e) {
            console.error(`[surface-rotation-manager] mutter monitor signal failed: ${e.message}`);
        }
        try {
            const backend = this._getBackend();
            this._orientationManager = backend.get_orientation_manager?.() ?? null;
            if (this._orientationManager) {
                this._connect(this._orientationManager, 'orientation-changed');
                this._connect(this._orientationManager, 'sensor-active');
            }
        } catch (e) {
            console.error(`[surface-rotation-manager] mutter orientation signal failed: ${e.message}`);
        }
    }

    _connect(object, signal) {
        try {
            const id = object.connect(signal, () => this._onChange());
            if (id)
                this._connections.push({object, id});
        } catch (e) {
            console.error(`[surface-rotation-manager] connect ${signal} failed: ${e.message}`);
        }
    }

    probe() {
        try {
            const manager = this._manager
                ?? this._getBackend().get_monitor_manager();
            const managed = manager.get_panel_orientation_managed();
            return {state: managed ? 'managed' : 'unmanaged'};
        } catch (e) {
            return {state: 'unknown', error: e.message};
        }
    }

    destroy() {
        for (const {object, id} of this._connections) {
            try {
                object.disconnect(id);
            } catch {
                // 对象可能已销毁
            }
        }
        this._connections = [];
        this._manager = null;
        this._orientationManager = null;
    }
}
