// 纯逻辑测试：gjs -m tests/recovery.test.js
import {RecoveryController} from '../lib/recovery.js';
import {HealthState, computeHealth} from '../lib/healthModel.js';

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

function snap({hw = 'present', sensor = 'live', mutter = 'unmanaged', policy = 'allowed', lock = false, touchMode = true, value = 'normal'} = {}) {
    return {
        hardware: {state: hw},
        sensor: {state: sensor, value, ageMs: 0},
        mutter: {state: mutter},
        policy: {state: policy, lock, touchMode},
    };
}

class FakeSettings {
    constructor(initial = false) {
        this.value = initial;
        this.writes = [];
        this.writeCalls = 0;
        this.failWriteCalls = new Set();
    }

    get_boolean(_key) {
        return this.value;
    }

    set_boolean(_key, value) {
        this.writeCalls++;
        if (this.failWriteCalls.has(this.writeCalls)) {
            this.failWriteCalls.delete(this.writeCalls);
            throw new Error('simulated write failure');
        }
        this.writes.push(value);
        this.value = value;
    }
}

function makeClock() {
    let now = 1000;
    const sleeps = [];
    return {
        now: () => now,
        advance: ms => {
            now += ms;
        },
        sleep: async ms => {
            sleeps.push(ms);
            now += ms;
        },
        sleeps,
    };
}

function assertResultShape(r, label) {
    for (const key of ['action', 'status', 'detail', 'before', 'after', 'nextSuggestion'])
        assert(key in r, `${label} has ${key}`);
    assert(['success', 'partial', 'failure', 'skipped'].includes(r.status), `${label} valid status`);
}

const HEALTHY = snap({mutter: 'managed', policy: 'allowed'});
const DEGRADED = snap({mutter: 'unmanaged', policy: 'allowed'});
const LIMITED = snap({mutter: 'unmanaged', policy: 'blocked-by-touch-mode', touchMode: false});

// SM-7 健康态下点重新认领 → skipped，不写设置、不探测
{
    const settings = new FakeSettings(false);
    let probeCalls = 0;
    let now = 1000;
    const rc = new RecoveryController({
        settings,
        probe: async () => {
            probeCalls++;
            return HEALTHY;
        },
        getSnapshot: () => HEALTHY,
        now: () => now,
        sleep: async () => {},
    });
    const r = await rc.reclaimAccelerometer();
    assertResultShape(r, 'SM-7');
    assertEqual(r.status, 'skipped', 'SM-7 status');
    assert(r.detail.includes('健康'), 'SM-7 detail healthy');
    assertEqual(settings.writes.length, 0, 'SM-7 no writes');
    assertEqual(probeCalls, 0, 'SM-7 no probe');
    assertEqual(rc.getRemainingCount('reclaimAccelerometer'), 3, 'SM-7 remaining');
}

// F-2.1 / SM-10: 原值保留（orientation-lock=true），翻转后还原并成功
{
    const settings = new FakeSettings(true);
    const clock = makeClock();
    const before = snap({mutter: 'unmanaged', policy: 'blocked-by-lock', lock: true});
    const after = snap({mutter: 'managed', policy: 'blocked-by-lock', lock: true});
    const rc = new RecoveryController({
        settings,
        probe: async () => after,
        getSnapshot: () => before,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertResultShape(r, 'SM-10');
    assertEqual(r.status, 'success', 'SM-10 status');
    assertEqual(settings.value, true, 'SM-10 original lock restored');
    assertEqual(JSON.stringify(settings.writes), JSON.stringify([false, true]), 'SM-10 write sequence');
    assertEqual(JSON.stringify(clock.sleeps), JSON.stringify([300, 300]), 'SM-10 waited >=300ms each step');
    assertEqual(computeHealth(r.after).state, HealthState.OK, 'SM-10 after snapshot applied');
}

// SM-12 / partial: 重认领后仍受 A 闸门限制
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => LIMITED,
        getSnapshot: () => LIMITED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertResultShape(r, 'partial');
    assertEqual(r.status, 'partial', 'partial status');
    assert(r.detail.includes('touch-mode') || r.detail.includes('Type Cover'), 'partial detail');
    assert(r.nextSuggestion.length > 0, 'partial suggestion');
}

// SM-12 / failure: 翻转后仍为 DEGRADED_CLAIM
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertResultShape(r, 'failure');
    assertEqual(r.status, 'failure', 'failure status');
    assert(r.nextSuggestion.length > 0, 'failure suggestion');
    assertEqual(settings.value, false, 'failure still restored OLD');
}

// SM-11 回滚：第二次写失败一次，finally 仍恢复到原值
{
    const settings = new FakeSettings(true);
    settings.failWriteCalls.add(2); // 还原写失败一次，finally 再写成功
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertResultShape(r, 'SM-11');
    assertEqual(r.status, 'failure', 'SM-11 status failure');
    assert(r.detail.includes('已还原原值'), 'SM-11 rollback noted');
    assertEqual(settings.value, true, 'SM-11 restored original lock');
}

// SM-11b 回滚失败：连还原也写不进 → 明确报「回滚失败」
{
    const settings = new FakeSettings(true);
    settings.failWriteCalls.add(2);
    settings.failWriteCalls.add(3); // 还原与 finally 补偿都失败
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertEqual(r.status, 'failure', 'SM-11b status');
    assert(r.detail.includes('回滚失败'), 'SM-11b detail mentions rollback failure');
    assert(r.detail.includes('状态'), 'SM-11b detail warns state changed');
    assertEqual(settings.value, false, 'SM-11b state was changed (as warned)');
}

// F-2.4 幂等：成功恢复后再次点击 → skipped（状态已健康）
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    let current = snap({mutter: 'unmanaged', policy: 'allowed'});
    const rc = new RecoveryController({
        settings,
        probe: async () => {
            current = snap({mutter: 'managed', policy: 'allowed'});
            return current;
        },
        getSnapshot: () => current,
        now: clock.now,
        sleep: clock.sleep,
    });
    const first = await rc.reclaimAccelerometer();
    assertEqual(first.status, 'success', 'F-2.4 first success');
    const second = await rc.reclaimAccelerometer();
    assertEqual(second.status, 'skipped', 'F-2.4 second skipped');
    assert(second.detail.includes('健康'), 'F-2.4 second skipped healthy');
    assertEqual(settings.writes.length, 2, 'F-2.4 second did not write');
    assertEqual(rc.getRemainingCount('reclaimAccelerometer'), 2, 'F-2.4 remaining after one success');
}

// SM-9 / F-2.5 冷却：60 s 内重复点击 → skipped
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const first = await rc.reclaimAccelerometer();
    assertEqual(first.status, 'failure', 'F-2.5 first executed');
    const writesAfterFirst = settings.writes.length;
    const second = await rc.reclaimAccelerometer();
    assertResultShape(second, 'F-2.5');
    assertEqual(second.status, 'skipped', 'F-2.5 second skipped');
    assert(second.detail.includes('冷却'), 'F-2.5 detail cooldown');
    assertEqual(settings.writes.length, writesAfterFirst, 'F-2.5 no extra writes');
}

// SM-8 / F-2.6 次数上限：第 4 次 skipped（即使冷却已过）
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    for (let i = 0; i < 3; i++) {
        const r = await rc.reclaimAccelerometer();
        assertEqual(r.status, 'failure', `F-2.6 exec ${i + 1}`);
        clock.advance(61000);
    }
    assertEqual(rc.getRemainingCount('reclaimAccelerometer'), 0, 'F-2.6 remaining 0');
    const fourth = await rc.reclaimAccelerometer();
    assertResultShape(fourth, 'F-2.6');
    assertEqual(fourth.status, 'skipped', 'F-2.6 fourth skipped');
    assert(fourth.detail.includes('上限'), 'F-2.6 detail limit');
    assert(fourth.detail.includes('3/3'), 'F-2.6 detail 3/3');
}

// SM-12b 探测失败：after 为 null → failure
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => {
            throw new Error('probe boom');
        },
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.reclaimAccelerometer();
    assertEqual(r.status, 'failure', 'probe fail status');
    assert(r.detail.includes('探测失败'), 'probe fail detail');
    assertEqual(settings.value, false, 'probe fail restored lock');
}

// 方向锁定切换：直接用户设置，不受恢复次数限制
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    let probeCalls = 0;
    const rc = new RecoveryController({
        settings,
        probe: async () => {
            probeCalls++;
            return snap({mutter: 'managed', policy: 'blocked-by-lock', lock: settings.value});
        },
        getSnapshot: () => snap({mutter: 'managed', policy: 'blocked-by-lock', lock: settings.value}),
        now: clock.now,
        sleep: clock.sleep,
    });
    const off = await rc.toggleAutoRotate(); // 关自动旋转 → 锁定
    assertResultShape(off, 'toggle off');
    assertEqual(off.status, 'success', 'toggle off status');
    assertEqual(settings.value, true, 'toggle off locks');
    const on = await rc.setAutoRotate(true);
    assertEqual(on.status, 'success', 'set auto on status');
    assertEqual(settings.value, false, 'auto on unlocks');
    for (let i = 0; i < 4; i++) {
        const r = await rc.toggleAutoRotate();
        assertEqual(r.status, 'success', `toggle repeated ${i + 1} unlimited`);
    }
    assertEqual(settings.writes.length, 6, 'toggle repeated writes all applied');
    assert(probeCalls >= 6, 'toggle triggers fresh probe');
    assertEqual(rc.getRemainingCount('reclaimAccelerometer'), 3, 'toggle does not consume reclaim count');
}

// 恢复动作执行中：方向锁定切换返回 skipped（busy）
{
    const settings = new FakeSettings(false);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const pending = rc.reclaimAccelerometer();
    const toggleDuring = await rc.toggleAutoRotate();
    assertEqual(toggleDuring.status, 'skipped', 'busy toggle skipped');
    assert(toggleDuring.detail.includes('另一动作'), 'busy toggle detail');
    const done = await pending;
    assertEqual(done.status, 'failure', 'busy reclaim finishes');
    assertEqual(settings.value, false, 'busy reclaim restores lock');
}

// 写入方向锁定失败 → toggle failure
{
    const settings = new FakeSettings(false);
    settings.failWriteCalls.add(1);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => HEALTHY,
        getSnapshot: () => HEALTHY,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.toggleAutoRotate();
    assertEqual(r.status, 'failure', 'toggle write failure status');
    assert(r.detail.includes('写入方向锁定失败'), 'toggle write failure detail');
}

// ---------------- V0.3 restartSensorProxy ----------------

const HW_ABSENT = {
    hardware: {state: 'absent'},
    sensor: {state: 'unknown', value: null, ageMs: null},
    mutter: {state: 'unmanaged'},
    policy: {state: 'allowed', lock: false, touchMode: false},
};
const HW_UNKNOWN = {
    hardware: {state: 'unknown'},
    sensor: {state: 'unknown', value: null, ageMs: null},
    mutter: {state: 'unknown'},
    policy: {state: 'unknown', lock: null, touchMode: null},
};

function makePrivileged(result = {ok: true, code: 'accepted', detail: 'accepted'}) {
    const state = {calls: 0};
    return {
        state,
        async restartSensorProxy() {
            state.calls++;
            return typeof result === 'function' ? result() : result;
        },
    };
}

function makeWatcher(restarted = true) {
    const state = {waits: 0, cancels: 0, args: null};
    const factory = (...args) => {
        state.args = args;
        return {
            wait: async () => {
                state.waits++;
                return {restarted};
            },
            cancel: () => {
                state.cancels++;
            },
        };
    };
    return {state, factory};
}

// V0.3 F-2.7 前置：健康 / A 闸门 / 无硬件 → skipped，不发起提权调用
{
    for (const [label, before, keyword] of [
        ['healthy', HEALTHY, '健康'],
        ['limited', LIMITED, 'touch-mode'],
        ['no-hardware', HW_ABSENT, '加速度计'],
    ]) {
        const p = makePrivileged();
        const w = makeWatcher(true);
        const clock = makeClock();
        const rc = new RecoveryController({
            settings: new FakeSettings(false),
            probe: async () => before,
            getSnapshot: () => before,
            privileged: p,
            watchProxyRestart: w.factory,
            now: clock.now,
            sleep: clock.sleep,
        });
        const r = await rc.restartSensorProxy();
        assertResultShape(r, `restart skip ${label}`);
        assertEqual(r.status, 'skipped', `restart skip ${label} status`);
        assert(r.detail.includes(keyword), `restart skip ${label} detail`);
        assertEqual(p.state.calls, 0, `restart skip ${label} no privileged call`);
        assertEqual(rc.getRemainingCount('restartSensorProxy'), 3, `restart skip ${label} remaining`);
    }
}

// V0.3 F-2.8 重启后恢复：watch 确认代理重新出现，稳定探测为 OK → success
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    let probeCalls = 0;
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => {
            probeCalls++;
            return HEALTHY;
        },
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertResultShape(r, 'restart success');
    assertEqual(r.status, 'success', 'restart success status');
    assertEqual(p.state.calls, 1, 'restart success privileged called');
    assertEqual(w.state.waits, 1, 'restart success watch awaited');
    assertEqual(w.state.args[0], true, 'restart success reachable before');
    assertEqual(computeHealth(r.after).state, HealthState.OK, 'restart success after applied');
    assertEqual(probeCalls, 1, 'restart success settles on first probe');
    assertEqual(rc.getRemainingCount('restartSensorProxy'), 2, 'restart success remaining');
}

// V0.3 partial：重启成功但 A 闸门仍限制
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => LIMITED,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertResultShape(r, 'restart partial');
    assertEqual(r.status, 'partial', 'restart partial status');
    assert(r.detail.includes('touch-mode') || r.detail.includes('Type Cover'), 'restart partial detail');
    assert(r.nextSuggestion.includes('Type Cover'), 'restart partial suggestion');
}

// V0.3 重启后仍异常 → failure，且有界轮询（10 次探测后停止）
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    let probeCalls = 0;
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => {
            probeCalls++;
            return DEGRADED;
        },
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertResultShape(r, 'restart still broken');
    assertEqual(r.status, 'failure', 'restart still broken status');
    assert(r.detail.includes('仍异常'), 'restart still broken detail');
    assertEqual(probeCalls, 10, 'restart still broken bounded probes');
    assertEqual(clock.sleeps.length, 10, 'restart still broken bounded sleeps');
    assertEqual(clock.sleeps.every(ms => ms === 500), true, 'restart still broken poll interval');
}

// V0.3 F-2.7 Polkit 拒绝 → 明确 failure + 安装指引，watch 取消
{
    const p = makePrivileged({ok: false, code: 'denied', detail: '受限 Polkit 未授权（规则未安装或当前会话非活动会话）。'});
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertResultShape(r, 'restart denied');
    assertEqual(r.status, 'failure', 'restart denied status');
    assert(r.detail.includes('Polkit'), 'restart denied detail');
    assert(r.nextSuggestion.includes('install-privileged.sh'), 'restart denied suggestion');
    assertEqual(w.state.cancels, 1, 'restart denied cancels watch');
    assertEqual(w.state.waits, 0, 'restart denied does not await watch');
    assertEqual(rc.getRemainingCount('restartSensorProxy'), 2, 'restart denied consumes count');
}

// V0.3 重启请求被接受但代理未重新出现 → failure
{
    const p = makePrivileged();
    const w = makeWatcher(false);
    const clock = makeClock();
    let probeCalls = 0;
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => {
            probeCalls++;
            return DEGRADED;
        },
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertEqual(r.status, 'failure', 'restart not reappeared status');
    assert(r.detail.includes('重新出现'), 'restart not reappeared detail');
    assertEqual(probeCalls, 1, 'restart not reappeared probes once');
}

// V0.3 提权通道抛异常 → failure（不向上抛）
{
    const p = {
        async restartSensorProxy() {
            throw new Error('boom');
        },
    };
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertEqual(r.status, 'failure', 'restart privileged throw status');
    assert(r.detail.includes('提权通道异常'), 'restart privileged throw detail');
    assertEqual(w.state.cancels, 1, 'restart privileged throw cancels watch');
}

// V0.3 无提权通道 → skipped
{
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertEqual(r.status, 'skipped', 'restart no privileged skipped');
    assert(r.detail.includes('提权通道'), 'restart no privileged detail');
}

// V0.3 重启后探测持续失败 → failure（无法确认结果）
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => {
            throw new Error('probe boom');
        },
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertEqual(r.status, 'failure', 'restart probe fail status');
    assert(r.detail.includes('无法确认'), 'restart probe fail detail');
}

// V0.3 代理初始不可达时：watch 以「先前不在位」为起点，出现即视为重启完成
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => HEALTHY,
        getSnapshot: () => HW_UNKNOWN,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const r = await rc.restartSensorProxy();
    assertEqual(r.status, 'success', 'restart from unreachable status');
    assertEqual(w.state.args[0], false, 'restart from unreachable watch start');
}

// V0.3 同一动作冷却 60 s + 3 次上限
{
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const first = await rc.restartSensorProxy();
    assertEqual(first.status, 'failure', 'restart cooldown first executes');
    const second = await rc.restartSensorProxy();
    assertEqual(second.status, 'skipped', 'restart cooldown second skipped');
    assert(second.detail.includes('冷却'), 'restart cooldown detail');
    assertEqual(p.state.calls, 1, 'restart cooldown no extra call');
    for (let i = 0; i < 2; i++) {
        clock.advance(61000);
        const r = await rc.restartSensorProxy();
        assertEqual(r.status, 'failure', `restart limit exec ${i + 2}`);
    }
    assertEqual(rc.getRemainingCount('restartSensorProxy'), 0, 'restart limit remaining 0');
    clock.advance(61000);
    const fourth = await rc.restartSensorProxy();
    assertEqual(fourth.status, 'skipped', 'restart limit fourth skipped');
    assert(fourth.detail.includes('上限'), 'restart limit detail');
    assertEqual(p.state.calls, 3, 'restart limit calls capped at 3');
}

// V0.3 与 reclaim 共享全局冷却（10 s）
{
    const settings = new FakeSettings(false);
    const p = makePrivileged();
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings,
        probe: async () => DEGRADED,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const first = await rc.reclaimAccelerometer();
    assertEqual(first.status, 'failure', 'global cooldown reclaim executes');
    const second = await rc.restartSensorProxy();
    assertEqual(second.status, 'skipped', 'global cooldown restart skipped');
    assert(second.detail.includes('冷却'), 'global cooldown detail');
    assertEqual(p.state.calls, 0, 'global cooldown no privileged call');
}

// V0.3 busy：重启执行期间另一恢复动作 skipped
{
    let release = null;
    const p = {
        async restartSensorProxy() {
            return await new Promise(resolve => {
                release = resolve;
            });
        },
    };
    const w = makeWatcher(true);
    const clock = makeClock();
    const rc = new RecoveryController({
        settings: new FakeSettings(false),
        probe: async () => HEALTHY,
        getSnapshot: () => DEGRADED,
        privileged: p,
        watchProxyRestart: w.factory,
        now: clock.now,
        sleep: clock.sleep,
    });
    const pending = rc.restartSensorProxy();
    const during = await rc.toggleAutoRotate();
    assertEqual(during.status, 'skipped', 'restart busy toggle skipped');
    assert(during.detail.includes('另一动作'), 'restart busy toggle detail');
    release({ok: true, code: 'accepted', detail: 'ok'});
    const done = await pending;
    assertEqual(done.status, 'success', 'restart busy finishes');
}

if (failures === 0) {
    console.log(`OK: recovery ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: recovery ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
