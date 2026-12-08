import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { spawn } from "node:child_process";

const secretArn = process.env.DB_SECRET_ARN;
const appSecretArn = process.env.APP_SECRET_ARN;
const region = process.env.AWS_REGION || "us-east-1";

if ((secretArn && !process.env.DATABASE_URL) || (appSecretArn && !process.env.JWT_SECRET)) {
    const client = new SecretsManagerClient({ region });

    if (secretArn && !process.env.DATABASE_URL) {
        const response = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
        const secret = JSON.parse(response.SecretString);
        const user = encodeURIComponent(secret.username);
        const pass = encodeURIComponent(secret.password);
        const host = process.env.DB_HOST;
        const port = process.env.DB_PORT || "5432";
        const dbName = process.env.DB_NAME || "sistema_votos";
        process.env.DATABASE_URL = `postgresql://${user}:${pass}@${host}:${port}/${dbName}?schema=public&sslmode=require`;
    }

    if (appSecretArn && !process.env.JWT_SECRET) {
        const appResponse = await client.send(new GetSecretValueCommand({ SecretId: appSecretArn }));
        const appSecret = JSON.parse(appResponse.SecretString);
        process.env.JWT_SECRET = appSecret.JWT_SECRET;
    }
}

const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: "inherit", env: process.env });
child.on("exit", (code) => process.exit(code ?? 0));