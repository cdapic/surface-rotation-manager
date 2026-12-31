// 顶栏图标与下拉菜单。只渲染与路由回调，不含探测逻辑、不直接碰 D-Bus。
// 菜单分两层：一级只放状态结论 + 一句动作引导 + 操作；四层指标收进「诊断详情」子菜单（图标示状态类型，文字给层名与取值）。
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {HealthState, computeHealth, describeLayerIcons, describeLayers, stateLabel} from './healthModel.js';

const DETAIL_KEYS = ['hardware', 'sensor', 'mutter', 'policy', 'lock', 'routeB'];
const DETAIL_LABELS = Object.freeze({
    hardware: '加速度计',
    sensor: '方向数据',
    mutter: 'Mutter 管理',
    policy: '策略',
    lock: '方向锁定',
    routeB: '路线 B',
});
const ROUTE_B_REASONS = Object.freeze({
    'session-mode': '非用户会话',
    'screen-locked': '屏幕已锁定',
    'broken-hardware': '无加速度计',
    'broken-sensor': '传感器无输出',
    'mutter-managed': '原生',
    'orientation-locked': '方向已锁定',
    'touch-mode': '非 A 闸门态',
    'claim-failed': '认领失败',
    'apply-failed': '应用旋转失败',
    'state-failed': '读取显示状态失败',
    'orientation-failed': '读取方向失败',
    'subscribe-failed': '订阅方向失败',
    'multi-monitor': '多显示器未启用',
    'no-monitor': '无显示器',
    'failure-limit': '连续失败已停用',
    'destroyed': '已停用',
    'not-evaluated': '未评估',
});
const STATUS_LABELS = Object.freeze({
    success: '成功',
    partial: '部分成功',
    failure: '失败',
    skipped: '跳过',
});
const ACTION_LABELS = Object.freeze({
    reclaimAccelerometer: '重新认领加速度计',
    restartSensorProxy: '重启传感器代理',
    toggleAutoRotate: '自动旋转',
});

function describeRouteB(rotationStatus, snapshot) {
    if (rotationStatus?.active)
        return {text: '接管中', icon: 'rotation-allowed-symbolic', active: true};
    if (snapshot?.mutter?.state === 'managed')
        return {text: '原生', icon: 'object-select-symbolic', active: false};
    const stopped = rotationStatus?.stoppedReason;
    if (stopped) {
        const label = ROUTE_B_REASONS[stopped] ?? stopped;
        return {text: `未启用（${label}）`, icon: 'rotation-locked-symbolic', active: false};
    }
    const reason = rotationStatus?.reason ?? 'not-evaluated';
    if (reason === 'mutter-managed')
        return {text: '原生', icon: 'object-select-symbolic', active: false};
    const label = ROUTE_B_REASONS[reason] ?? reason;
    return {text: `未启用（${label}）`, icon: 'rotation-locked-symbolic', active: false};
}

export class Indicator {
    constructor(callbacks = {}) {
        this._callbacks = callbacks;
        this._button = null;
        this._icon = null;
        this._statusItem = null;
        this._guidanceItem = null;
        this._touchpadWarningItem = null;
        this._touchpadFixItem = null;
        this._touchpadCommand = null;
        this._detailsItem = null;
        this._detailItems = {};
        this._autoRotateItem = null;
        this._reclaimItem = null;
        this._restartItem = null;
        this._copyItem = null;
        this._resultItem = null;
        this._syncingAutoRotate = false;
        this._remaining = {reclaimAccelerometer: 3, restartSensorProxy: 3};
        this._openId = 0;
    }

    enable(box = 'right') {
        const panelBox = box === 'left' ? 'left' : 'right';
        this._button = new PanelMenu.Button(0.0, 'Surface Rotation Manager', false);
        const boxLayout = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({
            icon_name: 'preferences-system-symbolic',
            style_class: 'system-status-icon',
        });
        boxLayout.add_child(this._icon);
        this._button.add_child(boxLayout);

        const menu = this._button.menu;

        this._statusItem = new PopupMenu.PopupImageMenuItem('', 'preferences-system-symbolic', {reactive: false});
        menu.addMenuItem(this._statusItem);

        this._guidanceItem = new PopupMenu.PopupMenuItem('', {reactive: false});
        this._guidanceItem.label.clutter_text.line_wrap = true;
        this._guidanceItem.label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._guidanceItem.label.set_width(320);
        this._guidanceItem.visible = false;
        menu.addMenuItem(this._guidanceItem);

        this._touchpadWarningItem = new PopupMenu.PopupImageMenuItem(
            '触摸板：多点触控退化（仅单指）', 'dialog-warning-symbolic', {reactive: false});
        this._touchpadWarningItem.visible = false;
        menu.addMenuItem(this._touchpadWarningItem);

        this._touchpadFixItem = new PopupMenu.PopupMenuItem('复制触摸板修复命令');
        this._touchpadFixItem.visible = false;
        this._touchpadFixItem.connect('activate', () => {
            this._callbacks.onCopyTouchpadFix?.(this._touchpadCommand);
        });
        menu.addMenuItem(this._touchpadFixItem);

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

        this._restartItem = new PopupMenu.PopupMenuItem('重启传感器代理');
        this._restartItem.connect('activate', () => {
            this._callbacks.onRestartSensorProxy?.();
        });
        menu.addMenuItem(this._restartItem);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._detailsItem = new PopupMenu.PopupSubMenuMenuItem('诊断详情', false);
        this._detailItems = {};
        for (const key of DETAIL_KEYS) {
            const item = new PopupMenu.PopupImageMenuItem(DETAIL_LABELS[key], 'preferences-system-symbolic', {reactive: false});
            this._detailItems[key] = item;
            this._detailsItem.menu.addMenuItem(item);
        }
        menu.addMenuItem(this._detailsItem);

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

        this._openId = menu.connect('open-state-changed', (_menu, isOpen) => {
            if (isOpen)
                this._callbacks.onOpen?.();
        });

        Main.panel.addToStatusArea('surface-rotation-manager', this._button, 1, panelBox);
    }

    refresh(snapshot, health, touchpad = null, rotationStatus = null) {
        if (!this._button || !health)
            return;
        const routeB = describeRouteB(rotationStatus, snapshot);
        const limitedByRouteB = routeB.active && health.state === HealthState.LIMITED_BY_POLICY;
        const iconName = limitedByRouteB ? routeB.icon : health.iconName;
        this._icon.icon_name = iconName;
        this._statusItem.setIcon(iconName);
        this._statusItem.label.set_text(
            limitedByRouteB ? `${stateLabel(health.state)}（路线 B 接管）` : stateLabel(health.state));

        let guidance = health.suggestion ?? '';
        // 路线 B 接管时不再引导用户拔掉 Type Cover。
        if (limitedByRouteB)
            guidance = '路线 B 已接管，由扩展按方向自行旋转屏幕。';
        this._guidanceItem.label.set_text(guidance);
        this._guidanceItem.visible = Boolean(guidance);

        const tp = touchpad ?? snapshot?.touchpad ?? null;
        const touchpadDegraded = tp?.state === 'degraded';
        this._touchpadCommand = touchpadDegraded ? (tp.command ?? null) : null;
        this._touchpadWarningItem.visible = touchpadDegraded;
        this._touchpadFixItem.visible = touchpadDegraded;

        const layers = describeLayers(snapshot);
        const icons = describeLayerIcons(snapshot);
        const detailText = {
            hardware: `${DETAIL_LABELS.hardware}：${layers.hardware}`,
            sensor: `${DETAIL_LABELS.sensor}：${layers.sensor}`,
            mutter: `${DETAIL_LABELS.mutter}：${layers.mutter}`,
            policy: `${DETAIL_LABELS.policy}：${layers.policy}`,
            lock: `${DETAIL_LABELS.lock}：${layers.lock}`,
            routeB: `${DETAIL_LABELS.routeB}：${routeB.text}`,
        };
        const detailIcons = {...icons, routeB: routeB.icon};
        for (const key of DETAIL_KEYS) {
            const item = this._detailItems[key];
            if (!item)
                continue;
            item.label.set_text(detailText[key]);
            item.setIcon(detailIcons[key]);
        }

        const autoOn = snapshot?.policy?.lock === false;
        this._syncingAutoRotate = true;
        try {
            this._autoRotateItem.setToggleState(autoOn);
        } finally {
            this._syncingAutoRotate = false;
        }
    }

    updateRemaining(action, remaining) {
        this._remaining[action] = remaining;
        const item = action === 'reclaimAccelerometer'
            ? this._reclaimItem
            : action === 'restartSensorProxy' ? this._restartItem : null;
        if (!item)
            return;
        let suffix = '';
        if (remaining <= 0)
            suffix = '（已达本会话上限）';
        else if (remaining < 3)
            suffix = `（本会话剩 ${remaining} 次）`;
        item.label.set_text(`${ACTION_LABELS[action]}${suffix}`);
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
            text += `（${stateLabel(beforeState)} → ${stateLabel(afterState)}）`;
        }
        if (result.detail)
            text += `\n${result.detail}`;
        if (result.nextSuggestion && result.nextSuggestion !== result.detail)
            text += `\n建议：${result.nextSuggestion}`;
        this._resultItem.label.set_text(text);
        this._resultItem.visible = true;
    }

    showCopyResult(ok, message) {
        if (!this._resultItem)
            return;
        this._resultItem.label.set_text(ok ? `诊断报告已复制（${message}）` : `复制失败：${message}`);
        this._resultItem.visible = true;
    }

    showTouchpadFixCopied() {
        if (!this._resultItem)
            return;
        this._resultItem.label.set_text('触摸板修复命令已复制');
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
        this._statusItem = null;
        this._guidanceItem = null;
        this._touchpadWarningItem = null;
        this._touchpadFixItem = null;
        this._touchpadCommand = null;
        this._detailsItem = null;
        this._detailItems = {};
        this._autoRotateItem = null;
        this._reclaimItem = null;
        this._restartItem = null;
        this._copyItem = null;
        this._resultItem = null;
        this._openId = 0;
    }
}
