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
    assert(toggleDuring.detail.includes('恢复动作'), 'busy toggle detail');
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

if (failures === 0) {
    console.log(`OK: recovery ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: recovery ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
