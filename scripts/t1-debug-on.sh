#!/usr/bin/env bash
# T-1 实验用：为 iio-sensor-proxy 临时开启 debug 日志并重启服务。
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "需要 root：sudo $0" >&2
  exit 1
fi

drop_dir=/etc/systemd/system/iio-sensor-proxy.service.d
drop_file="$drop_dir/99-srm-t1-debug.conf"

install -d -m 0755 "$drop_dir"
cat > "$drop_file" <<'EOF'
[Service]
Environment=G_MESSAGES_DEBUG=all
EOF

systemctl daemon-reload
systemctl restart iio-sensor-proxy.service
systemctl show iio-sensor-proxy.service -p ActiveState -p Environment
