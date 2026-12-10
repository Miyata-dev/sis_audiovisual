# Informe de Seguridad y Hardening — Unidad 3

**Proyecto:** Sistema Audiovisual (`sisaudiovisual`)  
**Integrantes:** Vicente Farías, Carlos Hormazabal  
**Dominio:** `https://sisaudiovisual-utalca.duckdns.org`  
**Cuenta AWS:** `960589047484` (región `us-east-1`)  

---

## 1. Arquitectura de Red, Migración y Alta Disponibilidad

En esta etapa migramos la plataforma desarrollada en las Unidades 1 y 2 desde una arquitectura serverless en Google Cloud hacia una infraestructura controlada en AWS, manteniendo operativos todos sus módulos: interfaz web en React, API en NestJS, transcripción y chat con IA mediante FastAPI y Ollama, monitoreo con Grafana, base de datos PostgreSQL y almacenamiento de grabaciones.

Para desplegar el sistema bajo el principio de mínimo privilegio, construimos una VPC propia (`sisaudiovisual-proyecto-VicenteCarlos-vpc`) en el bloque `10.0.0.0/16`, dividida en cuatro subredes repartidas entre las zonas de disponibilidad `us-east-1a` y `us-east-1b`:

- **Subredes públicas (capa de borde):** Alojan únicamente los componentes que requieren contacto con el exterior. El **Network Load Balancer (NLB)** recibe el tráfico TCP en los puertos `80` y `443` y lo reenvía directamente hacia el Target Group privado, mientras que el **NAT Gateway** (`sisaudiovisual-nat-gw`) entrega salida controlada a Internet para descargar parches de seguridad y consultar APIs sin exponer puertos entrantes.
- **Subredes privadas (cómputo y datos):**
  - **Instancias EC2:** Corren Ubuntu 24.04 LTS bajo el **Auto Scaling Group** `sisaudiovisual-asg-grupo-VicenteCarlos`, desplegadas a partir de una AMI personalizada con las medidas de hardening ya aplicadas, sin IP pública asignada y con **IMDSv2 obligatorio** (`HttpTokens: required`) para proteger los metadatos de la instancia.
  - **Base de datos:** **Amazon RDS PostgreSQL** (`sistema_votos`) opera de forma aislada en subred privada, sin ruta hacia Internet y accesible solo desde el servidor de aplicación.
  - **Acceso privado a S3:** Incorporamos un **VPC Gateway Endpoint** (`vpce-s3`) asociado a las tablas de rutas privadas para que los respaldos y el contenido audiovisual viajen hacia Amazon S3 por la red interna de AWS, sin atravesar Internet ni consumir tráfico del NAT Gateway.

### Control perimetral con Security Groups y segmentación Docker
Configuramos los Security Groups bajo una política de denegación por defecto, encadenando el tráfico de capa en capa:

- **Security Group del NLB:** Acepta tráfico TCP entrante en los puertos `80` y `443` desde `0.0.0.0/0`.
- **Security Group de EC2:** Permite únicamente los puertos `80/tcp` y `443/tcp` provenientes del balanceador y la VPC, además del puerto `22/tcp` restringido exclusivamente al segmento interno `10.0.0.0/16` para administrar mediante **EC2 Instance Connect Endpoint**.
- **Security Group de RDS:** Autoriza conexiones en el puerto `5432/tcp` únicamente desde el Security Group de las instancias EC2.

A nivel interno, mantuvimos la segmentación de redes definida en la Unidad 2 adaptada a AWS. La antigua red pública de contenedores corresponde ahora a las subredes públicas de la VPC, donde solo `sis-audiovisual-proxy` publica los puertos `80:8080` y `443:8443` en el host. Los demás servicios (`frontend`, `backend`, `ai-service`, `ollama` y `grafana`) se comunican exclusivamente dentro de una red bridge aislada con `internal: true`, mientras que la capa de persistencia quedó separada en las subredes privadas de RDS y S3.

### Justificación de región, instancia y tráfico de salida
Elegimos `us-east-1` por disponibilidad de servicios y baja latencia, dimensionando una instancia EC2 con capacidad suficiente para ejecutar el modelo de lenguaje en `ollama` junto con `ai-service` y el stack web. Optamos por un NAT Gateway en lugar de una NAT Instance para asegurar alta disponibilidad y cero mantenimiento en la salida de red, asumiendo su costo fijo por hora. Asimismo, dejamos habilitado el tráfico saliente (*egress*) hacia Internet para permitir la descarga de actualizaciones automáticas de seguridad, imágenes de contenedores, renovaciones de certificados con Let's Encrypt y llamadas HTTPS hacia AWS Secrets Manager.

---

## 2. Hardening del Sistema Operativo, Contenedores y Gateway

Para reducir la superficie de ataque aplicamos controles desde el sistema operativo hasta cada contenedor, dejando toda la configuración automatizada en scripts reproducibles dentro de `infrastructure/hardening/` y congelada en la AMI del Auto Scaling Group:

- **Acceso remoto SSH (`infrastructure/hardening/ssh_fail2ban.sh`):** Deshabilitamos el acceso directo de `root` (`PermitRootLogin no`) y la autenticación por contraseña (`PasswordAuthentication no`), permitiendo ingresar solo con llave pública (`PubkeyAuthentication yes`) y restringiendo la sesión al usuario `ubuntu` (`AllowUsers ubuntu`). Además, fijamos un máximo de 3 intentos de autenticación (`MaxAuthTries 3`) y cierre por inactividad a los 10 minutos (`ClientAliveInterval 600`).
- **Protección contra fuerza bruta (`fail2ban`):** Configuramos la jail `sshd` leyendo directamente desde `systemd`, bloqueando por 1 hora (`bantime = 1h`) cualquier origen que supere 3 intentos fallidos (`maxretry = 3`), excluyendo únicamente loopback y el rango interno `10.0.0.0/16`.
- **Firewall de host y control sobre Docker (`infrastructure/hardening/firewall.sh`):** Activamos UFW con política *default-deny* entrante, permitiendo solo `22/tcp` desde la VPC y `80/tcp` junto con `443/tcp` para el tráfico web. Como Docker inserta reglas propias en `iptables` que pueden saltarse UFW, definimos reglas explícitas en la cadena `DOCKER-USER` para aceptar tráfico establecido, rangos internos (`10.0.0.0/16` y `172.16.0.0/12`) y paquetes dirigidos originalmente a los puertos `80` y `443`, cerrando la cadena con un `DROP` final. Estas reglas quedan persistidas ante reinicios o escalado mediante el servicio `sisaudiovisual-firewall.service` en `systemd`.
- **Mantenimiento del sistema operativo:** Habilitamos actualizaciones automáticas de seguridad con `unattended-upgrades` sobre Ubuntu 24.04 LTS y aplicamos los parches pendientes de paquetes antes de generar la AMI.
- **Endurecimiento de contenedores (`docker-compose.yml`):** Ejecutamos los servicios con usuarios sin privilegios como `nginx-unprivileged`, eliminamos todas las capacidades del kernel mediante `cap_drop: [ALL]`, bloqueamos la escalada de privilegios con `no-new-privileges:true` y configuramos sistemas de archivos de solo lectura (`read_only: true`) apoyados con volúmenes temporales `tmpfs` donde la ejecución lo requiere. También fijamos límites de CPU y memoria, agregamos *healthchecks* en los 6 servicios, fijamos etiquetas de versión exacta en las imágenes base (`1.27-alpine`, `16-alpine`) evitando `latest` y excluimos archivos locales mediante `.dockerignore`.
- **Hardening del proxy inverso (Nginx):** Configuramos redirección permanente `301` de HTTP hacia HTTPS, ocultamos la versión del servidor con `server_tokens off` y agregamos las cabeceras de seguridad `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options` y `X-Content-Type-Options`.

---

## 3. Criptografía, Gestión de Secretos y Respaldos

### 3.1 Terminación TLS e Inventario de Datos Sensibles
Dado que el Network Load Balancer opera en Capa 4 reenviando tráfico TCP sin inspeccionarlo, **la terminación TLS ocurre directamente en `sis-audiovisual-proxy` (Nginx)**. Desde allí hacia los contenedores internos (`frontend`, `backend`, `ai-service`), la comunicación viaja dentro de la red bridge aislada (`internal: true`), riesgo residual que aceptamos al estar protegida por el aislamiento de red y el filtrado de `DOCKER-USER`. Por otro lado, la conexión entre el `backend` y Amazon RDS viaja cifrada exigiendo `sslmode=require`.

En cumplimiento con los criterios de resguardo de datos personales de la normativa chilena, clasificamos los activos sensibles del sistema según su almacenamiento y mecanismos de protección:

| Dato / Activo | Clasificación | Almacenamiento | Protección en Tránsito | Protección en Reposo | Acceso Autorizado |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Contraseñas de usuario** | Sensible / Confidencial | Tabla `User` en RDS PostgreSQL | TLS 1.2/1.3 + `sslmode=require` | Hash `bcrypt` + cifrado AES-256 en RDS | Solo servicio `backend` |
| **Tokens de sesión (`JWT`)** | Confidencial | Memoria RAM y Secrets Manager | HTTPS (`Authorization: Bearer`) | Cifrado KMS en AWS Secrets Manager | Solo servicio `backend` |
| **Votos y registros de asistencia** | Datos personales | Tablas `Vote`, `Attendance`, `SpeakingRequest` | TLS 1.2/1.3 + `sslmode=require` | Cifrado de disco RDS (AES-256 KMS) | Usuarios autenticados según `Role` |
| **Grabaciones audiovisuales** | Datos personales / Imagen | Bucket S3 `contenidosesiones` | HTTPS obligatorio (`aws:SecureTransport`) | SSE-S3 (`AES256`) + bloqueo público | Servicio `backend` vía rol IAM |

### 3.2 Mapa Criptográfico de la Solución
La siguiente tabla resume todos los mecanismos criptográficos implementados en la plataforma y su ciclo de vida:

| Uso Criptográfico | Algoritmo / Protocolo | Tipo | Generación y Almacenamiento de Llave | Renovación / Rotación | Evidencia |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Acceso remoto SSH** | Ed25519 / RSA (SSHv2) | Asimétrica | Par generado por el equipo; llave pública en `~/.ssh/authorized_keys` y privada fuera del repositorio | Reemplazo del par de llaves en EC2 y AMI ante compromiso | `ssh_despues.txt` |
| **Tráfico Web HTTPS** | TLS 1.2 / 1.3 (ECDHE + AES-GCM) | Asimétrica + Simétrica | Certificado X.509 emitido por Let's Encrypt con Certbot (vigente del `2026-12-07` al `2027-03-07`) en volumen del proxy | Renovación automática cada 60-90 días verificada con `certbot renew --dry-run` | `testssl_despues.txt` |
| **Conexión Backend a RDS** | TLS (`sslmode=require`) | Asimétrica + Simétrica | Certificado raíz emitido por AWS RDS CA | Gestionada automáticamente por AWS RDS | `start-with-secrets.mjs` |
| **Hash de contraseñas** | `bcrypt` con *salt* aleatorio | Hash | Derivado en el backend al registrar usuarios y almacenado en la tabla `User` | Recálculo automático al cambiar contraseña | Código fuente backend |
| **Volúmenes EBS (`55G`, `40G`)** | AES-256 | Simétrica | Llave administrada en AWS KMS (`key/02ff95f7-38fd-405c-8f39-5374314d7b6d`) | Rotación anual administrada por AWS KMS | `cifrado_reposo_despues.txt` |
| **Respaldos S3 y base RDS** | AES-256 (SSE-KMS) | Simétrica | Llave CMK en AWS KMS (`key/d0db23bd-f7e4-415a-bcfc-9612def1ea50`) | Política de rotación gestionada en AWS KMS | `cifrado_reposo_despues.txt` |
| **Bucket S3 Contenido** | AES-256 (SSE-S3) | Simétrica | Clave administrada por Amazon S3 con Bucket Key y política `DenegarSiNoEsTLS` | Gestionada automáticamente por Amazon S3 | `cifrado_reposo_despues.txt` |
| **Secretos de aplicación** | TLS 1.2+ en tránsito / AES-256 en reposo | Simétrica | Almacenados en AWS Secrets Manager y cargados en RAM mediante `start-with-secrets.mjs` | Rotación en Secrets Manager seguida de reinicio controlado del contenedor | `start-with-secrets.mjs` |

### 3.3 Gestión de Secretos, Protocolo ante Compromiso y Respaldos
Eliminamos por completo las contraseñas y llaves estáticas de AWS tanto del repositorio como del servidor. Los archivos `.env` contienen únicamente parámetros operativos no sensibles junto con los identificadores ARN de los secretos. Al arrancar, el script `start-with-secrets.mjs` utiliza el rol IAM asignado a la instancia (`equipo-sisaudiovisual-s3-backend`), cuya política autoriza `secretsmanager:GetSecretValue` exclusivamente sobre los ARN de la base de datos (`rds!db-fb1ec679-b8ff-4237-a414-c7ae7b1946df-iGwd9M`) y de la aplicación (`sisaudiovisual/backend-app-B17jfC`), cargando sus valores directamente en memoria RAM.

- **Protocolo de rotación y respuesta ante compromiso:** Como `start-with-secrets.mjs` lee los secretos una sola vez durante el arranque del proceso Node.js, frente a una rotación programada cada 7 días o ante una sospecha de compromiso, rotamos el valor en AWS Secrets Manager (o revocamos el par de llaves SSH en EC2/AMI) y ejecutamos `docker compose restart backend` para invalidar las credenciales anteriores y cargar las nuevas en memoria.
- **Respaldos automáticos y prueba de restauración:** Configuramos una tarea cron diaria a las 03:00 AM (`/etc/cron.d/backup-db`) que ejecuta `/usr/local/bin/backup-db.sh` para respaldar PostgreSQL hacia `s3://sisaudiovisual-respaldos-vicentecarlos/`, bucket protegido con cifrado KMS, versionado activo y bloqueo de acceso público (4/4). Para validar la recuperación ante desastres (`respaldo_restauracion_despues.txt`), descargamos el respaldo `db-2026-12-09-0300.sql.gz` desde S3 y lo restauramos sobre PostgreSQL 16, comprobando la recuperación íntegra de las 9 tablas del sistema (`Attendance`, `MediaFile`, `Role`, `Session`, `SpeakingRequest`, `User`, `Vote`, `VotingEvent` y `_prisma_migrations`).

---

## 4. Evidencia Comparativa (Antes vs. Después)

Todas las salidas de auditoría y verificación reproducible se encuentran almacenadas de forma ordenada en `docs/evidencia/antes/` y `docs/evidencia/despues/`. La siguiente tabla resume la evolución verificada entre la línea base inicial y el despliegue endurecido:

| Herramienta / Control | Estado Inicial (Antes) | Estado Endurecido (Después) | Resultado y Justificación Técnica |
| :--- | :--- | :--- | :--- |
| **Lynis (Auditoría de SO)** | Instancia sin endurecer | **Hardening Index: 67** (1 Warning) | Mejora medible tras configurar SSH, `fail2ban`, UFW y actualizaciones automáticas (`lynis_despues.txt`). |
| **Nmap Externo** | Puertos internos expuestos | Solo **`80/tcp` y `443/tcp` abiertos** | Puertos administrativos y de aplicación (`22`, `3000`, `5432`, `8000`, `8080`, `11434`) completamente filtrados (`nmap_externo_despues.txt`). |
| **Nmap Interno (VPC)** | Servicios alcanzables sin filtro | Solo `80/443` en EC2; `5432` cerrado desde nodos no autorizados | Aislamiento entre subredes validado en `nmap_interno_despues.txt` y `nmap_interno_5432_contraprueba.txt`. |
| **Firewall Host y Docker** | Sin UFW ni filtrado `DOCKER-USER` | **UFW `default-deny` + `DOCKER-USER` (`DROP`)** | Evita que Docker publique puertos saltándose el firewall del host; RDS accesible solo desde el Security Group de EC2. |
| **testssl.sh (TLS)** | Tráfico HTTP sin HSTS | **TLS 1.2/1.3, Forward Secrecy, HSTS y CSP** | Sin vulnerabilidades conocidas como Heartbleed, POODLE, BEAST, LOGJAM o SWEET32 (`testssl_despues.txt`). |
| **Gitleaks (Secretos)** | Secreto de plantilla en historial | **0 leaks activos** | Remediado en el commit `bbef038`; 3 falsos positivos documentados y justificados en `.gitleaksignore`. |
| **Base de Datos** | Contenedor local `postgres` (33 CVEs) | **0 CVEs locales (Migrada a RDS)** | Superficie de ataque eliminada del host y aislada en subred privada con cifrado KMS. |
| **Trivy (Contenedores)** | `backend`: 68 CVEs | `backend`: **65 CVEs** (`2 CRITICAL`, `63 HIGH`); `ai-service`: 589; `grafana`: 165; `proxy`: 78; `frontend`: 78; `ollama`: 58 | **Riesgo residual aceptado:** Corresponden a paquetes base *upstream* sin parche disponible; mitigados mediante `cap_drop: ALL`, usuarios no-root y red interna aislada. |
| **Amazon S3** | Sin versionado ni política TLS | **SSE-S3 / SSE-KMS + Versionado + Política TLS** | Cumple cifrado en reposo, transporte seguro obligatorio y bloqueo público total (`cifrado_reposo_despues.txt`). |

---

## 5. Responsabilidad Compartida, Riesgos Residuales y Control de Costos

### Modelo de Responsabilidad Compartida
- **Responsabilidad de AWS:** Seguridad física de los centros de datos, infraestructura de red y virtualización, custodia hardware HSM de las llaves en KMS, disponibilidad de Amazon S3 y parches del motor administrado en Amazon RDS.
- **Responsabilidad del equipo:** Diseño de la VPC y segmentación de subredes, reglas restrictivas en Security Groups, hardening de Ubuntu 24.04 (SSH, `fail2ban`, UFW y `DOCKER-USER`), endurecimiento de contenedores, políticas IAM de mínimo privilegio, configuración TLS y validación de respaldos.

### Riesgos Residuales y Limitaciones del Entorno
- **Ausencia de WAF en Capa 7:** Al operar el Network Load Balancer en Capa 4, el filtrado perimetral evalúa direcciones IP y puertos sin inspección profunda de payloads HTTP. Mitigamos este riesgo aplicando validación estricta de entrada en NestJS, consultas parametrizadas mediante Prisma ORM y cabeceras CSP en Nginx.
- **Dependencia de DNS dinámico gratuito (`DuckDNS`):** Una indisponibilidad externa de DuckDNS afectaría la resolución de nombres sin comprometer la operación interna en AWS.
- **CVEs en imágenes base y recarga de secretos:** Los hallazgos remanentes reportados por Trivy en librerías del sistema base se acotan ejecutando los procesos sin privilegios y dentro de una red aislada. Asimismo, ante rotaciones automáticas de Secrets Manager, la recarga requiere reiniciar el contenedor del backend.
- **Restricciones de la cuenta compartida (`960589047484`):** El perfil IAM asociado a la instancia EC2 no posee permisos de inventario global como `ec2:DescribeVolumes`, por lo que las evidencias de cifrado de volúmenes EBS e IAM se extrajeron mediante el usuario `equipo2` en AWS CloudShell.
- **Monitoreo presupuestario sin filtrado por etiquetas:** Aunque etiquetamos todos los recursos del proyecto (EC2, EBS, RDS, S3 y KMS), AWS exige activar las etiquetas como *Cost Allocation Tags* (`ce:UpdateCostAllocationTagsStatus`) en la consola global de Billing para filtrar por proyecto en Cost Explorer o AWS Budgets. Debido a los permisos restringidos de la cuenta compartida y a la imposibilidad de verificar correos en Budgets, realizamos el control de costos revisando directamente el consumo por servicio en la consola.