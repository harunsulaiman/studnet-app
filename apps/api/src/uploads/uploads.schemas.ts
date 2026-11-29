import { z } from 'zod';

export const signUploadSchema = z.object({
  contentType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  contentLength: z.coerce.number().int().min(1).max(10 * 1024 * 1024).optional(),
});

export type SignUploadDto = z.infer<typeof signUploadSchema>;
