import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from './auth.types';
import { allocateHandle, handleFor } from './handle';
import { TokenService, type TokenPair } from './token.service';
import type { LoginDto, RegisterDto } from './auth.schemas';

export interface AuthIdentity extends AuthenticatedUser {
  passwordHash: string;
  isActive: boolean;
}

export interface AuthResult {
  user: AuthenticatedUser;
  tokens: TokenPair;
}

const PASSWORD_HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 3,
  parallelism: 1,
} as const;

function uniqueTarget(error: unknown): string {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return '';
  const target = error.meta?.target;
  return Array.isArray(target) ? target.join(',') : String(target ?? '');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async findByEmail(email: string): Promise<AuthIdentity | null> {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: { roles: true, profile: { select: { universityId: true } } },
    });
    if (!user) return null;

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      handle: user.handle ?? handleFor(user),
      roles: user.roles.map((role) => role.role),
      universityId: user.profile?.universityId ?? null,
      passwordHash: user.passwordHash,
      isActive: user.isActive,
    };
  }

  async validateUser(userId: string): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        displayName: true,
        handle: true,
        isActive: true,
        roles: { select: { role: true } },
        profile: { select: { universityId: true } },
      },
    });
    if (!user || !user.isActive) return null;

    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      handle: user.handle ?? handleFor(user),
      roles: user.roles.map((role) => role.role),
      universityId: user.profile?.universityId ?? null,
    };
  }

  async register(input: RegisterDto): Promise<AuthResult> {
    const email = input.email.toLowerCase().trim();
    const displayName = input.displayName.trim();

    if (await this.findByEmail(email)) {
      throw new ConflictException('An account with that email already exists.');
    }

    const passwordHash = await argon2.hash(input.password, PASSWORD_HASH_OPTIONS);

    // Handles are unique. Allocating before the transaction and retrying on a
    // rare collision avoids exposing a Prisma error and keeps registration atomic.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const handle = await allocateHandle(this.prisma, displayName, email);
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: {
              email,
              displayName,
              handle,
              passwordHash,
              profile: { create: { verification: 'UNVERIFIED' } },
              roles: { create: { role: 'STUDENT' } },
            },
            select: { id: true, email: true, displayName: true, handle: true },
          });

          const tokens = this.tokens.issuePair(user.id);
          await tx.session.create({
            data: { userId: user.id, refreshHash: tokens.refreshTokenHash, expiresAt: tokens.expiresAt },
          });

          return { user, tokens };
        });

        return {
          user: {
            id: result.user.id,
            email: result.user.email,
            displayName: result.user.displayName,
            handle: result.user.handle ?? handle,
            roles: ['STUDENT'],
            universityId: null,
          },
          tokens: result.tokens,
        };
      } catch (error) {
        const target = uniqueTarget(error);
        if (target.includes('email')) {
          throw new ConflictException('An account with that email already exists.');
        }
        if (target.includes('handle')) continue;
        throw error;
      }
    }

    throw new ConflictException('Could not allocate a unique handle. Please try again.');
  }

  async login(input: LoginDto): Promise<AuthResult> {
    const identity = await this.findByEmail(input.email);
    if (!identity || !identity.isActive) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const valid = await argon2.verify(identity.passwordHash, input.password);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const tokens = this.tokens.issuePair(identity.id);
    await this.prisma.session.create({
      data: { userId: identity.id, refreshHash: tokens.refreshTokenHash, expiresAt: tokens.expiresAt },
    });

    return {
      user: {
        id: identity.id,
        email: identity.email,
        displayName: identity.displayName,
        handle: identity.handle,
        roles: identity.roles,
        universityId: identity.universityId,
      },
      tokens,
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    await this.prisma.session.deleteMany({
      where: { refreshHash: this.tokens.hashToken(refreshToken) },
    });
  }
}