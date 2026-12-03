#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'TEXT'
Первичная настройка чистого сервера Ubuntu 24.04 под стенд ГеоСтарт.

  sudo bash setup_vps.sh

Скрипт запускается один раз от root. Он обновляет пакеты, включает автоматические
обновления безопасности, ставит Docker из репозитория Ubuntu, создаёт пользователя
geostart с uid 1000 и копирует ему ключи SSH root, добавляет файл подкачки 2 ГБ,
открывает в брандмауэре только порты 22, 80 и 443 и запрещает вход по паролю.
Перед запуском убедитесь, что вход по ключу SSH работает, иначе после скрипта
войти на сервер не получится.
TEXT
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  usage
  exit 0
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "Запустите скрипт от root: sudo bash setup_vps.sh" >&2
  exit 1
fi
if [ ! -s /root/.ssh/authorized_keys ]; then
  echo "У root нет ключей SSH в /root/.ssh/authorized_keys, вход по паролю отключать нельзя" >&2
  exit 1
fi

USER_NAME=geostart
USER_ID=1000
SWAP_FILE=/swapfile
SWAP_SIZE=2G

step() {
  echo "==> $*"
}

step "Обновление пакетов"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -y -q
apt-get install -y -q docker.io docker-compose-v2 ufw unattended-upgrades python3 curl unzip
systemctl enable --now docker
dpkg-reconfigure -f noninteractive unattended-upgrades

step "Пользователь ${USER_NAME}"
if ! id "$USER_NAME" >/dev/null 2>&1; then
  if getent passwd "$USER_ID" >/dev/null; then
    useradd --create-home --shell /bin/bash "$USER_NAME"
  else
    useradd --create-home --shell /bin/bash --uid "$USER_ID" "$USER_NAME"
  fi
fi
usermod -aG docker "$USER_NAME"
install -d -m 700 -o "$USER_NAME" -g "$USER_NAME" "/home/${USER_NAME}/.ssh"
install -m 600 -o "$USER_NAME" -g "$USER_NAME" /root/.ssh/authorized_keys "/home/${USER_NAME}/.ssh/authorized_keys"
install -d -o "$USER_NAME" -g "$USER_NAME" "/home/${USER_NAME}/geostart"

step "Файл подкачки ${SWAP_SIZE}"
if ! swapon --show | grep -q "$SWAP_FILE"; then
  fallocate -l "$SWAP_SIZE" "$SWAP_FILE"
  chmod 600 "$SWAP_FILE"
  mkswap "$SWAP_FILE" >/dev/null
  swapon "$SWAP_FILE"
  grep -q "$SWAP_FILE" /etc/fstab || echo "$SWAP_FILE none swap sw 0 0" >> /etc/fstab
fi

step "Брандмауэр: открыты 22, 80, 443"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

step "Вход по SSH только по ключу"
cat > /etc/ssh/sshd_config.d/60-geostart.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
CONF
sshd -t
systemctl reload ssh

step "Готово"
echo "Пользователь: ${USER_NAME} (uid $(id -u "$USER_NAME"), gid $(id -g "$USER_NAME"))"
docker --version
docker compose version
ufw status | head -8
free -h | head -3
