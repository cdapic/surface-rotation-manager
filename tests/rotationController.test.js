// 纯逻辑 + 注入式测试：gjs -m tests/rotationController.test.js
import GLib from 'gi://GLib';
import {
    RotationController,
    buildTemporaryRotation,
    orientationToTransform,
    shouldActivate,
} from '../lib/rotationController.js';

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

const EMPTY_DICT = () => new GLib.Variant('a{sv}', {});

function makeDict(entries) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a{sv}'));
    for (const [key, value] of Object.entries(entries)) {
        builder.add_value(GLib.Variant.new_dict_entry(
            GLib.Variant.new_string(key), GLib.Variant.new_variant(value)));
    }
    return builder.end();
}

function makeMode(name, {isCurrent = null} = {}) {
    const props = isCurrent === null ? EMPTY_DICT() : makeDict({
        'is-current': GLib.Variant.new_boolean(isCurrent),
    });
    return GLib.Variant.new_tuple([
        GLib.Variant.new_string(name),
        GLib.Variant.new_int32(1920),
        GLib.Variant.new_int32(1280),
        GLib.Variant.new_double(60),
        GLib.Variant.new_double(1),
        new GLib.Variant('ad', [1.0]),
        props,
    ]);
}

function makeMonitors(connectors) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a((ssss)a(siiddada{sv})a{sv})'));
    for (const connector of connectors) {
        const identity = new GLib.Variant('(ssss)', [
            connector.name, 'BOE', '0x0001', '0x00000000',
        ]);
        const modesBuilder = new GLib.VariantBuilder(new GLib.VariantType('a(siiddada{sv})'));
        for (const mode of connector.modes)
            modesBuilder.add_value(makeMode(mode.name, {isCurrent: mode.isCurrent ?? null}));
        const monitor = GLib.Variant.new_tuple([identity, modesBuilder.end(), EMPTY_DICT()]);
        builder.add_value(monitor);
    }
    return builder.end();
}

function makeLogical(specs) {
    const builder = new GLib.VariantBuilder(new GLib.VariantType('a(iiduba(ssss)a{sv})'));
    for (const spec of specs) {
        builder.add_value(GLib.Variant.new_tuple([
            GLib.Variant.new_int32(spec.x ?? 0),
            GLib.Variant.new_int32(spec.y ?? 0),
            GLib.Variant.new_double(spec.scale ?? 1),
            GLib.Variant.new_uint32(spec.transform ?? 0),
            GLib.Variant.new_boolean(spec.primary ?? true),
            new GLib.Variant('a(ssss)', [[spec.connector ?? 'eDP-1', 'BOE', '0x0001', '0x00000000']]),
            EMPTY_DICT(),
        ]));
    }
    return builder.end();
}

function makeState({
    serial = 1,
    connectors = [{
        name: 'eDP-1',
        modes: [
            {name: '1280x800@60.000', isCurrent: false},
            {name: '1920x1280@60.000', isCurrent: true},
        ],
    }],
    logical = [{connector: 'eDP-1', x: 0, y: 0, scale: 1, transform: 0, primary: true}],
    properties = makeDict({keep: GLib.Variant.new_string('yes')}),
} = {}) {
    return {
        serial,
        monitors: makeMonitors(connectors),
        logical: makeLogical(logical),
        properties,
    };
}

function eligibleInput(overrides = {}) {
    const base = {
        sessionMode: 'user',
        screenLocked: false,
        healthState: 'S_LIMITED_BY_POLICY',
        sensor: {hasAccelerometer: true, state: 'live'},
        mutter: {managed: false},
        policy: {lock: false, touchMode: false},
    };
    return {
        ...base,
        ...overrides,
        sensor: {...base.sensor, ...(overrides.sensor ?? {})},
        mutter: {...base.mutter, ...(overrides.mutter ?? {})},
        policy: {...base.policy, ...(overrides.policy ?? {})},
    };
}

// orientationToTransform
{
    assertEqual(orientationToTransform('normal'), 0, 'transform normal');
    assertEqual(orientationToTransform('left-up'), 1, 'transform left-up');
    assertEqual(orientationToTransform('bottom-up'), 2, 'transform bottom-up');
    assertEqual(orientationToTransform('right-up'), 3, 'transform right-up');
    assertEqual(orientationToTransform('undefined'), null, 'transform sentinel');
    assertEqual(orientationToTransform(''), null, 'transform empty');
    assertEqual(orientationToTransform(null), null, 'transform null');
}

// shouldActivate 条件矩阵
{
    const ok = shouldActivate(eligibleInput());
    assertEqual(ok.ok, true, 'activate eligible ok');
    assertEqual(ok.reason, 'ok', 'activate eligible reason');

    assertEqual(shouldActivate(eligibleInput({sessionMode: 'unlock-dialog'})).ok, false, 'deny unlock-dialog');
    assertEqual(shouldActivate(eligibleInput({sessionMode: 'greeter'})).reason, 'session-mode', 'deny session mode reason');
    assertEqual(shouldActivate(eligibleInput({sessionMode: undefined})).ok, false, 'deny missing session mode');
    assertEqual(shouldActivate(eligibleInput({screenLocked: true})).reason, 'screen-locked', 'deny screen locked');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_BROKEN_HARDWARE'})).reason, 'broken-hardware', 'deny broken hardware');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_BROKEN_SENSOR'})).reason, 'broken-sensor', 'deny broken sensor');
    assertEqual(shouldActivate(eligibleInput({mutter: {managed: true}})).reason, 'mutter-managed', 'deny mutter managed');
    assertEqual(shouldActivate(eligibleInput({policy: {lock: true}})).reason, 'orientation-locked', 'deny orientation locked');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: true}})).reason, 'touch-mode', 'deny touch mode true');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: null}})).reason, 'touch-mode', 'deny touch mode unknown');
    assertEqual(shouldActivate(eligibleInput({healthState: 'S_DEGRADED_CLAIM'})).ok, true, 'allow degraded claim if A gate');
    assertEqual(shouldActivate(eligibleInput({policy: {lock: null}})).ok, true, 'allow unknown lock');
    assertEqual(shouldActivate(eligibleInput({policy: {touchMode: false, lock: true}})).ok, false, 'lock wins over touch mode');
    assertEqual(shouldActivate(eligibleInput({
        sessionMode: 'unlock-dialog',
        mutter: {managed: true},
    })).reason, 'session-mode', 'session mode checked first');
}

// buildTemporaryRotation：v2 样例 → 旧布局
{
    const state = makeState({serial: 7});
    const built = buildTemporaryRotation(state, 3);
    assert(!built.error, 'build no error');
    assertEqual(built.serial, 7, 'build serial');
    const params = built.params;
    assertEqual(params.get_child_value(0).get_uint32(), 7, 'params serial');
    assertEqual(params.get_child_value(1).get_uint32(), 1, 'params temporary method');
    const logical = params.get_child_value(2);
    assertEqual(logical.n_children(), 1, 'params logical count');
    const lm = logical.get_child_value(0);
    assertEqual(lm.get_child_value(0).get_int32(), 0, 'params logical x');
    assertEqual(lm.get_child_value(1).get_int32(), 0, 'params logical y');
    assertEqual(lm.get_child_value(2).get_double(), 1, 'params logical scale');
    assertEqual(lm.get_child_value(3).get_uint32(), 3, 'params logical transform override');
    assertEqual(lm.get_child_value(4).get_boolean(), true, 'params logical primary');
    const monitors = lm.get_child_value(5);
    assertEqual(monitors.n_children(), 1, 'params monitor count');
    const monitor = monitors.get_child_value(0);
    assertEqual(monitor.get_child_value(0).get_string()[0], 'eDP-1', 'params monitor connector');
    assertEqual(monitor.get_child_value(1).get_string()[0], '1920x1280@60.000', 'params is-current mode');
    assertEqual(monitor.get_child_value(2).n_children(), 0, 'params monitor props empty');
    const props = params.get_child_value(3);
    assertEqual(props.get_child_value(0).get_child_value(0).get_string()[0], 'keep', 'params properties preserved key');
    let propValue = props.get_child_value(0).get_child_value(1);
    while (propValue.get_type_string() === 'v')
        propValue = propValue.get_variant();
    assertEqual(propValue.get_string()[0], 'yes', 'params properties preserved value');

    const layoutState = makeState({
        logical: [{connector: 'eDP-1', x: 10, y: 20, scale: 1.25, transform: 0, primary: false}],
    });
    const moved = buildTemporaryRotation(layoutState, 2);
    const movedLm = moved.params.get_child_value(2).get_child_value(0);
    assertEqual(movedLm.get_child_value(0).get_int32(), 10, 'layout x preserved');
    assertEqual(movedLm.get_child_value(1).get_int32(), 20, 'layout y preserved');
    assertEqual(movedLm.get_child_value(2).get_double(), 1.25, 'layout scale preserved');
    assertEqual(movedLm.get_child_value(3).get_uint32(), 2, 'layout transform override');
    assertEqual(movedLm.get_child_value(4).get_boolean(), false, 'layout primary preserved');
}

// buildTemporaryRotation：无 is-current 回退首个 mode；多屏/非法输入拒绝
{
    const fallbackState = makeState({
        connectors: [{
            name: 'eDP-1',
            modes: [
                {name: 'first-mode'},
                {name: 'second-mode'},
            ],
        }],
    });
    const built = buildTemporaryRotation(fallbackState, 1);
    const monitor = built.params.get_child_value(2).get_child_value(0).get_child_value(5).get_child_value(0);
    assertEqual(monitor.get_child_value(1).get_string()[0], 'first-mode', 'mode fallback first');

    const multi = makeState({
        logical: [
            {connector: 'eDP-1', transform: 0},
            {connector: 'HDMI-1', transform: 0},
        ],
        connectors: [
            {name: 'eDP-1', modes: [{name: 'internal'}]},
            {name: 'HDMI-1', modes: [{name: 'external'}]},
        ],
    });
    const multiResult = buildTemporaryRotation(multi, 1);
    assertEqual(multiResult.error, 'multi-monitor', 'reject multi-monitor');
    assertEqual(multiResult.params, undefined, 'reject multi-monitor no params');
    assertEqual(buildTemporaryRotation(makeState({logical: []}), 1).error, 'no-monitor', 'reject no-monitor');
    assertEqual(buildTemporaryRotation(makeState(), 4).error, 'invalid-transform', 'reject invalid transform high');
    assertEqual(buildTemporaryRotation(makeState(), -1).error, 'invalid-transform', 'reject invalid transform low');
    assertEqual(buildTemporaryRotation(makeState(), 1.5).error, 'invalid-transform', 'reject invalid transform float');
    assertEqual(buildTemporaryRotation(null, 1).error, 'invalid-state', 'reject invalid state');
    const missingConnector = makeState({
        logical: [{connector: 'DP-1', transform: 0}],
    });
    assertEqual(buildTemporaryRotation(missingConnector, 1).error, 'mode-not-found:DP-1', 'reject missing connector mode');
}

function createFakeScheduler() {
    let nextId = 1;
    const timers = new Map();
    const scheduled = [];
    const cancelled = [];
    return {
        scheduleTimeout(fn, ms) {
            const id = nextId++;
            timers.set(id, {fn, ms});
            scheduled.push({id, ms});
            return id;
        },
        cancelTimeout(id) {
            if (timers.delete(id))
                cancelled.push(id);
        },
        async run(id) {
            const timer = timers.get(id);
            if (!timer)
                return false;
            timers.delete(id);
            await timer.fn();
            return true;
        },
        async runNext() {
            const first = timers.keys().next();
            if (first.done)
                return false;
            const timer = timers.get(first.value);
            timers.delete(first.value);
            await timer.fn();
            return true;
        },
        pendingCount() {
            return timers.size;
        },
        scheduled,
        cancelled,
    };
}

function createFakeEnv({
    orientation = 'left-up',
    state = makeState(),
    claimError = null,
    applyError = null,
    releaseError = null,
} = {}) {
    const calls = {
        claim: 0,
        release: 0,
        getState: 0,
        apply: [],
        sequence: [],
    };
    let currentState = state;
    let currentOrientation = orientation;
    let currentClaimError = claimError;
    let currentApplyError = applyError;
    let currentReleaseError = releaseError;
    let subscribeCb = null;
    let unsubscribed = 0;
    const scheduler = createFakeScheduler();

    const fakes = {
        claimAccelerometer: async () => {
            calls.claim++;
            calls.sequence.push('claim');
            if (currentClaimError)
                throw new Error(currentClaimError);
        },
        releaseAccelerometer: async () => {
            calls.release++;
            calls.sequence.push('release');
            if (currentReleaseError)
                throw new Error(currentReleaseError);
        },
        getOrientation: async () => currentOrientation,
        subscribeOrientation: cb => {
            subscribeCb = cb;
            calls.sequence.push('subscribe');
            return () => {
                unsubscribed++;
                calls.sequence.push('unsubscribe');
                subscribeCb = null;
            };
        },
        getCurrentState: async () => {
            calls.getState++;
            calls.sequence.push('getState');
            return currentState;
        },
        applyMonitorsConfig: async params => {
            calls.apply.push(params);
            const transform = params.get_child_value(2).get_child_value(0).get_child_value(3).get_uint32();
            calls.sequence.push(`apply:${transform}`);
            if (currentApplyError)
                throw new Error(currentApplyError);
        },
        scheduleTimeout: scheduler.scheduleTimeout,
        cancelTimeout: scheduler.cancelTimeout,
    };

    return {
        calls,
        fakes,
        scheduler,
        get unsubscribed() {
            return unsubscribed;
        },
        get hasSubscriber() {
            return subscribeCb !== null;
        },
        setOrientation(value) {
            currentOrientation = value;
        },
        setState(value) {
            currentState = value;
        },
        setClaimError(value) {
            currentClaimError = value;
        },
        setApplyError(value) {
            currentApplyError = value;
        },
        async emit(value) {
            if (!subscribeCb)
                throw new Error('no orientation subscriber');
            return await subscribeCb(value);
        },
    };
}

function appliedTransforms(paramsList) {
    return paramsList.map(params =>
        params.get_child_value(2).get_child_value(0).get_child_value(3).get_uint32());
}

function createClock(start = 1000) {
    let current = start;
    return {
        now: () => current,
        advance: ms => {
            current += ms;
        },
    };
}

// 控制器：激活 apply
{
    const env = createFakeEnv({orientation: 'left-up', state: makeState({serial: 5})});
    const events = [];
    const controller = new RotationController({
        ...env.fakes,
        log: () => {},
        onStateChange: status => events.push(status),
    });
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'activate claim once');
    assertEqual(env.calls.release, 0, 'activate no release');
    assertEqual(env.calls.apply.length, 1, 'activate apply once');
    assertEqual(env.calls.apply[0].get_child_value(0).get_uint32(), 5, 'activate apply serial');
    assertEqual(env.calls.apply[0].get_child_value(1).get_uint32(), 1, 'activate apply temporary');
    assertEqual(appliedTransforms(env.calls.apply)[0], 1, 'activate apply left-up transform');
    assertEqual(status.active, true, 'activate status active');
    assertEqual(status.claimed, true, 'activate status claimed');
    assertEqual(status.baseline, 0, 'activate baseline recorded');
    assertEqual(status.appliedTransform, 1, 'activate applied transform');
    assertEqual(status.lastError, null, 'activate no error');
    assert(env.hasSubscriber, 'activate subscribed orientation');
    assert(events.length >= 1, 'activate notified state');
    await controller.destroy();
}

// 控制器：方向变化才 apply，相同不重复
{
    const env = createFakeEnv({orientation: 'left-up'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 1, 'direction initial apply once');

    await env.emit('left-up');
    assertEqual(env.calls.apply.length, 1, 'direction same as applied no duplicate');

    await env.emit('normal');
    assertEqual(env.calls.apply.length, 2, 'direction change applies again');
    assertEqual(appliedTransforms(env.calls.apply)[1], 0, 'direction change normal transform');

    await env.emit('normal');
    assertEqual(env.calls.apply.length, 2, 'direction repeated no duplicate');

    await env.emit('right-up');
    assertEqual(env.calls.apply.length, 3, 'direction change right-up applies');
    assertEqual(appliedTransforms(env.calls.apply)[2], 3, 'direction change right-up transform');

    await env.emit('undefined');
    assertEqual(env.calls.apply.length, 3, 'direction sentinel ignored');
    await controller.destroy();
}

// 控制器：锁屏停用先还原 baseline 再 release（lock=false/touchMode=false/mutter=false）
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    assert(logs.some(msg => msg.includes('route B: apply transform=1')), 'apply transition log');
    assert(logs.some(msg => msg.includes('route B: active (orientation=left-up, transform=1, baseline=0)')), 'active transition log');
    const seqBefore = env.calls.sequence.length;
    const status = await controller.update(eligibleInput({screenLocked: true}));
    const seq = env.calls.sequence.slice(seqBefore);
    const restoreIndex = seq.indexOf('apply:0');
    const releaseIndex = seq.indexOf('release');
    assert(restoreIndex >= 0, 'screen-lock deactivate restores baseline');
    assert(releaseIndex >= 0, 'screen-lock deactivate releases');
    assert(restoreIndex < releaseIndex, 'screen-lock restore before release');
    assertEqual(env.calls.release, 1, 'screen-lock deactivate release once');
    assertEqual(env.scheduler.pendingCount(), 0, 'screen-lock deactivate schedules no grace');
    assertEqual(env.unsubscribed, 1, 'screen-lock deactivate unsubscribes');
    assertEqual(status.active, false, 'screen-lock deactivate status inactive');
    assertEqual(status.claimed, false, 'screen-lock deactivate status unclaimed');
    assertEqual(status.reason, 'screen-locked', 'screen-lock deactivate reason recorded');
    assertEqual(status.appliedTransform, 0, 'screen-lock deactivate applied back to baseline');
    assertEqual(status.baseline, null, 'screen-lock deactivate clears baseline');
    assert(logs.some(msg => msg.includes('route B: restore baseline=0')), 'restore transition log');
    assert(logs.some(msg => msg.includes('route B: inactive (reason=screen-locked, restored=0, claimed=true)')), 'inactive transition log');
    await controller.destroy();
}

// 控制器：激活时 transform 等于当前 transform 跳过 apply；成功清理失败状态
{
    const env = createFakeEnv({orientation: 'normal', state: makeState({
        logical: [{connector: 'eDP-1', transform: 0}],
    }), claimError: 'transient claim failure'});
    const clock = createClock();
    const events = [];
    const controller = new RotationController({
        ...env.fakes,
        now: clock.now,
        log: () => {},
        onStateChange: status => events.push(status),
    });
    const failed = await controller.update(eligibleInput());
    assertEqual(failed.failureCount, 1, 'same-transform precondition failure counted');
    assert(failed.lastError.includes('transient claim failure'), 'same-transform precondition lastError');

    env.setClaimError(null);
    clock.advance(10000);
    const eventsBefore = events.length;
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 0, 'same-transform activation skips apply');
    assertEqual(status.active, true, 'same-transform activation active');
    assertEqual(status.appliedTransform, 0, 'same-transform appliedTransform current');
    assertEqual(status.baseline, 0, 'same-transform baseline preserved');
    assertEqual(status.failureCount, 0, 'same-transform activation clears failure count');
    assertEqual(status.lastError, null, 'same-transform activation clears lastError');
    assert(events.length > eventsBefore, 'same-transform activation notifies');

    await controller.update(eligibleInput({mutter: {managed: true}}));
    assertEqual(env.calls.apply.length, 0, 'same-baseline deactivation skips restore apply');
    assertEqual(env.calls.release, 0, 'same-baseline native deactivation defers release');
    assertEqual(env.scheduler.pendingCount(), 1, 'same-baseline native deactivation schedules grace');
    const reacquired = await controller.update(eligibleInput());
    assertEqual(reacquired.baseline, 0, 'same-baseline reactivation recaptures baseline');
    assertEqual(env.calls.claim, 2, 'same-baseline reactivation reuses claim');
    assertEqual(env.scheduler.pendingCount(), 0, 'same-baseline reactivation cancels grace');
    assertEqual(env.calls.release, 0, 'same-baseline reactivation releases nothing');
    await controller.destroy();
    assertEqual(env.calls.release, 1, 'same-baseline destroy releases once');
}

// 控制器：claim 连续失败 3 次后本会话停用（跨冷却）
{
    const env = createFakeEnv({claimError: 'claim failed'});
    const clock = createClock();
    const controller = new RotationController({...env.fakes, now: clock.now, log: () => {}});
    const s1 = await controller.update(eligibleInput());
    assertEqual(s1.active, false, 'claim fail 1 inactive');
    assertEqual(s1.failureCount, 1, 'claim fail 1 count');
    assert(s1.lastError.includes('claim failed'), 'claim fail 1 lastError');
    clock.advance(10000);
    await controller.update(eligibleInput());
    clock.advance(10000);
    const s3 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 3, 'claim attempted 3 times');
    assertEqual(s3.stoppedReason, 'failure-limit', 'claim fail stoppedReason');
    assertEqual(s3.reason, 'failure-limit', 'claim fail status reason');
    assertEqual(s3.failureCount, 3, 'claim fail count 3');
    clock.advance(60000);
    await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 3, 'stopped route B no further claim');
    assertEqual(env.calls.apply.length, 0, 'claim failure never applies');
    await controller.destroy();
}

// 控制器：apply 连续失败 3 次后释放并停用
{
    const env = createFakeEnv({applyError: 'apply failed'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const s1 = await controller.update(eligibleInput());
    assertEqual(s1.active, false, 'apply fail 1 inactive');
    assertEqual(s1.claimed, false, 'apply fail 1 released');
    assertEqual(env.calls.release, 1, 'apply fail 1 release called');
    assertEqual(env.unsubscribed, 1, 'apply fail 1 unsubscribed');
    assert(s1.lastError.includes('apply failed'), 'apply fail 1 lastError');
    assertEqual(s1.failureCount, 1, 'apply fail 1 count');

    await controller.update(eligibleInput());
    const s3 = await controller.update(eligibleInput());
    assertEqual(s3.stoppedReason, 'failure-limit', 'apply fail stoppedReason');
    assertEqual(env.calls.apply.length, 3, 'apply attempted 3 times');
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 3, 'apply stopped no further apply');
    assertEqual(env.calls.release, 3, 'each failed activation releases');
    await controller.destroy();
}

// 控制器：多屏拒绝不旋转
{
    const multiState = makeState({
        logical: [
            {connector: 'eDP-1', transform: 0},
            {connector: 'HDMI-1', transform: 0},
        ],
        connectors: [
            {name: 'eDP-1', modes: [{name: 'internal'}]},
            {name: 'HDMI-1', modes: [{name: 'external'}]},
        ],
    });
    const env = createFakeEnv({orientation: 'left-up', state: multiState});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const status = await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 0, 'multi-monitor no apply');
    assertEqual(status.active, false, 'multi-monitor inactive');
    assertEqual(status.reason, 'multi-monitor', 'multi-monitor reason');
    assertEqual(env.calls.release, 1, 'multi-monitor releases claim');
    assertEqual(status.failureCount, 0, 'multi-monitor not counted as failure');
    await controller.destroy();
}

// 控制器：destroy 清理信号、还原并 release，幂等
{
    const env = createFakeEnv({orientation: 'left-up'});
    const controller = new RotationController({...env.fakes, log: () => {}});
    await controller.update(eligibleInput());
    assertEqual(env.calls.apply.length, 1, 'destroy precondition applied');
    const promise = controller.destroy();
    assertEqual(env.unsubscribed, 1, 'destroy unsubscribes synchronously');
    const status = await promise;
    assertEqual(env.calls.apply.length, 2, 'destroy restores baseline');
    assertEqual(appliedTransforms(env.calls.apply)[1], 0, 'destroy restore transform 0');
    assertEqual(env.calls.release, 1, 'destroy releases claim');
    assertEqual(env.scheduler.pendingCount(), 0, 'destroy schedules no grace');
    assertEqual(status.active, false, 'destroy status inactive');
    assertEqual(status.reason, 'destroyed', 'destroy status reason');
    assertEqual(status.baseline, null, 'destroy status clears baseline');
    assertEqual(status.appliedTransform, 0, 'destroy status applied baseline');
    const seqBefore = env.calls.sequence.length;
    await controller.destroy();
    assertEqual(env.calls.sequence.length, seqBefore, 'destroy idempotent no extra calls');
    assertEqual(env.unsubscribed, 1, 'destroy unsubscribe once');
}

// 控制器：mutter 接管停用跳过 baseline 还原；延迟 2s release（handoff grace）
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    const applyBefore = env.calls.apply.length;
    const seqBefore = env.calls.sequence.length;
    const status = await controller.update(eligibleInput({mutter: {managed: true}}));
    const seq = env.calls.sequence.slice(seqBefore);
    assertEqual(env.calls.apply.length, applyBefore, 'native-managed deactivate no restore apply');
    assertEqual(seq.includes('apply:0'), false, 'native-managed deactivate no restore sequence');
    assertEqual(env.calls.release, 0, 'native-managed deactivate defers release');
    assertEqual(env.scheduler.scheduled.length, 1, 'native-managed grace scheduled once');
    assertEqual(env.scheduler.scheduled[0].ms, 2000, 'native-managed grace duration ms');
    assertEqual(env.scheduler.pendingCount(), 1, 'native-managed grace pending');
    assertEqual(env.unsubscribed, 1, 'native-managed deactivate unsubscribes');
    assertEqual(status.active, false, 'native-managed deactivate inactive');
    assertEqual(status.claimed, true, 'native-managed deactivate keeps claimed during grace');
    assertEqual(status.reason, 'mutter-managed', 'native-managed deactivate reason');
    assertEqual(status.appliedTransform, null, 'native-managed deactivate clears applied');
    assertEqual(status.baseline, null, 'native-managed deactivate clears baseline');
    assert(logs.some(msg => msg.includes(
        'route B: inactive (reason=mutter-managed, restored=skipped-native, claimed=true)')),
    'native-managed inactive transition log');
    assert(logs.some(msg => msg.includes('released claim (handoff grace)')) === false,
        'native-managed grace not released before timer');

    assertEqual(await env.scheduler.runNext(), true, 'native-managed grace timer runs');
    assertEqual(env.calls.release, 1, 'native-managed grace releases once');
    const afterGrace = controller.getStatus();
    assertEqual(afterGrace.claimed, false, 'native-managed grace clears claimed');
    assertEqual(env.scheduler.pendingCount(), 0, 'native-managed grace timer consumed');
    assert(logs.some(msg => msg.includes(
        '[surface-rotation-manager] route B: released claim (handoff grace)')),
    'handoff grace release log');
    await controller.destroy();
    assertEqual(env.calls.release, 1, 'native-managed destroy after grace no double release');
}

// 控制器：touch-mode=true（mutter 尚未翻转）停用同样跳过还原并延迟 release
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    const applyBefore = env.calls.apply.length;
    const status = await controller.update(eligibleInput({
        policy: {touchMode: true, lock: false},
        mutter: {managed: false},
    }));
    assertEqual(env.calls.apply.length, applyBefore, 'touch-mode skip deactivate no restore apply');
    assertEqual(appliedTransforms(env.calls.apply).includes(0), false, 'touch-mode skip deactivate no transform 0 apply');
    assertEqual(env.calls.release, 0, 'touch-mode skip deactivate defers release');
    assertEqual(env.scheduler.pendingCount(), 1, 'touch-mode skip grace scheduled');
    assertEqual(env.unsubscribed, 1, 'touch-mode skip deactivate unsubscribes');
    assertEqual(status.active, false, 'touch-mode skip deactivate inactive');
    assertEqual(status.claimed, true, 'touch-mode skip deactivate keeps claimed during grace');
    assertEqual(status.reason, 'touch-mode', 'touch-mode skip deactivate reason');
    assertEqual(status.appliedTransform, null, 'touch-mode skip deactivate clears applied');
    assertEqual(status.baseline, null, 'touch-mode skip deactivate clears baseline');
    assert(logs.some(msg => msg.includes(
        'route B: inactive (reason=touch-mode, restored=skipped-native, claimed=true)')),
    'touch-mode skip inactive transition log');
    assertEqual(await env.scheduler.runNext(), true, 'touch-mode grace timer runs');
    assertEqual(env.calls.release, 1, 'touch-mode grace releases once');
    assertEqual(controller.getStatus().claimed, false, 'touch-mode grace clears claimed');
    await controller.destroy();
    assertEqual(env.calls.release, 1, 'touch-mode destroy after grace no double release');
}

// 控制器：grace 期内重新激活 → 取消定时器、不重复 Claim、apply 正常
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'grace reactivation initial claim');
    await controller.update(eligibleInput({mutter: {managed: true}}));
    assertEqual(env.scheduler.pendingCount(), 1, 'grace reactivation timer pending');
    const graceId = env.scheduler.scheduled[0].id;
    const reactivated = await controller.update(eligibleInput());
    assertEqual(reactivated.active, true, 'grace reactivation active');
    assertEqual(reactivated.claimed, true, 'grace reactivation claimed');
    assertEqual(env.calls.claim, 1, 'grace reactivation skips ClaimAccelerometer');
    assertEqual(env.calls.apply.length, 2, 'grace reactivation applies normally');
    assertEqual(env.scheduler.pendingCount(), 0, 'grace reactivation cancels timer');
    assert(env.scheduler.cancelled.includes(graceId), 'grace reactivation cancelled handle');
    assertEqual(await env.scheduler.runNext(), false, 'grace reactivation cancelled timer not run');
    assertEqual(env.calls.release, 0, 'grace reactivation no release');
    await controller.destroy();
    assertEqual(env.calls.release, 1, 'grace reactivation destroy releases once');
}

// 控制器：grace 期内 destroy → 立即 release 一次，定时器不再触发
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    await controller.update(eligibleInput({mutter: {managed: true}}));
    assertEqual(env.scheduler.pendingCount(), 1, 'grace destroy timer pending');
    const graceId = env.scheduler.scheduled[0].id;
    const destroyPromise = controller.destroy();
    assertEqual(env.scheduler.pendingCount(), 0, 'grace destroy cancels timer');
    assert(env.scheduler.cancelled.includes(graceId), 'grace destroy cancelled handle');
    const status = await destroyPromise;
    assertEqual(env.calls.release, 1, 'grace destroy releases immediately once');
    assertEqual(status.claimed, false, 'grace destroy clears claimed');
    assertEqual(await env.scheduler.runNext(), false, 'grace destroy cancelled timer not run');
    assertEqual(env.calls.release, 1, 'grace destroy no delayed release');
    assert(logs.some(msg => msg.includes(
        'route B: inactive (reason=destroyed, restored=none, claimed=true)')),
    'grace destroy inactive log');
}


// 控制器：方向锁定（orientation-lock）停用不还原 baseline，仅 release；解锁后重新捕获 baseline
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    const applyBefore = env.calls.apply.length;
    const seqBefore = env.calls.sequence.length;
    const locked = await controller.update(eligibleInput({policy: {lock: true}}));
    const seq = env.calls.sequence.slice(seqBefore);
    assertEqual(env.calls.apply.length, applyBefore, 'locked deactivate no restore apply');
    assertEqual(seq.includes('apply:0'), false, 'locked deactivate no restore sequence');
    assertEqual(env.calls.release, 1, 'locked deactivate releases immediately');
    assertEqual(env.scheduler.pendingCount(), 0, 'locked deactivate schedules no grace');
    assertEqual(env.unsubscribed, 1, 'locked deactivate unsubscribes');
    assertEqual(locked.active, false, 'locked deactivate inactive');
    assertEqual(locked.claimed, false, 'locked deactivate unclaimed');
    assertEqual(locked.reason, 'orientation-locked', 'locked deactivate reason');
    assertEqual(locked.appliedTransform, null, 'locked deactivate clears applied');
    assertEqual(locked.baseline, null, 'locked deactivate clears baseline');
    assert(logs.some(msg => msg.includes(
        'route B: inactive (reason=orientation-locked, restored=skipped-locked, claimed=true)')),
    'locked inactive transition log');

    // 锁定停用未回正：当前 logical transform 仍为 route B 之前应用的 1；解锁后重新捕获 baseline=1
    env.setState(makeState({logical: [{connector: 'eDP-1', transform: 1}]}));
    const unlocked = await controller.update(eligibleInput({policy: {lock: false}}));
    assertEqual(unlocked.active, true, 'unlock reactivation active');
    assertEqual(unlocked.claimed, true, 'unlock reactivation claimed');
    assertEqual(unlocked.baseline, 1, 'unlock reactivation recaptures current transform baseline');
    assertEqual(unlocked.appliedTransform, 1, 'unlock reactivation applied current transform');
    assertEqual(env.calls.apply.length, applyBefore, 'unlock reactivation same transform skips apply');
    assertEqual(env.calls.claim, 2, 'unlock reactivation claims again');
    assert(logs.some(msg => msg.includes(
        'route B: active (orientation=left-up, transform=1, baseline=1)')),
    'unlock reactivation active log');
    await controller.destroy();
}

// 控制器：destroy 时 mutter 已托管同样跳过还原
{
    const env = createFakeEnv({orientation: 'left-up'});
    const logs = [];
    const controller = new RotationController({...env.fakes, log: msg => logs.push(msg)});
    await controller.update(eligibleInput());
    const pendingUpdate = controller.update(eligibleInput({mutter: {managed: true}}));
    const status = await controller.destroy();
    await pendingUpdate;
    assertEqual(env.calls.apply.length, 1, 'destroy native-managed skips restore apply');
    assertEqual(env.calls.release, 1, 'destroy native-managed releases');
    assertEqual(env.unsubscribed, 1, 'destroy native-managed unsubscribes');
    assertEqual(status.active, false, 'destroy native-managed inactive');
    assertEqual(status.claimed, false, 'destroy native-managed unclaimed');
    assertEqual(status.appliedTransform, null, 'destroy native-managed clears applied');
    assertEqual(status.baseline, null, 'destroy native-managed clears baseline');
    assert(logs.some(msg => msg.includes(
        'route B: inactive (reason=destroyed, restored=skipped-native, claimed=true)')),
    'destroy native-managed inactive transition log');
}

// 控制器：baseline 停用后清空，再次激活重新捕获当前 transform
{
    const env = createFakeEnv({orientation: 'left-up', state: makeState({
        logical: [{connector: 'eDP-1', transform: 0}],
    })});
    const controller = new RotationController({...env.fakes, log: () => {}});
    const first = await controller.update(eligibleInput());
    assertEqual(first.baseline, 0, 'baseline first activation');
    assertEqual(first.appliedTransform, 1, 'baseline first apply');
    const afterFirst = await controller.update(eligibleInput({screenLocked: true}));
    assertEqual(afterFirst.baseline, null, 'baseline cleared after first deactivate');
    assertEqual(appliedTransforms(env.calls.apply).slice(-1)[0], 0, 'first deactivate restores old baseline');

    env.setState(makeState({logical: [{connector: 'eDP-1', transform: 2}]}));
    const second = await controller.update(eligibleInput());
    assertEqual(second.active, true, 'reactivation active');
    assertEqual(second.baseline, 2, 'reactivation recaptures current transform as baseline');
    assertEqual(second.appliedTransform, 1, 'reactivation applies orientation transform');
    const afterSecond = await controller.update(eligibleInput({screenLocked: true}));
    assertEqual(afterSecond.baseline, null, 'baseline cleared after second deactivate');
    assertEqual(appliedTransforms(env.calls.apply).slice(-1)[0], 2, 'second deactivate restores new baseline');
    await controller.destroy();
}

// 控制器：claim 等待成功期间输入失效 → release、不 apply、不记失败
{
    const env = createFakeEnv({orientation: 'left-up'});
    let releaseClaim;
    let signalStarted;
    const claimGate = new Promise(resolve => {
        releaseClaim = resolve;
    });
    const started = new Promise(resolve => {
        signalStarted = resolve;
    });
    const fakes = {
        ...env.fakes,
        claimAccelerometer: async () => {
            env.calls.claim++;
            env.calls.sequence.push('claim');
            signalStarted();
            await claimGate;
        },
    };
    const logs = [];
    const controller = new RotationController({...fakes, log: msg => logs.push(msg)});
    const first = controller.update(eligibleInput());
    await started;
    const second = controller.update(eligibleInput({mutter: {managed: true}}));
    releaseClaim();
    const status = await first;
    await second;
    assertEqual(env.calls.claim, 1, 'claim-wait success claim once');
    assertEqual(env.calls.apply.length, 0, 'claim-wait success invalid no apply');
    assertEqual(env.calls.release, 1, 'claim-wait success invalid releases once');
    assertEqual(status.active, false, 'claim-wait success invalid inactive');
    assertEqual(status.claimed, false, 'claim-wait success invalid unclaimed');
    assertEqual(status.failureCount, 0, 'claim-wait success invalid no failure count');
    assertEqual(status.lastError, null, 'claim-wait success invalid no lastError');
    assertEqual(status.reason, 'mutter-managed', 'claim-wait success invalid reason');
    assert(logs.some(msg => msg.includes('route B') && msg.includes('claim failed')) === false,
        'claim-wait success invalid no failure log');
    await controller.destroy();
}

// 控制器：claim 等待失败期间输入失效 → 不记失败、不进入冷却
{
    const env = createFakeEnv({orientation: 'left-up'});
    let phase = 'gate';
    let rejectClaim;
    let signalStarted;
    const claimGate = new Promise((_resolve, reject) => {
        rejectClaim = reject;
    });
    const started = new Promise(resolve => {
        signalStarted = resolve;
    });
    const fakes = {
        ...env.fakes,
        claimAccelerometer: async () => {
            env.calls.claim++;
            env.calls.sequence.push('claim');
            if (phase === 'gate') {
                signalStarted();
                await claimGate;
            }
        },
    };
    const checker = createClock();
    const controller = new RotationController({...fakes, now: checker.now, log: () => {}});
    const first = controller.update(eligibleInput());
    await started;
    const second = controller.update(eligibleInput({mutter: {managed: true}}));
    rejectClaim(new Error('late claim failure'));
    const invalidStatus = await first;
    await second;
    assertEqual(invalidStatus.failureCount, 0, 'claim-wait failure invalid no failure count');
    assertEqual(invalidStatus.lastError, null, 'claim-wait failure invalid no lastError');
    assertEqual(invalidStatus.reason, 'mutter-managed', 'claim-wait failure invalid reason');
    assertEqual(invalidStatus.stoppedReason, null, 'claim-wait failure invalid no stopped');
    assertEqual(env.calls.release, 0, 'claim-wait failure invalid no release');

    phase = 'ok';
    const recovered = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 2, 'claim-wait failure invalid no cooldown attempt');
    assertEqual(recovered.active, true, 'claim-wait failure invalid reused immediately');
    assertEqual(env.calls.apply.length, 1, 'claim-wait failure invalid later applies');
    await controller.destroy();
}

// 控制器：claim 失败 10s 冷却内不重试、不增失败计数；冷却后可重试
{
    const env = createFakeEnv({claimError: 'claim boom'});
    const clock = createClock(1000);
    const controller = new RotationController({...env.fakes, now: clock.now, log: () => {}});
    const s1 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'cooldown first claim attempt');
    assertEqual(s1.failureCount, 1, 'cooldown first failure counted');
    assert(s1.lastError.includes('claim boom'), 'cooldown first lastError');

    clock.advance(5000);
    const s2 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'cooldown blocks retry at 5s');
    assertEqual(s2.failureCount, 1, 'cooldown blocked does not add failure count');

    clock.advance(4999);
    const s3 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 1, 'cooldown blocks retry before 10s');
    assertEqual(s3.failureCount, 1, 'cooldown before boundary no failure count');

    clock.advance(1);
    const s4 = await controller.update(eligibleInput());
    assertEqual(env.calls.claim, 2, 'cooldown allows retry at 10s');
    assertEqual(s4.failureCount, 2, 'cooldown retry failure counted');
    await controller.destroy();
}

if (failures === 0) {
    console.log(`OK: rotationController ${checks} checks passed`);
    imports.system.exit(0);
} else {
    console.error(`FAIL: rotationController ${failures}/${checks} checks failed`);
    imports.system.exit(1);
}
