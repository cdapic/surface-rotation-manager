// 只读探测：Type Cover 触摸板报告描述符（sysfs）。不 root、不走 D-Bus、无副作用。
// 判定依据：偏移 578 是 Report 8 Input Mode 的特征 usage；被屏蔽为 0x00 时
// hid-multitouch 无法切到多点触控模式，触摸板停在单指指针模式。
import Gio from 'gi://Gio';

const HID_DEVICES_DIR = '/sys/bus/hid/devices';
const TYPECOVER_ID_PREFIX = '0003:045E:09B5.';
const TOUCHPAD_DESCRIPTOR_SIZE = 614;
const INPUT_MODE_OFFSET = 578;
const INPUT_MODE_VALUE = 0x52;

export function classifyTouchpadDescriptor(bytes) {
    if (!bytes || bytes.length !== TOUCHPAD_DESCRIPTOR_SIZE)
        return {state: 'unknown'};
    if (bytes[INPUT_MODE_OFFSET] === 0x00)
        return {state: 'degraded'};
    if (bytes[INPUT_MODE_OFFSET] === INPUT_MODE_VALUE)
        return {state: 'ok'};
    return {state: 'unknown'};
}

export function buildTouchpadFixCommand(hidId) {
    return `sudo udev-hid-bpf remove /sys/bus/hid/devices/${hidId} && sudo sh -c 'echo ${hidId} > /sys/bus/hid/drivers/hid-multitouch/unbind; sleep 1; echo ${hidId} > /sys/bus/hid/drivers/hid-multitouch/bind'`;
}

function listTypecoverDescriptorPaths() {
    const paths = [];
    try {
        const dir = Gio.File.new_for_path(HID_DEVICES_DIR);
        const enumerator = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (name.startsWith(TYPECOVER_ID_PREFIX))
                paths.push(`${HID_DEVICES_DIR}/${name}/report_descriptor`);
        }
        enumerator.close(null);
    } catch {
        // sysfs 不可读时按未发现处理
    }
    return paths;
}

function readDescriptorAsync(path) {
    return new Promise((resolve, reject) => {
        try {
            const file = Gio.File.new_for_path(path);
            file.load_contents_async(null, (source, res) => {
                try {
                    const [ok, contents] = source.load_contents_finish(res);
                    if (!ok) {
                        reject(new Error(`读取失败: ${path}`));
                        return;
                    }
                    resolve(contents);
                } catch (e) {
                    reject(e);
                }
            });
        } catch (e) {
            reject(e);
        }
    });
}

function hidIdFromDescriptorPath(path) {
    const parts = String(path).split('/').filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : null;
}

export class TouchpadProbe {
    constructor({
        listDescriptorPaths = listTypecoverDescriptorPaths,
        readDescriptor = readDescriptorAsync,
    } = {}) {
        this._listDescriptorPaths = listDescriptorPaths;
        this._readDescriptor = readDescriptor;
    }

    async probe() {
        let paths = [];
        try {
            paths = await this._listDescriptorPaths() ?? [];
        } catch {
            paths = [];
        }

        for (const path of paths) {
            let bytes;
            try {
                bytes = await this._readDescriptor(path);
            } catch {
                continue;
            }
            if (!bytes || bytes.length !== TOUCHPAD_DESCRIPTOR_SIZE)
                continue;
            const hidId = hidIdFromDescriptorPath(path);
            const {state} = classifyTouchpadDescriptor(bytes);
            if (state === 'degraded') {
                return {state, hidId, command: buildTouchpadFixCommand(hidId)};
            }
            return {state, hidId, command: null};
        }
        return {state: 'absent', hidId: null, command: null};
    }
}
