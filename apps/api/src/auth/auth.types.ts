import type { Request } from 'express';

/** The authenticated identity attached to HTTP requests by JwtAuthGuard/OptionalAuthGuard. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  displayName: string;
  handle: string;
  roles: string[];
  universityId: string | null;
}

export type AuthedRequest = Request & { user?: AuthenticatedUser };
export type RequiredAuthRequest = Request & { user: AuthenticatedUser };
