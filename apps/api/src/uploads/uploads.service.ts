import { BadRequestException, Injectable } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  R2_ACCESS_KEY_ID,
  R2_ACCOUNT_ID,
  R2_BUCKET,
  R2_PUBLIC_URL,
  R2_SECRET_ACCESS_KEY,
} from '../common/config/env';

export interface SignUploadInput {
  contentType: string;
  contentLength?: number;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

@Injectable()
export class UploadsService {
  private readonly s3: S3Client | null =
    R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY
      ? new S3Client({
          region: 'auto',
          endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
          credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
        })
      : null;

  async sign(userId: string, input: SignUploadInput) {
    if (!this.s3 || !R2_BUCKET) {
      throw new BadRequestException('Media storage is not configured.');
    }
    if (!/^image\/(png|jpeg|webp|gif)$/.test(input.contentType)) {
      throw new BadRequestException('Unsupported content type.');
    }
    if (input.contentLength !== undefined && input.contentLength > MAX_UPLOAD_BYTES) {
      throw new BadRequestException('File is too large (max 10 MB).');
    }

    const key = `uploads/${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const url = await getSignedUrl(
      this.s3,
      new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: key,
        ContentType: input.contentType,
        ...(input.contentLength === undefined ? {} : { ContentLength: input.contentLength }),
      }),
      { expiresIn: 300 },
    );

    return {
      url,
      key,
      publicUrl: R2_PUBLIC_URL ? `${R2_PUBLIC_URL}/${key}` : undefined,
      maxBytes: MAX_UPLOAD_BYTES,
    };
  }
}
