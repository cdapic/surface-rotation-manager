// 顶栏图标与下拉菜单。只渲染与路由回调，不含探测逻辑、不直接碰 D-Bus。
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {computeHealth, describeLayers, stateLabel} from './healthModel.js';

const ROW_KEYS = ['state', 'hardware', 'sensor', 'mutter', 'policy', 'lock'];
const STATUS_LABELS = Object.freeze({
    success: '成功',
    partial: '部分成功',
    failure: '失败',
    skipped: '跳过',
});
const ACTION_LABELS = Object.freeze({
    reclaimAccelerometer: '重新认领加速度计',
    toggleAutoRotate: '自动旋转',
});

export class Indicator {
    constructor(callbacks = {}) {
        this._callbacks = callbacks;
        this._button = null;
        this._icon = null;
        this._rows = {};
        this._autoRotateItem = null;
        this._reclaimItem = null;
        this._copyItem = null;
        this._resultItem = null;
        this._guidanceItem = null;
        this._syncingAutoRotate = false;
        this._reclaimRemaining = 3;
        this._openId = 0;
    }

    enable() {
        this._button = new PanelMenu.Button(0.0, 'Surface Rotation Manager', false);
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({
            icon_name: 'preferences-system-symbolic',
            style_class: 'system-status-icon',
        });
        box.add_child(this._icon);
        this._button.add_child(box);

        const menu = this._button.menu;
        this._rows = {};
        for (const key of ROW_KEYS) {
            const item = new PopupMenu.PopupMenuItem('', {reactive: false});
            menu.addMenuItem(item);
            this._rows[key] = item;
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._autoRotateItem = new PopupMenu.PopupSwitchMenuItem('自动旋转', true);
        this._autoRotateItem.connect('toggled', (_item, state) => {
            if (!this._syncingAutoRotate)
                this._callbacks.onSetAutoRotate?.(state);
        });
        menu.addMenuItem(this._autoRotateItem);

        this._reclaimItem = new PopupMenu.PopupMenuItem('重新认领加速度计');
        this._reclaimItem.connect('activate', () => {
            this._callbacks.onReclaimAccelerometer?.();
        });
        menu.addMenuItem(this._reclaimItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._copyItem = new PopupMenu.PopupMenuItem('复制诊断报告');
        this._copyItem.connect('activate', () => {
            this._callbacks.onCopyDiagnostics?.();
        });
        menu.addMenuItem(this._copyItem);

        this._resultItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._resultItem.label.clutter_text.line_wrap = true;
        this._resultItem.label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._resultItem.label.set_width(320);
        this._resultItem.visible = false;
        menu.addMenuItem(this._resultItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._guidanceItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._guidanceItem.label.clutter_text.line_wrap = true;
        this._guidanceItem.label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._guidanceItem.label.set_width(320);
        menu.addMenuItem(this._guidanceItem);

        this._openId = menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this._callbacks.onOpen?.();
        });

        Main.panel.addToStatusArea('surface-rotation-manager', this._button, 1, 'right');
    }

    refresh(snapshot, health) {
        if (!this._button || !health)
            return;
        this._icon.icon_name = health.iconName;
        const layers = describeLayers(snapshot);
        this._setText('state', `整体状态：${stateLabel(health.state)}`);
        this._setText('hardware', `加速度计：${layers.hardware}`);
        this._setText('sensor', `方向数据：${layers.sensor}`);
        this._setText('mutter', `Mutter 管理：${layers.mutter}`);
        this._setText('policy', `策略：${layers.policy}`);
        this._setText('lock', `方向锁定：${layers.lock}`);
        this._guidanceItem.label.set_text(health.suggestion ?? '');

        const autoOn = snapshot?.policy?.lock === false;
        this._syncingAutoRotate = true;
        try {
            this._autoRotateItem.setToggleState(autoOn);
        } finally {
            this._syncingAutoRotate = false;
        }
    }

    _setText(key, text) {
        const item = this._rows[key];
        if (item)
            item.label.set_text(text);
    }

    updateReclaimRemaining(remaining) {
        this._reclaimRemaining = remaining;
        if (!this._reclaimItem)
            return;
        let suffix = '';
        if (remaining <= 0)
            suffix = '（已达本会话上限）';
        else if (remaining < 3)
            suffix = `（本会话剩余 ${remaining} 次）`;
        this._reclaimItem.label.set_text(`重新认领加速度计${suffix}`);
    }

    showActionResult(result) {
        if (!this._resultItem || !result)
            return;
        const actionLabel = ACTION_LABELS[result.action] ?? result.action;
        const statusLabel = STATUS_LABELS[result.status] ?? result.status;
        let text = `${actionLabel}：${statusLabel}`;
        if (result.before && result.after) {
            const beforeState = computeHealth(result.before).state;
            const afterState = computeHealth(result.after).state;
            text += `（${beforeState} → ${afterState}）`;
        }
        if (result.detail)
            text += ` — ${result.detail}`;
        if (result.nextSuggestion)
            text += `；建议：${result.nextSuggestion}`;
        this._resultItem.label.set_text(text);
        this._resultItem.visible = true;
    }

    showCopyResult(ok, message) {
        if (!this._resultItem)
            return;
        this._resultItem.label.set_text(ok ? `诊断报告已复制（${message}）` : `复制失败：${message}`);
        this._resultItem.visible = true;
    }

    copyToClipboard(text) {
        const clipboard = St.Clipboard.get_default();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    }

    disable() {
        if (this._button) {
            if (this._openId) {
                try {
                    this._button.menu.disconnect(this._openId);
                } catch {
                    // 菜单可能已销毁
                }
            }
            this._button.destroy();
        }
        this._button = null;
        this._icon = null;
        this._rows = {};
        this._autoRotateItem = null;
        this._reclaimItem = null;
        this._copyItem = null;
        this._resultItem = null;
        this._guidanceItem = null;
        this._openId = 0;
    }
}
