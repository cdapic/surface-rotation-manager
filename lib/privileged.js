// 唯一提权出口。命令路径与参数固定，不接受外部输入。
export class PrivilegedActions {
    async restartSensorProxy() {
        throw new Error('PrivilegedActions.restartSensorProxy: not implemented (V0.3)');
    }
}
