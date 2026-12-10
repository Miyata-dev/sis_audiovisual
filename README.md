# Sistema Audiovisual

Plataforma web para el Gobierno Regional del Biobío que permite transmitir sesiones en vivo, gestionar votaciones del consejo y consultar un historial de sesiones con video, acta y transcripción. Incluye un chat con inteligencia artificial para resolver dudas sobre el contenido de cada sesión.

- **Curso:** Administración de Redes y Sistemas Computacionales — **Unidad 3** (Universidad de Talca)
- **Integrantes:** Carlos Hormazabal, Vicente Farías
- **Despliegue en producción:** `https://sisaudiovisual-utalca.duckdns.org` (`us-east-1`)

---

## Arquitectura

El sistema se despliega en **Amazon Web Services (AWS)** bajo un modelo multicapa de **defensa en profundidad**, combinando una VPC segmentada en subredes públicas y privadas, instancias EC2 endurecidas administradas por un Auto Scaling Group y servicios gestionados de datos y secretos:

| Componente | Tecnología | Función |
| :--- | :--- | :--- |
| **DNS Dinámico** | DuckDNS | Resolución del dominio `sisaudiovisual-utalca.duckdns.org` hacia el balanceador de carga. |
| **Balanceador de carga** | AWS Network Load Balancer (NLB) | Único punto de entrada público (*TCP passthrough* en puertos `80` y `443`) hacia el Target Group privado. |
| **Proxy inverso / Gateway** | Nginx (`nginx-unprivileged` en Docker) | Único contenedor con puertos publicados al host. Termina cifrado TLS 1.2/1.3 (Let's Encrypt), enruta `/` al frontend y `/api/*` al backend. |
| **`frontend`** | React + Nginx (Docker) | Interfaz web de usuario, aislada sin exposición directa al exterior. |
| **`backend`** | NestJS + Prisma (Docker) | Lógica de negocio, autenticación, gestión de votaciones y orquestación de archivos e IA. |
| **`ai-service`** | FastAPI + `faster-whisper` (Docker) | Transcripción automática de sesiones audiovisuales y procesamiento de consultas sobre actas. |
| **`ollama`** | Ollama, modelo `llama3.2:3b` (Docker) | Modelo de lenguaje local que responde preguntas sobre las sesiones dentro de la red interna aislada. |
| **`grafana`** | Grafana (Docker) | Observabilidad, monitoreo de estado y visualización de métricas de los servicios. |
| **Cómputo y Alta Disponibilidad** | Amazon EC2 + Auto Scaling Group | Instancias sin IP pública en subredes privadas, desplegadas desde una AMI personalizada endurecida con IMDSv2 obligatorio. |
| **Conectividad y Administración** | VPC + NAT Gateway + EC2 Instance Connect | Aislamiento entre subredes públicas y privadas, salida controlada a Internet (NAT Gateway) y acceso SSH restringido dentro de la VPC (`10.0.0.0/16`). |
| **Base de datos** | Amazon RDS PostgreSQL 16 | Persistencia relacional (`sistema_votos`) en subred privada aislada, con cifrado en reposo (KMS) y conexiones TLS obligatorias (`sslmode=require`). |
| **Archivos multimedia y respaldos** | Amazon S3 | Dos buckets privados bloqueados al público: almacenamiento de sesiones (`SSE-S3`) y respaldos diarios de base de datos (`SSE-KMS` + versionado). |
| **Secretos e Identidad** | AWS Secrets Manager + IAM Role | Gestión centralizada de credenciales fuera del código, cargadas en memoria al iniciar mediante el rol IAM de la instancia. |

---

## Estructura del repositorio

```text
/
├── docs/                  # Documentación técnica (seguridad-u3.md), diagramas y evidencias (antes/después)
├── services/
│   ├── frontend/          # Aplicación web React
│   ├── backend/           # API REST NestJS + Prisma + cargador de secretos (start-with-secrets.mjs)
│   ├── ai-service/        # Microservicio FastAPI + faster-whisper
│   └── ollama/            # Configuración y modelo llama3.2:3b
├── infrastructure/
│   ├── hardening/         # Scripts de endurecimiento de SO, SSH, Fail2ban y firewall (UFW + DOCKER-USER)
│   ├── monitoring/        # Configuración de Grafana (datasources y dashboards)
│   └── deploy/            # Automatización de actualización de AMI y Auto Scaling Group
└── docker-compose.yml     # Orquestación de contenedores con redes aisladas y políticas de seguridad
```

---

## Seguridad, Hardening y Respaldos

- **Segmentación y perímetro:** La infraestructura corre en una VPC propia sobre el bloque `10.0.0.0/16`, separando subredes públicas para el NLB y el NAT Gateway de subredes privadas para las instancias EC2 y Amazon RDS, junto con un VPC Gateway Endpoint para acceder a S3 por la red interna de AWS. Los Security Groups aplican denegación por defecto encadenando el tráfico entre NLB, EC2 y RDS.
- **Host y contenedores:** Sobre Ubuntu 24.04 LTS deshabilitamos SSH por contraseña y acceso `root`, protegemos el servicio con `fail2ban` y filtramos el tráfico mediante UFW y la cadena `DOCKER-USER` de `iptables`, persistida con `sisaudiovisual-firewall.service`. Los contenedores corren con usuarios sin privilegios, `cap_drop: [ALL]`, `no-new-privileges:true` y comunicación aislada en red bridge interna.
- **Criptografía y secretos:** Nginx fuerza redirección HTTPS con TLS 1.2/1.3, cabeceras de seguridad (`HSTS`, `CSP`, `X-Frame-Options` y `X-Content-Type-Options`) y renovación automática con Certbot. Los datos en reposo están cifrados con AWS KMS y S3, mientras que las credenciales se cargan en memoria al arrancar desde AWS Secrets Manager mediante el rol IAM de la instancia, sin secretos en el repositorio.
- **Monitoreo y respaldos:** Grafana centraliza las métricas y registros de los servicios dentro de la red interna, y una tarea cron diaria respalda PostgreSQL hacia S3 con cifrado KMS, versionado y prueba de restauración verificada.

El detalle técnico completo, el mapa criptográfico, el inventario de datos sensibles y las evidencias comparativas antes y después (`Lynis`, `Nmap`, `testssl.sh`, `Trivy` y `gitleaks`) están documentados en [docs/seguridad-u3.md](docs/seguridad-u3.md).

---

## Despliegue y Reproducibilidad

1. **Variables de entorno:** Copiar `.env.example` a `.env` y configurar los archivos `.env` de cada servicio únicamente con parámetros operativos y los ARN de AWS Secrets Manager, sin incluir contraseñas ni llaves estáticas.
2. **Hardening del servidor:** Ejecutar los scripts de `infrastructure/hardening/` (`ssh_fail2ban.sh` y `firewall.sh`) para aplicar las políticas de SSH, `fail2ban`, UFW y `DOCKER-USER`.
3. **Levantamiento de servicios:** Ejecutar `docker compose up -d --build`, verificando que solo el proxy inverso publique los puertos `80` y `443` en el host.
4. **Actualización de AMI y escalado:** Generar la nueva imagen AMI endurecida y refrescar el Auto Scaling Group `sisaudiovisual-asg-grupo-VicenteCarlos` con los scripts de `infrastructure/deploy/`.