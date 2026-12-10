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