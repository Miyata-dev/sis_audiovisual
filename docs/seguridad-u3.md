# Informe de Seguridad y Hardening — Unidad 3
**Proyecto:** Sistema Audiovisual (`sisaudiovisual`)  
**Dominio:** `https://sisaudiovisual-utalca.duckdns.org`  
**Cuenta AWS:** `960589047484` (`us-east-1`)  

---

## 1. Arquitectura de Red y Alta Disponibilidad (VPC, ASG y Docker)
- **Subredes Públicas (Edge):** **Network Load Balancer (NLB)** y **NAT Gateway**; el NLB recibe tráfico TCP en los puertos `80` y `443` y lo reenvía directamente (TCP passthrough) al Target Group privado.
- **Subredes Privadas (`10.0.0.0/16`):**
  - Instancias EC2 (Ubuntu 24.04 LTS) administradas por el **Auto Scaling Group (`sisaudiovisual-asg-grupo-VicenteCarlos`)**, desplegadas desde una **AMI personalizada endurecida** con **IMDSv2 obligatorio** (`HttpTokens: required`) y sin IP pública asignada.
  - Base de datos administrada **Amazon RDS PostgreSQL** (`sistema_votos`), aislada sin acceso a Internet.
- **Security Groups:**
  - *EC2/Proxy:* Permite `80/tcp` y `443/tcp` desde el NLB/VPC; puerto `22/tcp` restringido a `10.0.0.0/16` (EC2 Instance Connect Endpoint).
  - *RDS:* Permite `5432/tcp` únicamente desde el Security Group de las instancias EC2.
- **Red Docker:** Solo `sis-audiovisual-proxy` publica puertos al host (`80->8080`, `443->8443`). `backend`, `frontend`, `ai-service`, `ollama` y `grafana` operan aislados en redes internas (`publica` e `interna` con `internal: true`).

---

## 2. Hardening Aplicado
- **SSH (`infrastructure/hardening/ssh_fail2ban.sh`):** `PermitRootLogin no`, `PasswordAuthentication no`, `PubkeyAuthentication yes`, `MaxAuthTries 3`, `ClientAliveInterval 600`, `AllowUsers ubuntu`.
- **Fail2ban:** Jail `sshd` con `backend = systemd`, `maxretry = 3`, `bantime = 1h` e `ignoreip = 127.0.0.1/8 ::1 10.0.0.0/16`.
- **Firewall (`infrastructure/hardening/firewall.sh`):** UFW en modo *default-deny* (`22/tcp` solo VPC, `80/tcp`, `443/tcp`) y cadena `DOCKER-USER` (`ctorigdstport 80` y `443` + `DROP` final) persistida ante reinicios y nuevas AMIs mediante `sisaudiovisual-firewall.service` (`systemd`).
- **Contenedores (`docker-compose.yml`):** Usuarios sin privilegios (`nginx-unprivileged`), `cap_drop: [ALL]`, `no-new-privileges:true`, límites de CPU/RAM y *healthchecks* en los 6 servicios.
- **Proxy HTTPS:** Redirección `301` de HTTP a HTTPS, renovación automática verificada (`certbot renew --dry-run`), `server_tokens off`, `Strict-Transport-Security` (HSTS), `Content-Security-Policy` (CSP), `X-Frame-Options` y `X-Content-Type-Options`.

---

## 3. Criptografía, Secretos y Respaldos

### 3.1 Mapa Criptográfico
| Activo / Capa | Estado | Protocolo / Cifrado | Gestión de Claves / Certificados | Evidencia |
| :--- | :--- | :--- | :--- | :--- |
| **Tráfico Web Público** | En tránsito | TLS 1.2 / 1.3 (AEAD + Forward Secrecy) | Let's Encrypt (`2026-12-07` a `2027-03-07`) + renovación automática (`certbot renew --dry-run`) | `testssl_despues.txt` |
| **Backend -> RDS** | En tránsito | TLS (`sslmode=require`) | Certificado CA de Amazon RDS | `start-with-secrets.mjs` |
| **Acceso S3** | En tránsito | HTTPS obligatorio (`aws:SecureTransport`) | Política `DenegarSiNoEsTLS` en ambos buckets | `cifrado_reposo_despues.txt` |
| **Volúmenes EBS (`55G`, `40G`)** | En reposo | AES-256 | AWS KMS (`key/02ff95f7-38fd-405c-8f39-5374314d7b6d`) | `cifrado_reposo_despues.txt` |
| **Base de Datos RDS** | En reposo | AES-256 | AWS KMS administrada | Consola RDS |
| **Bucket S3 Respaldos** | En reposo | SSE-KMS + Bucket Key | KMS CMK (`key/d0db23bd-f7e4-415a-bcfc-9612def1ea50`) | `cifrado_reposo_despues.txt` |
| **Bucket S3 Contenido** | En reposo | SSE-S3 (`AES256`) + Bucket Key | Clave administrada S3 | `cifrado_reposo_despues.txt` |

### 3.2 Gestión de Secretos e Inventario Sensible
- **Datos protegidos:** Credenciales y hashes (`User`), sesiones (`JWT_SECRET`), registros de votación/asistencia (`Attendance`, `Vote`, `SpeakingRequest`) y archivos audiovisuales (`MediaFile`).
- **AWS Secrets Manager:** El rol EC2 (`equipo-sisaudiovisual-s3-backend`) aplica mínimo privilegio con `secretsmanager:GetSecretValue` solo sobre `rds!db-fb1ec679-b8ff-4237-a414-c7ae7b1946df-iGwd9M` y `sisaudiovisual/backend-app-B17jfC`.
- **Limitación ante rotación de secretos:** `start-with-secrets.mjs` lee los secretos una sola vez al iniciar el proceso Node.js (`process.env`). Ante una rotación automática cada 7 días, se requiere reiniciar el contenedor (`docker compose restart backend`) para recargar credenciales.

### 3.3 Respaldos y Prueba de Restauración
- **Automatización:** Cron diario (`0 3 * * *` en `/etc/cron.d/backup-db`) ejecuta `/usr/local/bin/backup-db.sh` hacia `s3://sisaudiovisual-respaldos-vicentecarlos/` con versionado activo y bloqueo público (4/4).
- **Restauración verificada (`respaldo_restauracion_despues.txt`):** Se descargó `db-2026-12-09-0300.sql.gz` desde S3 y se restauró en PostgreSQL 16, recuperando las 9 tablas (`Attendance`, `MediaFile`, `Role`, `Session`, `SpeakingRequest`, `User`, `Vote`, `VotingEvent`, `_prisma_migrations`).

---

## 4. Evidencia Comparativa (Antes vs. Después)

| Herramienta / Control | Antes | Después | Resultado / Justificación |
| :--- | :--- | :--- | :--- |
| **Lynis (SO)** | Sin hardening | **Hardening Index: 67** (1 Warning) | SSH, `fail2ban`, UFW y actualizaciones `apt` aplicadas |
| **Nmap Externo** | Puertos internos visibles | Solo **`80/tcp` y `443/tcp` abiertos** | Puertos `22`, `3000`, `5432`, `8000`, `8080`, `11434` filtrados |
| **Firewall Host y Segmentación** | Sin UFW ni filtro en `DOCKER-USER` | **UFW `default-deny` + `DOCKER-USER` (`DROP`)** | Evita bypass de puertos publicados por Docker; RDS (`5432`) accesible solo desde SG de EC2 |
| **testssl.sh (TLS)** | HTTP sin cifrar / sin HSTS | **TLS 1.2/1.3, Forward Secrecy, HSTS, CSP** | Sin vulnerabilidades (Heartbleed, POODLE, BEAST, LOGJAM, SWEET32) |
| **Gitleaks** | Secreto de plantilla en historial | **0 leaks activos** | Remediado en commit `bbef038`; 3 falsos positivos en `.gitleaksignore` |
| **Base de Datos Local** | Contenedor `postgres` (33 CVEs) | **0 (Migrada a Amazon RDS)** | Superficie eliminada del host; aislada en VPC con KMS |
| **Trivy (Contenedores)** | `backend`: 68 CVEs | `backend`: **65 CVEs** (`2 CRITICAL`, `63 HIGH`); `ai-service`: 589; `grafana`: 165; `proxy`: 78; `frontend`: 78; `ollama`: 58 | **Riesgo residual aceptado:** CVEs en paquetes base *upstream* sin parche disponible; mitigados con `cap_drop: ALL`, usuarios no-root y red aislada |
| **S3 Contenido** | Sin versionado ni política TLS | **SSE-S3 + Versionado + Política TLS** | Cumple cifrado en reposo, tránsito y bloqueo público |

---

## 5. Responsabilidad Compartida, Riesgos Residuales y Limitaciones
- **Modelo de Responsabilidad Compartida:**
  - *AWS:* Seguridad física, red/hypervisor, hardware HSM de KMS, disponibilidad de S3 y parches del motor RDS.
  - *Equipo:* Subredes VPC, Security Groups, hardening Ubuntu (UFW, SSH, `fail2ban`), endurecimiento Docker, políticas IAM de mínimo privilegio, TLS y pruebas de restauración.
- **Riesgos residuales técnicos aceptados:**
  - *Ausencia de WAF en Capa 7:* El Network Load Balancer opera en Capa 4 (TCP) y el firewall filtra por IP/puerto sin inspección profunda HTTP; se mitiga mediante validación estricta en NestJS, consultas parametrizadas con Prisma y cabeceras CSP en Nginx.
  - *Dependencia de DNS dinámico gratuito (`DuckDNS`):* Una caída del proveedor externo afectaría la resolución de nombres sin comprometer la disponibilidad interna en AWS (mitigable en producción migrando a Amazon Route 53).
  - *CVEs en imágenes base upstream y recarga de secretos:* Mitigados mediante ejecución sin privilegios (`cap_drop: ALL`, usuarios no-root), segmentación de red interna y reinicio controlado tras la rotación automática de Secrets Manager.
- **Limitaciones de cuenta compartida (`960589047484`):** El perfil IAM de la EC2 no tiene permisos de inventario global (`ec2:DescribeVolumes`) y la cuenta restringe acciones administrativas de facturación (`ce:ListCostAllocationTags`, verificación de correo en Budgets). Las evidencias de EBS e IAM se extrajeron mediante el usuario `equipo2` en AWS CloudShell.
- **Limitación de filtrado de costos por etiquetas (AWS Budgets):** Aunque los recursos del proyecto (EC2, EBS, RDS, S3 y KMS) cuentan con etiquetas de identificación, AWS exige activarlas previamente como *Cost Allocation Tags* (`ce:UpdateCostAllocationTagsStatus` / `ce:ListCostAllocationTags`) en la consola global de Billing para habilitarlas en Cost Explorer y AWS Budgets. Debido a las restricciones IAM de la cuenta compartida, no es posible activar etiquetas de asignación de costos ni desglosar el gasto por proyecto, por lo que el monitoreo presupuestario queda limitado al nivel general de servicios/cuenta.