#!/usr/bin/env bash
# T-1 实验后清理：移除 debug drop-in 并重启 iio-sensor-proxy。
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "需要 root：sudo $0" >&2
  exit 1
fi

drop_dir=/etc/systemd/system/iio-sensor-proxy.service.d
drop_file="$drop_dir/99-srm-t1-debug.conf"

rm -f "$drop_file"
rmdir --ignore-fail-on-non-empty "$drop_dir" 2>/dev/null || true

systemctl daemon-reload
systemctl restart iio-sensor-proxy.service
systemctl show iio-sensor-proxy.service -p ActiveState -p Environment
