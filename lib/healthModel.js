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
    [HealthState.LIMITED_BY_POLICY]: '策略限制',
    [HealthState.DEGRADED_CLAIM]: '认领失败',
    [HealthState.BROKEN_SENSOR]: '传感器无输出',
    [HealthState.BROKEN_HARDWARE]: '无加速度计',
    [HealthState.DEGRADED_UNKNOWN]: '状态未知',
});

const SUGGESTIONS = Object.freeze({
    [HealthState.OK]: '',
    [HealthState.OK + ':locked']: '开启「自动旋转」可解除方向锁定。',
    [HealthState.LIMITED_BY_POLICY]: '拔掉 Type Cover 即可恢复自动旋转。',
    [HealthState.DEGRADED_CLAIM]: '点「重新认领加速度计」恢复。',
    [HealthState.DEGRADED_CLAIM + ':locked']: '点「重新认领加速度计」恢复，并保留方向锁定。',
    [HealthState.BROKEN_SENSOR]: '点「重启传感器代理」重试。',
    [HealthState.BROKEN_HARDWARE]: '请复制诊断报告。',
    [HealthState.DEGRADED_UNKNOWN]: '稍后刷新，或复制诊断报告。',
});

// 图标只表达层状态类型（正常/受限/异常/未知），不替代层名与取值；受限不得用故障图标。
const ICON_OK = 'object-select-symbolic';
const ICON_LIMITED = 'rotation-locked-symbolic';
const ICON_WARNING = 'dialog-warning-symbolic';
const ICON_ERROR = 'dialog-error-symbolic';
const ICON_NO_HARDWARE = 'computer-fail-symbolic';
const ICON_UNKNOWN = 'preferences-system-symbolic';

export function describeLayerIcons(snapshot) {
    const hw = snapshot?.hardware?.state ?? 'unknown';
    const sensor = snapshot?.sensor?.state ?? 'unknown';
    const mutter = snapshot?.mutter?.state ?? 'unknown';
    const policy = snapshot?.policy?.state ?? 'unknown';
    const lock = snapshot?.policy?.lock;

    let mutterIcon = ICON_UNKNOWN;
    if (mutter === 'managed')
        mutterIcon = ICON_OK;
    else if (mutter === 'unmanaged')
        mutterIcon = policy === 'blocked-by-touch-mode' ? ICON_LIMITED : ICON_WARNING;

    let policyIcon = ICON_UNKNOWN;
    if (policy === 'allowed')
        policyIcon = ICON_OK;
    else if (policy === 'blocked-by-touch-mode' || policy === 'blocked-by-lock')
        policyIcon = ICON_LIMITED;

    let lockIcon = ICON_UNKNOWN;
    if (lock === false)
        lockIcon = ICON_OK;
    else if (lock === true)
        lockIcon = ICON_LIMITED;

    return {
        hardware: hw === 'present' ? ICON_OK : hw === 'absent' ? ICON_NO_HARDWARE : ICON_UNKNOWN,
        sensor: (sensor === 'live' || sensor === 'stale') ? ICON_OK
            : sensor === 'silent' ? ICON_ERROR : ICON_UNKNOWN,
        mutter: mutterIcon,
        policy: policyIcon,
        lock: lockIcon,
    };
}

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

    let suggestion = SUGGESTIONS[state] ?? '';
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
        present: '正常',
        absent: '未检测到',
        unknown: '未知',
    }[hw] ?? '未知';

    let sensorText = {
        live: '更新中',
        stale: '60 s 未变化',
        silent: '无输出',
        unknown: '未知',
    }[sensor] ?? '未知';
    // proxy 无认领客户端时输出哨兵字符串 'undefined'，不把它当方向值展示。
    if (rawSensor && rawSensor !== 'undefined' && (sensor === 'live' || sensor === 'stale'))
        sensorText += `（${rawSensor}）`;

    const mutterText = {
        managed: '已接管',
        unmanaged: '未接管',
        unknown: '未知',
    }[mutter] ?? '未知';

    const policyText = {
        allowed: '允许',
        'blocked-by-touch-mode': 'touch-mode 限制',
        'blocked-by-lock': '已锁定',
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
