import { Injectable, InternalServerErrorException } from '@nestjs/common';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PassThrough, Readable } from 'node:stream';

@Injectable()
export class StorageService {
  private readonly s3: S3Client;
  private readonly bucketName: string;

  constructor() {
    const bucketName = process.env.S3_BUCKET_NAME;
    if (!bucketName) {
      throw new Error('S3_BUCKET_NAME environment variable es requerido');
    }
    this.bucketName = bucketName;
    // Sin credentials explicitas, usa  el Rol IAM de la EC2
    this.s3 = new S3Client({
      region: process.env.AWS_REGION || 'us-east-1',
    });
  }

  async uploadFile(file: Express.Multer.File, folder: string): Promise<string> {
    try {
      const cleanFileName = file.originalname.replace(/[^a-zA-Z0-9.]/g, '_');
      const fileName = `${folder}/${Date.now()}-${cleanFileName}`;

      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucketName,
          Key: fileName,
          Body: file.buffer,
          ContentType: file.mimetype,
        }),
      );

      return `/api/streams/${fileName}`;
    } catch (error) {
      console.error('Error en StorageService (uploadFile):', error);
      throw new InternalServerErrorException('Error al subir el archivo a Amazon S3');
    }
  }

  // Tamaño y tipo del objeto. Devuelve null si no existe
  async getFileInfo(objectName: string) {
    try {
      const meta = await this.s3.send(
        new HeadObjectCommand({
          Bucket: this.bucketName,
          Key: objectName,
        }),
      );
      return {
        size: Number(meta.ContentLength ?? 0),
        contentType: meta.ContentType,
      };
    } catch (error: unknown) {
      const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }

  // Lee el archivo completo o solo un rango de bytes
  createReadStream(objectName: string, start?: number, end?: number): Readable {
    const passThrough = new PassThrough();
    const range =
      start !== undefined && end !== undefined
        ? `bytes=${start}-${end}`
        : start !== undefined
          ? `bytes=${start}-`
          : undefined;

    this.s3
      .send(
        new GetObjectCommand({
          Bucket: this.bucketName,
          Key: objectName,
          ...(range ? { Range: range } : {}),
        }),
      )
      .then((res) => {
        if (!res.Body) {
          passThrough.destroy(new Error('El objeto en S3 está vacío'));
          return;
        }
        const bodyStream = res.Body as Readable;
        bodyStream.on('error', (err) => passThrough.destroy(err));
        bodyStream.pipe(passThrough);
      })
      .catch((err: unknown) => {
        passThrough.destroy(err instanceof Error ? err : new Error(String(err)));
      });

    return passThrough;
  }

  // URL temporal de solo lectura, para que el servicio de IA descargue el video
  async getSignedReadUrl(objectName: string, minutes = 120): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucketName,
      Key: objectName,
    });
    return getSignedUrl(this.s3, command, { expiresIn: minutes * 60 });
  }

  // URL temporal para que el navegador suba un archivo directo al bucket
  async createSignedUploadUrl(
    folder: string,
    originalName: string,
    contentType: string,
    minutes = 60,
  ): Promise<{ uploadUrl: string; objectName: string }> {
    const cleanFileName = originalName.replace(/[^a-zA-Z0-9.]/g, '_');
    const objectName = `${folder}/${Date.now()}-${cleanFileName}`;

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: objectName,
      ContentType: contentType,
    });
    const uploadUrl = await getSignedUrl(this.s3, command, { expiresIn: minutes * 60 });

    return { uploadUrl, objectName };
  }
}