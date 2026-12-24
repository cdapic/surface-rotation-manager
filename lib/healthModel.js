// 四层健康模型：状态定义、归并、图标与文案映射。纯函数，无副作用，可独立单测。
export const HealthState = Object.freeze({
    OK: 'S_OK',
    LIMITED_BY_POLICY: 'S_LIMITED_BY_POLICY',
    DEGRADED_CLAIM: 'S_DEGRADED_CLAIM',
    BROKEN_SENSOR: 'S_BROKEN_SENSOR',
    BROKEN_HARDWARE: 'S_BROKEN_HARDWARE',
    DEGRADED_UNKNOWN: 'S_DEGRADED_UNKNOWN',
});

export const LayerState = Object.freeze({
    hardware: Object.freeze(['present', 'absent', 'unknown']),
    sensor: Object.freeze(['live', 'stale', 'silent', 'unknown']),
    mutter: Object.freeze(['managed', 'unmanaged', 'unknown']),
    policy: Object.freeze(['allowed', 'blocked-by-touch-mode', 'blocked-by-lock', 'unknown']),
});

export const StateIcon = Object.freeze({
    [HealthState.OK]: 'object-select-symbolic',
    [HealthState.LIMITED_BY_POLICY]: 'rotation-locked-symbolic',
    [HealthState.DEGRADED_CLAIM]: 'dialog-warning-symbolic',
    [HealthState.BROKEN_SENSOR]: 'dialog-error-symbolic',
    [HealthState.BROKEN_HARDWARE]: 'computer-fail-symbolic',
    [HealthState.DEGRADED_UNKNOWN]: 'preferences-system-symbolic',
});

export const SENSOR_STALE_THRESHOLD_MS = 60000;

const STATE_LABELS = Object.freeze({
    [HealthState.OK]: '正常',
    [HealthState.LIMITED_BY_POLICY]: '策略限制（非故障）',
    [HealthState.DEGRADED_CLAIM]: '认领失败（可恢复）',
    [HealthState.BROKEN_SENSOR]: '传感器无方向输出',
    [HealthState.BROKEN_HARDWARE]: '未检测到加速度计',
    [HealthState.DEGRADED_UNKNOWN]: '状态未知',
});

const SUGGESTIONS = Object.freeze({
    [HealthState.OK]: '自动旋转正常工作。',
    [HealthState.OK + ':locked']: '自动旋转正常；方向当前已被手动锁定。',
    [HealthState.LIMITED_BY_POLICY]:
        '本机无 SW_TABLET_MODE 开关，GNOME 原生自动旋转需拔掉 Type Cover；重新认领不会解除该限制。',
    [HealthState.DEGRADED_CLAIM]:
        'Mutter 加速度计认领失败，已卡在不再重试的状态；重新认领加速度计可恢复。',
    [HealthState.DEGRADED_CLAIM + ':locked']:
        'Mutter 加速度计认领失败，已卡在不再重试的状态；重新认领可恢复且会保留当前方向锁定。',
    [HealthState.BROKEN_SENSOR]: '传感器存在但无方向数据输出；可重启传感器代理或复制诊断报告。',
    [HealthState.BROKEN_HARDWARE]: '未检测到加速度计；请复制诊断报告。',
    [HealthState.DEGRADED_UNKNOWN]: '探测不完整或失败，状态未知；稍后刷新或复制诊断报告。',
});

export function stateLabel(state) {
    return STATE_LABELS[state] ?? '状态未知';
}

export function isProblemState(state) {
    return state === HealthState.DEGRADED_CLAIM
        || state === HealthState.BROKEN_SENSOR
        || state === HealthState.BROKEN_HARDWARE;
}

export function computeHealth(snapshot) {
    const hw = snapshot?.hardware?.state ?? 'unknown';
    const sensor = snapshot?.sensor?.state ?? 'unknown';
    const mutter = snapshot?.mutter?.state ?? 'unknown';
    const policy = snapshot?.policy?.state ?? 'unknown';
    const locked = snapshot?.policy?.lock === true;

    let state;
    if (snapshot?.probeError === true)
        state = HealthState.DEGRADED_UNKNOWN;
    else if (hw === 'absent')
        state = HealthState.BROKEN_HARDWARE;
    else if (hw !== 'present')
        state = HealthState.DEGRADED_UNKNOWN;
    else if (sensor === 'silent')
        state = HealthState.BROKEN_SENSOR;
    else if (sensor !== 'live' && sensor !== 'stale')
        state = HealthState.DEGRADED_UNKNOWN;
    else if (mutter === 'managed')
        state = HealthState.OK;
    else if (mutter === 'unmanaged') {
        if (policy === 'blocked-by-touch-mode')
            state = HealthState.LIMITED_BY_POLICY;
        else if (policy === 'allowed' || policy === 'blocked-by-lock')
            state = HealthState.DEGRADED_CLAIM;
        else
            state = HealthState.DEGRADED_UNKNOWN;
    } else
        state = HealthState.DEGRADED_UNKNOWN;

    let suggestion = SUGGESTIONS[state];
    if (locked && SUGGESTIONS[state + ':locked'])
        suggestion = SUGGESTIONS[state + ':locked'];

    return {
        state,
        iconName: StateIcon[state],
        suggestion,
        locked,
        isProblem: isProblemState(state),
    };
}

// 供菜单渲染的逐层文案；缺失层按未知处理。
export function describeLayers(snapshot) {
    const hw = snapshot?.hardware?.state ?? 'unknown';
    const sensor = snapshot?.sensor?.state ?? 'unknown';
    const rawSensor = snapshot?.sensor?.value ?? null;
    const mutter = snapshot?.mutter?.state ?? 'unknown';
    const policy = snapshot?.policy?.state ?? 'unknown';
    const lock = snapshot?.policy?.lock;

    const hardwareText = {
        present: '正常（已检测到加速度计）',
        absent: '未检测到加速度计',
        unknown: '未知',
    }[hw] ?? '未知';

    let sensorText = {
        live: '数据在更新',
        stale: '60 s 内未变化',
        silent: '无方向数据输出',
        unknown: '未知',
    }[sensor] ?? '未知';
    if (rawSensor && (sensor === 'live' || sensor === 'stale'))
        sensorText += `（${rawSensor}）`;

    const mutterText = {
        managed: '已接管屏幕方向',
        unmanaged: '未接管',
        unknown: '未知',
    }[mutter] ?? '未知';

    const policyText = {
        allowed: '允许自动旋转',
        'blocked-by-touch-mode': '被 touch-mode 限制',
        'blocked-by-lock': '已手动锁定方向',
        unknown: '未知',
    }[policy] ?? '未知';

    const lockText = lock === true ? '开' : lock === false ? '关' : '未知';

    return {
        hardware: hardwareText,
        sensor: sensorText,
        mutter: mutterText,
        policy: policyText,
        lock: lockText,
    };
}
