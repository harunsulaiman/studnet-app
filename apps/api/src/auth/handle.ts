import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

const RESERVED = new Set([
  'admin',
  'api',
  'auth',
  'help',
  'me',
  'messages',
  'notifications',
  'people',
  'profile',
  'saved',
  'search',
  'settings',
  'studnet',
  'support',
  'uploads',
  'u',
  'verification',
]);

export function emailLocalPart(email: string): string {
  return email.split('@')[0] ?? '';
}

/** Lowercase, unaccented, alphanumeric handle root. */
export function slugifyHandle(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 24);
  return normalized.length >= 3 ? normalized : `student${normalized}`;
}

/**
 * Handles are nullable for legacy users. Public payloads use this fallback so
 * the frontend always receives a usable @handle.
 */
export function handleFor(user: { handle?: string | null; email: string; displayName: string }): string {
  return user.handle ?? slugifyHandle(user.displayName || emailLocalPart(user.email));
}

/** Allocates a unique handle, retrying with a numeric suffix on collision. */
export async function allocateHandle(
  prisma: PrismaClient,
  displayName: string,
  email: string,
): Promise<string> {
  const root = slugifyHandle(displayName || emailLocalPart(email));
  const base = RESERVED.has(root) ? `${root}student` : root;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}${attempt}`;
    const existing = await prisma.user.findUnique({ where: { handle: candidate }, select: { id: true } });
    if (!existing) return candidate;
  }

  return `${base}${randomBytes(3).toString('hex')}`;
}
