import { z } from 'zod';

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(30),
  cursor: z.string().trim().min(1).max(64).optional(),
});

export const feedQuerySchema = paginationSchema.extend({
  tab: z.string().trim().max(32).optional(),
});

export const peopleQuerySchema = feedQuerySchema;

export const handleParamSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^@?[A-Za-z0-9._-]+$/, 'Invalid handle');

export const idParamSchema = z.string().trim().min(1).max(64);

export const postTypeSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
  z.enum(['GENERAL', 'ACADEMIC', 'PROJECT', 'CAMPUS', 'FORUM']).default('GENERAL'),
);

export const createPostSchema = z.object({
  body: z.string().trim().min(1, 'Post cannot be empty').max(5_000),
  type: postTypeSchema,
  hashtags: z
    .array(z.string().trim().regex(/^[A-Za-z0-9_]{1,50}$/, 'Invalid hashtag'))
    .max(10)
    .optional()
    .default([]),
  mediaKind: z.enum(['photos', 'video']).optional(),
  mediaLabel: z.string().trim().max(120).optional(),
});

export const replySchema = z.object({
  body: z.string().trim().min(1, 'Reply cannot be empty').max(2_000),
});

export const messageSchema = z.object({
  body: z.string().trim().min(1, 'Message cannot be empty').max(4_000),
});

export const conversationSchema = z.object({
  participantId: idParamSchema,
  name: z.string().trim().min(1).max(80).optional(),
});

export const conversationMessagesQuerySchema = paginationSchema.extend({
  before: z.string().trim().min(1).max(64).optional(),
});

export const searchSchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

export const opportunityQuerySchema = paginationSchema.extend({
  type: z.enum(['SCHOLARSHIP', 'INTERNSHIP', 'GRANT', 'EVENT', 'RESEARCH', 'JOB']).optional(),
  q: z.string().trim().max(100).optional(),
});

export const resourceQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(100).optional(),
  courseCode: z.string().trim().max(24).optional(),
});

export const notificationQuerySchema = paginationSchema;

export type FeedQueryDto = z.infer<typeof feedQuerySchema>;
export type CreatePostDto = z.infer<typeof createPostSchema>;
export type ReplyDto = z.infer<typeof replySchema>;
export type MessageDto = z.infer<typeof messageSchema>;
export type ConversationDto = z.infer<typeof conversationSchema>;
export type ConversationMessagesQueryDto = z.infer<typeof conversationMessagesQuerySchema>;
export type SearchDto = z.infer<typeof searchSchema>;
export type OpportunityQueryDto = z.infer<typeof opportunityQuerySchema>;
export type ResourceQueryDto = z.infer<typeof resourceQuerySchema>;
