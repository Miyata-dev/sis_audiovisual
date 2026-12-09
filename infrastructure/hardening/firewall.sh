#!/usr/bin/env bash
set -euo pipefail

# 1. Política default-deny en host (UFW)
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 10.0.0.0/16 to any port 22 proto tcp comment 'SSH solo VPC / Instance Connect'
sudo ufw allow 80/tcp comment 'HTTP proxy'
sudo ufw allow 443/tcp comment 'HTTPS proxy'
sudo ufw --force enable

# 2. Filtrar puertos publicados por Docker (evita bypass de UFW)
sudo iptables -F DOCKER-USER
sudo iptables -A DOCKER-USER -i lo -j RETURN
sudo iptables -A DOCKER-USER -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
sudo iptables -A DOCKER-USER -s 10.0.0.0/16 -j RETURN
sudo iptables -A DOCKER-USER -s 172.16.0.0/12 -j RETURN
sudo iptables -A DOCKER-USER -p tcp -m conntrack --ctorigdstport 80 -j RETURN
sudo iptables -A DOCKER-USER -p tcp -m conntrack --ctorigdstport 443 -j RETURN
sudo iptables -A DOCKER-USER -j DROP