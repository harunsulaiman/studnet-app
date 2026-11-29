import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { JWT_REFRESH_SECRET } from '../common/config/env';
import { handleFor } from './handle';
import { TokenService } from './token.service';
import type { AuthResult } from './auth.service';

@Injectable()
export class TokenRefreshService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenService: TokenService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Rotates a refresh token: the old session row is deleted and replaced with a
   * new one in the same transaction. A reused/unknown token is rejected, which
   * makes replay of an already-rotated token fail closed.
   */
  async rotate(refreshToken: string): Promise<AuthResult> {
    const hash = this.tokenService.hashToken(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshHash: hash },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        user: {
          select: {
            id: true,
            email: true,
            displayName: true,
            handle: true,
            isActive: true,
            roles: { select: { role: true } },
            profile: { select: { universityId: true } },
          },
        },
      },
    });

    if (!session) throw new UnauthorizedException('Invalid or expired session.');

    if (session.expiresAt <= new Date()) {
      await this.prisma.session.deleteMany({ where: { id: session.id } });
      throw new UnauthorizedException('Invalid or expired session.');
    }

    let payload: { sub?: string; type?: string };
    try {
      payload = this.jwtService.verify<{ sub?: string; type?: string }>(refreshToken, {
        secret: JWT_REFRESH_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired session.');
    }

    if (payload.type !== 'refresh' || payload.sub !== session.userId || !session.user.isActive) {
      throw new UnauthorizedException('Invalid or expired session.');
    }

    const tokens = this.tokenService.issuePair(session.userId);

    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.session.deleteMany({
        where: { id: session.id, refreshHash: hash },
      });
      if (removed.count !== 1) {
        throw new UnauthorizedException('Refresh token has already been used.');
      }
      await tx.session.create({
        data: {
          userId: session.userId,
          refreshHash: tokens.refreshTokenHash,
          expiresAt: tokens.expiresAt,
        },
      });
    });

    return {
      user: {
        id: session.user.id,
        email: session.user.email,
        displayName: session.user.displayName,
        handle: session.user.handle ?? handleFor(session.user),
        roles: session.user.roles.map((role) => role.role),
        universityId: session.user.profile?.universityId ?? null,
      },
      tokens,
    };
  }
}