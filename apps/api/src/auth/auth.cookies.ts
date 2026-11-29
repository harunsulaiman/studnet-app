import type { CookieOptions, Response } from 'express';
import {
  SESSION_COOKIE_DOMAIN,
  SESSION_COOKIE_SAME_SITE,
  SESSION_COOKIE_SECURE,
} from '../common/config/env';
import { ACCESS_TOKEN_TTL_MS, REFRESH_TOKEN_TTL_MS, type TokenPair } from './token.service';

export const ACCESS_COOKIE = 'studnet_access';
export const REFRESH_COOKIE = 'studnet_refresh';

function cookieOptions(maxAge?: number): CookieOptions {
  return {
    httpOnly: true,
    secure: SESSION_COOKIE_SECURE,
    sameSite: SESSION_COOKIE_SAME_SITE as CookieOptions['sameSite'],
    domain: SESSION_COOKIE_DOMAIN,
    path: '/',
    ...(maxAge === undefined ? {} : { maxAge }),
  };
}

export function setAuthCookies(response: Response, tokens: TokenPair): void {
  response.cookie(ACCESS_COOKIE, tokens.accessToken, cookieOptions(ACCESS_TOKEN_TTL_MS));
  response.cookie(REFRESH_COOKIE, tokens.refreshToken, cookieOptions(REFRESH_TOKEN_TTL_MS));
}

export function clearAuthCookies(response: Response): void {
  response.clearCookie(ACCESS_COOKIE, cookieOptions());
  response.clearCookie(REFRESH_COOKIE, cookieOptions());
}
