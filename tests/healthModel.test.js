// 纯函数测试：gjs -m tests/healthModel.test.js
import {
    HealthState,
    StateIcon,
    computeHealth,
    describeLayers,
    isProblemState,
    stateLabel,
} from '../lib/healthModel.js';

let failures = 0;
let checks = 0;

function assertEqual(actual, expected, label) {
    checks++;
    if (actual !== expected) {
        failures++;
        console.error(`FAIL ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

function assert(condition, label) {
    checks++;
    if (!condition) {
        failures++;
        console.error(`FAIL ${label}`);
    }
}

function snap({hw = 'present', sensor = 'live', mutter = 'managed', policy = 'allowed', lock = false, touchMode = true, value = 'normal', probeError = false} = {}) {
    return {
        hardware: {state: hw},
        sensor: {state: sensor, value, ageMs: 0},
        mutter: {state: mutter},
        policy: {state: policy, lock, touchMode},
        probeError,
    };
}

// SM-1 全健康
{
    const h = computeHealth(snap());
    assertEqual(h.state, HealthState.OK, 'SM-1 state');
    assertEqual(h.iconName, 'object-select-symbolic', 'SM-1 icon');
    assertEqual(isProblemState(h.state), false, 'SM-1 isProblem');
}

// SM-2 B 闸门
{
    const h = computeHealth(snap({mutter: 'unmanaged', policy: 'allowed'}));
    assertEqual(h.state, HealthState.DEGRADED_CLAIM, 'SM-2 state');
    assertEqual(h.iconName, 'dialog-warning-symbolic', 'SM-2 icon');
    assertEqual(isProblemState(h.state), true, 'SM-2 isProblem');
    assert(h.suggestion.includes('重新认领'), 'SM-2 suggestion');
}

// SM-3 A 闸门（非故障）
{
    const h = computeHealth(snap({mutter: 'unmanaged', policy: 'blocked-by-touch-mode', touchMode: false}));
    assertEqual(h.state, HealthState.LIMITED_BY_POLICY, 'SM-3 state');
    assertEqual(h.iconName, 'rotation-locked-symbolic', 'SM-3 icon');
    assertEqual(isProblemState(h.state), false, 'SM-3 isProblem');
    assert(h.suggestion.includes('Type Cover'), 'SM-3 suggestion mentions Type Cover');
    assert(h.suggestion.includes('重新认领不会解除'), 'SM-3 suggestion notes reclaim ineffective');
}

// SM-4 传感器无输出
{
    const h = computeHealth(snap({sensor: 'silent', value: null}));
    assertEqual(h.state, HealthState.BROKEN_SENSOR, 'SM-4 state');
    assertEqual(h.iconName, 'dialog-error-symbolic', 'SM-4 icon');
}

// SM-5 硬件缺失
{
    const h = computeHealth(snap({hw: 'absent'}));
    assertEqual(h.state, HealthState.BROKEN_HARDWARE, 'SM-5 state');
    assertEqual(h.iconName, 'computer-fail-symbolic', 'SM-5 icon');
}

// SM-6 探测抛错：整体未知，保留上次有效快照供展示
{
    const previous = snap({mutter: 'unmanaged', policy: 'allowed'});
    const h = computeHealth({...previous, probeError: true});
    assertEqual(h.state, HealthState.DEGRADED_UNKNOWN, 'SM-6 state');
    assertEqual(h.iconName, 'preferences-system-symbolic', 'SM-6 icon');
    assertEqual(describeLayers({...previous, probeError: true}).mutter, '未接管', 'SM-6 previous snapshot preserved');
}

// SM-13 stale 不构成故障
{
    const h = computeHealth(snap({sensor: 'stale'}));
    assertEqual(h.state, HealthState.OK, 'SM-13 state');
    assert(describeLayers(snap({sensor: 'stale'})).sensor.includes('60 s 内未变化'), 'SM-13 sensor label');
}

// SM-14 blocked-by-lock + unmanaged 仍是 B 闸门
{
    const h = computeHealth(snap({mutter: 'unmanaged', policy: 'blocked-by-lock', lock: true}));
    assertEqual(h.state, HealthState.DEGRADED_CLAIM, 'SM-14 state');
    assert(h.suggestion.includes('保留当前方向锁定'), 'SM-14 suggestion preserves lock');
}

// SM-15 policy unknown
{
    const h = computeHealth(snap({mutter: 'unmanaged', policy: 'unknown'}));
    assertEqual(h.state, HealthState.DEGRADED_UNKNOWN, 'SM-15 state');
}

// SM-16 managed + blocked-by-touch-mode
{
    const h = computeHealth(snap({policy: 'blocked-by-touch-mode', touchMode: false}));
    assertEqual(h.state, HealthState.OK, 'SM-16 state');
}

// 各层 unknown
assertEqual(computeHealth(snap({hw: 'unknown'})).state, HealthState.DEGRADED_UNKNOWN, 'hw unknown');
assertEqual(computeHealth(snap({sensor: 'unknown'})).state, HealthState.DEGRADED_UNKNOWN, 'sensor unknown');
assertEqual(computeHealth(snap({mutter: 'unknown'})).state, HealthState.DEGRADED_UNKNOWN, 'mutter unknown');
assertEqual(computeHealth(undefined).state, HealthState.DEGRADED_UNKNOWN, 'no snapshot');

// 锁定时的健康文案
{
    const h = computeHealth(snap({lock: true, policy: 'blocked-by-lock'}));
    assertEqual(h.state, HealthState.OK, 'locked managed state');
    assert(h.suggestion.includes('锁定'), 'locked managed suggestion');
}

// 六个状态图标互不相同
{
    const states = Object.values(HealthState);
    const icons = new Set(states.map(state => StateIcon[state]));
    assertEqual(states.length, 6, 'six states');
    assertEqual(icons.size, 6, 'six distinct icons');
    for (const state of states)
        assert(Boolean(StateIcon[state]), `icon for ${state}`);
}

// 文案与锁定状态展示
{
    const layers = describeLayers(snap({lock: null, policy: 'unknown'}));
    assertEqual(layers.lock, '未知', 'lock unknown label');
    assertEqual(stateLabel(HealthState.LIMITED_BY_POLICY), '策略限制（非故障）', 'state label');
}

if (failures === 0) {
    console.log(`OK: healthModel ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: healthModel ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
