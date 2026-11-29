import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { AUTH_MEDIUM_LIMIT, AUTH_SHORT_LIMIT } from '../common/config/env';
import { loginSchema, registerSchema, type LoginDto, type RegisterDto } from './auth.schemas';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { TokenRefreshService } from './token-refresh.service';
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies } from './auth.cookies';
import type { AuthenticatedUser } from './auth.types';

const AUTH_THROTTLE = {
  short: { limit: AUTH_SHORT_LIMIT, ttl: 60_000 },
  medium: { limit: AUTH_MEDIUM_LIMIT, ttl: 60_000 },
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly tokenRefreshService: TokenRefreshService,
  ) {}

  @Post('register')
  @Throttle(AUTH_THROTTLE)
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedUser> {
    const result = await this.authService.register(body);
    setAuthCookies(response, result.tokens);
    return result.user;
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthenticatedUser> {
    const result = await this.authService.login(body);
    setAuthCookies(response, result.tokens);
    return result.user;
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const refreshToken = request.cookies?.[REFRESH_COOKIE] as string | undefined;
    await this.authService.logout(refreshToken);
    clearAuthCookies(response);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const refreshToken = request.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!refreshToken) throw new UnauthorizedException('Missing refresh token.');

    const result = await this.tokenRefreshService.rotate(refreshToken);
    setAuthCookies(response, result.tokens);
    return { ok: true };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: Request) {
    return (request as Request & { user?: AuthenticatedUser }).user;
  }
}