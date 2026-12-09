#!/usr/bin/env bash
set -euo pipefail

# 1. Hardening de acceso remoto SSH
cat <<'SSHEOF' | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null
PermitRootLogin no
PasswordAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
ClientAliveInterval 300
ClientAliveCountMax 2
AllowUsers ubuntu
SSHEOF

sudo sshd -t
sudo systemctl reload ssh

# 2. Protección contra fuerza bruta con fail2ban (backend systemd para Ubuntu 24.04)
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban

cat <<'F2BEOF' | sudo tee /etc/fail2ban/jail.local >/dev/null
[DEFAULT]
backend = systemd
bantime = 1h
findtime = 10m
maxretry = 3

[sshd]
enabled = true
port = ssh
F2BEOF

sudo systemctl enable --now fail2ban

# 3. Persistir reglas UFW + DOCKER-USER tras reinicios sin desinstalar UFW
cat <<'SVCEOF' | sudo tee /etc/systemd/system/docker-user-firewall.service >/dev/null
[Unit]
Description=Aplicar reglas UFW y DOCKER-USER tras iniciar Docker
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/opt/sisaudiovisual/infrastructure/hardening/firewall.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
SVCEOF

sudo systemctl daemon-reload
sudo systemctl enable docker-user-firewall.service
