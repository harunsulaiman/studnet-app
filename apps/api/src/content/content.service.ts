import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { handleFor } from '../auth/handle';
import type {
  ConversationDto,
  ConversationMessagesQueryDto,
  CreatePostDto,
  FeedQueryDto,
  OpportunityQueryDto,
  ResourceQueryDto,
  SearchDto,
} from './content.schemas';

const basePublicUserSelect = {
  id: true,
  email: true, // used only to derive a legacy handle, never returned
  displayName: true,
  handle: true,
  createdAt: true,
  profile: {
    select: {
      bio: true,
      avatarUrl: true,
      verification: true,
      visibility: true,
      level: true,
      universityId: true,
      university: { select: { name: true } },
      department: { select: { name: true } },
      programme: { select: { name: true } },
    },
  },
  _count: { select: { followerOf: true, followerLinks: true, posts: true, resources: true } },
} satisfies Prisma.UserSelect;

type PublicUser = Prisma.UserGetPayload<{ select: typeof basePublicUserSelect }> & {
  followerOf: Array<{ id: string }>;
  followerLinks: Array<{ id: string }>;
};

function initialsFor(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : displayName.slice(0, 2)).toUpperCase();
}

const conversationSelect = {
  id: true,
  name: true,
  isGroup: true,
  pinned: true,
  createdAt: true,
  updatedAt: true,
  participants: {
    select: {
      userId: true,
      lastReadAt: true,
      user: {
        select: {
          id: true,
          displayName: true,
          handle: true,
          email: true,
          profile: { select: { avatarUrl: true, verification: true } },
        },
      },
    },
  },
  messages: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: {
      id: true,
      body: true,
      senderId: true,
      createdAt: true,
      sender: { select: { displayName: true } },
    },
  },
} satisfies Prisma.ConversationSelect;

type ConversationRecord = Prisma.ConversationGetPayload<{ select: typeof conversationSelect }>;

function uniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function toIso(value: Date | null | undefined): string {
  return value ? value.toISOString() : '';
}

@Injectable()
export class ContentService {
  constructor(private readonly prisma: PrismaService) {}

  private publicUserSelect(viewerId?: string) {
    return {
      ...basePublicUserSelect,
      // target.followerOf = people following target; target.followerLinks = people target follows
      followerOf: { where: { followerId: viewerId ?? '__no_viewer__' }, select: { id: true } },
      followerLinks: { where: { followingId: viewerId ?? '__no_viewer__' }, select: { id: true } },
    } satisfies Prisma.UserSelect;
  }

  private visibilityFilter(viewer?: AuthenticatedUser): Prisma.UserWhereInput {
    if (!viewer) return { profile: { is: { visibility: 'PUBLIC' } } };

    return {
      OR: [
        { id: viewer.id },
        { profile: { is: { visibility: 'PUBLIC' } } },
        { profile: { is: { visibility: 'CAMPUS', universityId: viewer.universityId ?? null } } },
        {
          AND: [
            { profile: { is: { visibility: 'CONNECTIONS' } } },
            { followerLinks: { some: { followingId: viewer.id } } },
            { followerOf: { some: { followerId: viewer.id } } },
          ],
        },
      ],
    };
  }

  private canMessage(target: PublicUser, viewer?: AuthenticatedUser): boolean {
    if (!viewer || target.id === viewer.id) return false;
    const visibility = target.profile?.visibility ?? 'CAMPUS';
    if (visibility === 'PUBLIC') return true;
    if (visibility === 'CAMPUS') {
      return Boolean(viewer.universityId && target.profile?.universityId === viewer.universityId);
    }
    if (visibility === 'CONNECTIONS') {
      return Boolean(target.followerOf.length && target.followerLinks.length);
    }
    return false;
  }

  private publicProfile(user: PublicUser, viewer?: AuthenticatedUser) {
    const profile = user.profile;
    const viewerFollows = user.followerOf.length > 0; // viewer is one of target's followers
    const followsViewer = user.followerLinks.length > 0; // target follows viewer

    return {
      id: user.id,
      name: user.displayName,
      handle: `@${handleFor(user)}`,
      initials: initialsFor(user.displayName),
      verified: Boolean(profile && profile.verification !== 'UNVERIFIED'),
      verification: profile?.verification ?? 'UNVERIFIED',
      bio: profile?.bio ?? '',
      avatarUrl: profile?.avatarUrl ?? null,
      university: profile?.university?.name ?? '',
      department: profile?.department?.name ?? '',
      programme: profile?.programme?.name ?? '',
      level: profile?.level ?? null,
      posts: user._count.posts,
      likes: 0,
      answers: 0,
      resources: user._count.resources,
      saved: 0,
      followers: user._count.followerOf,
      following: user._count.followerLinks,
      mutuals: [] as string[],
      canMessage: this.canMessage(user, viewer),
      isFollowing: viewerFollows,
      followsYou: followsViewer,
      joined: toIso(user.createdAt),
    };
  }

  async people(viewer: AuthenticatedUser | undefined, query: FeedQueryDto) {
    const users = await this.prisma.user.findMany({
      where: {
        isActive: true,
        ...(viewer ? { id: { not: viewer.id } } : {}),
        AND: [this.visibilityFilter(viewer)],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: this.publicUserSelect(viewer?.id),
    });

    return users.slice(0, query.limit).map((user) => this.publicProfile(user as PublicUser, viewer));
  }

  async person(identifier: string, viewer?: AuthenticatedUser) {
    const user = await this.findVisibleUser(identifier, viewer);
    return this.publicProfile(user, viewer);
  }

  private async findVisibleUser(identifier: string, viewer?: AuthenticatedUser): Promise<PublicUser> {
    const value = identifier.replace(/^@/, '').trim();
    const legacyEmail = value.includes('@')
      ? undefined
      : { AND: [{ handle: null }, { email: { startsWith: `${value.toLowerCase()}@` } }] };

    const user = await this.prisma.user.findFirst({
      where: {
        isActive: true,
        AND: [
          this.visibilityFilter(viewer),
          {
            OR: [
              { handle: value.toLowerCase() },
              { id: value },
              ...(legacyEmail ? [legacyEmail] : []),
            ],
          },
        ],
      },
      select: this.publicUserSelect(viewer?.id),
    });

    if (!user) throw new NotFoundException('Profile not found.');
    return user as PublicUser;
  }

  async me(viewer: AuthenticatedUser) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: viewer.id },
      select: {
        ...basePublicUserSelect,
        _count: {
          select: {
            followerOf: true,
            followerLinks: true,
            posts: true,
            resources: true,
            likes: true,
            forumReplies: true,
            saves: true,
          },
        },
      },
    });

    const profile = user.profile;
    return {
      id: user.id,
      name: user.displayName,
      email: user.email,
      handle: `@${handleFor(user)}`,
      initials: initialsFor(user.displayName),
      verified: Boolean(profile && profile.verification !== 'UNVERIFIED'),
      verification: profile?.verification ?? 'UNVERIFIED',
      bio: profile?.bio ?? '',
      avatarUrl: profile?.avatarUrl ?? null,
      university: profile?.university?.name ?? '',
      department: profile?.department?.name ?? '',
      programme: profile?.programme?.name ?? '',
      level: profile?.level ?? null,
      posts: user._count.posts,
      likes: user._count.likes,
      answers: user._count.forumReplies,
      resources: user._count.resources,
      saved: user._count.saves,
      followers: user._count.followerOf,
      following: user._count.followerLinks,
      mutuals: [] as string[],
      canMessage: false,
      followingYou: false,
      isFollowing: false,
      followsYou: false,
      joined: toIso(user.createdAt),
    };
  }

  async feed(viewer: AuthenticatedUser | undefined, query: FeedQueryDto) {
    const tab = (query.tab ?? 'For You').trim().toLowerCase();
    const where: Prisma.PostWhereInput = {};
    const viewerId = viewer?.id;

    if (tab === 'forum') where.type = 'FORUM';
    if (tab === 'saved') {
      if (!viewer) return [];
      where.saves = { some: { userId: viewer.id } };
    }
    if (tab === 'following') {
      if (!viewer) return [];
      // authors that the viewer follows
      where.author = { followerOf: { some: { followerId: viewer.id } } };
    }
    if (tab === 'my campus') {
      if (!viewer?.universityId) return [];
      where.author = { profile: { is: { universityId: viewer.universityId } } };
    }

    const posts = await this.prisma.post.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      include: {
        author: {
          select: {
            id: true,
            displayName: true,
            handle: true,
            email: true,
            profile: { select: { verification: true, avatarUrl: true } },
          },
        },
        _count: { select: { likes: true, replies: true } },
        likes: { where: { userId: viewerId ?? '__no_viewer__' }, select: { id: true } },
        saves: { where: { userId: viewerId ?? '__no_viewer__' }, select: { id: true } },
      },
    });

    return posts.slice(0, query.limit).map((post) => this.postItem(post));
  }

  private postItem(post: {
    id: string;
    authorId: string;
    type: string;
    typeLabel: string;
    body: string;
    mediaKind: string | null;
    mediaLabel: string | null;
    hashtags: string[];
    createdAt: Date;
    author: {
      displayName: string;
      handle: string | null;
      email: string;
      profile: { verification: string; avatarUrl: string | null } | null;
    };
    _count: { likes: number; replies: number };
    likes: Array<{ id: string }>;
    saves: Array<{ id: string }>;
  }) {
    const verified = Boolean(post.author.profile && post.author.profile.verification !== 'UNVERIFIED');
    return {
      id: post.id,
      type: post.type,
      typeLabel: post.typeLabel,
      body: post.body,
      createdAt: toIso(post.createdAt),
      authorId: post.authorId,
      authorName: post.author.displayName,
      authorHandle: `@${handleFor(post.author)}`,
      authorInitials: initialsFor(post.author.displayName),
      authorVerified: verified,
      authorAvatarUrl: post.author.profile?.avatarUrl ?? null,
      likes: post._count.likes,
      replies: post._count.replies,
      liked: post.likes.length > 0,
      saved: post.saves.length > 0,
      hashtags: post.hashtags,
      mediaKind: post.mediaKind,
      mediaLabel: post.mediaLabel,
    };
  }


  async createPost(viewer: AuthenticatedUser, input: CreatePostDto) {
    const hashtags = [...new Set(input.hashtags.map((tag) => tag.replace(/^#/, '')))];
    const post = await this.prisma.post.create({
      data: {
        authorId: viewer.id,
        type: input.type,
        typeLabel: input.type.toLowerCase(),
        body: input.body,
        hashtags,
        mediaKind: input.mediaKind ?? null,
        mediaLabel: input.mediaLabel ?? null,
        campusScoped: input.type === 'CAMPUS',
      },
      select: { id: true },
    });
    return { id: post.id };
  }

  private async requirePost(postId: string): Promise<void> {
    const post = await this.prisma.post.findUnique({ where: { id: postId }, select: { id: true } });
    if (!post) throw new NotFoundException('Post not found.');
  }

  async toggleLike(viewer: AuthenticatedUser, postId: string) {
    await this.requirePost(postId);
    const removed = await this.prisma.postLike.deleteMany({
      where: { postId, userId: viewer.id },
    });
    if (removed.count > 0) return { liked: false };

    try {
      await this.prisma.postLike.create({ data: { postId, userId: viewer.id } });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
    }
    return { liked: true };
  }

  async toggleSave(viewer: AuthenticatedUser, postId: string) {
    await this.requirePost(postId);
    const removed = await this.prisma.postSave.deleteMany({
      where: { postId, userId: viewer.id },
    });
    if (removed.count > 0) return { saved: false };

    try {
      await this.prisma.postSave.create({ data: { postId, userId: viewer.id } });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
    }
    return { saved: true };
  }

  async addReply(viewer: AuthenticatedUser, postId: string, body: string) {
    await this.requirePost(postId);
    const reply = await this.prisma.forumReply.create({
      data: { postId, authorId: viewer.id, body },
      select: { id: true },
    });
    return { id: reply.id };
  }

  async replies(postId: string) {
    await this.requirePost(postId);
    const rows = await this.prisma.forumReply.findMany({
      where: { postId },
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: {
        id: true,
        body: true,
        createdAt: true,
        author: {
          select: {
            displayName: true,
            handle: true,
            email: true,
            profile: { select: { verification: true } },
          },
        },
      },
    });

    return rows.map((reply) => ({
      id: reply.id,
      body: reply.body,
      createdAt: toIso(reply.createdAt),
      authorName: reply.author.displayName,
      authorHandle: `@${handleFor(reply.author)}`,
      authorInitials: initialsFor(reply.author.displayName),
      authorVerified: Boolean(
        reply.author.profile && reply.author.profile.verification !== 'UNVERIFIED',
      ),
    }));
  }

  async follow(viewer: AuthenticatedUser, identifier: string) {
    const target = await this.findVisibleUser(identifier, viewer);
    if (target.id === viewer.id) throw new BadRequestException('You cannot follow yourself.');

    await this.prisma.follow.upsert({
      where: { followerId_followingId: { followerId: viewer.id, followingId: target.id } },
      create: { followerId: viewer.id, followingId: target.id },
      update: {},
    });
    return { following: true };
  }

  async unfollow(viewer: AuthenticatedUser, identifier: string) {
    const target = await this.findVisibleUser(identifier, viewer);
    await this.prisma.follow.deleteMany({
      where: { followerId: viewer.id, followingId: target.id },
    });
    return { following: false };
  }


  private messageDto(message: {
    id: string;
    body: string;
    senderId: string;
    createdAt: Date;
    sender?: { displayName: string } | null;
  }) {
    return {
      id: message.id,
      body: message.body,
      senderId: message.senderId,
      createdAt: toIso(message.createdAt),
      senderName: message.sender?.displayName ?? '',
    };
  }

  private serializeConversation(conversation: ConversationRecord, viewerId: string) {
    const other = conversation.participants.find((participant) => participant.userId !== viewerId)?.user;
    const lastMessage = conversation.messages[0];

    return {
      id: conversation.id,
      // For 1:1 chats, show the other person's name even for older "Chat ..." rows.
      name: !conversation.isGroup && other ? other.displayName : conversation.name,
      isGroup: conversation.isGroup,
      pinned: conversation.pinned,
      createdAt: toIso(conversation.createdAt),
      updatedAt: toIso(conversation.updatedAt),
      unread: 0,
      participants: conversation.participants.map((participant) => {
        const user = participant.user;
        return {
          userId: participant.userId,
          lastReadAt: toIso(participant.lastReadAt),
          user: {
            id: user.id,
            displayName: user.displayName,
            handle: `@${handleFor(user)}`,
            initials: initialsFor(user.displayName),
            avatarUrl: user.profile?.avatarUrl ?? null,
            verified: Boolean(user.profile && user.profile.verification !== 'UNVERIFIED'),
          },
        };
      }),
      messages: lastMessage ? [this.messageDto(lastMessage)] : [],
      lastMessage: lastMessage ? this.messageDto(lastMessage) : null,
    };
  }

  async listConversations(viewer: AuthenticatedUser, limit: number) {
    const conversations = await this.prisma.conversation.findMany({
      where: { participants: { some: { userId: viewer.id } } },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      select: conversationSelect,
    });
    return conversations.map((conversation) => this.serializeConversation(conversation, viewer.id));
  }

  async createConversation(viewer: AuthenticatedUser, input: ConversationDto) {
    if (input.participantId === viewer.id) {
      throw new BadRequestException('You cannot start a conversation with yourself.');
    }

    const target = await this.findVisibleUser(input.participantId, viewer);
    if (!this.canMessage(target, viewer)) {
      throw new ForbiddenException('This person is not accepting messages from you.');
    }

    const existing = await this.prisma.conversation.findFirst({
      where: {
        isGroup: false,
        AND: [
          { participants: { some: { userId: viewer.id } } },
          { participants: { some: { userId: target.id } } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      select: conversationSelect,
    });
    if (existing) return this.serializeConversation(existing, viewer.id);

    const conversation = await this.prisma.conversation.create({
      data: {
        name: input.name ?? target.displayName,
        isGroup: false,
        participants: { create: [{ userId: viewer.id }, { userId: target.id }] },
      },
      select: conversationSelect,
    });
    return this.serializeConversation(conversation, viewer.id);
  }

  private async requireMembership(conversationId: string, userId: string): Promise<void> {
    const membership = await this.prisma.conversationParticipant.findFirst({
      where: { conversationId, userId },
      select: { id: true },
    });
    if (!membership) {
      // Do not reveal whether the conversation exists.
      throw new ForbiddenException('You do not have access to this conversation.');
    }
  }

  async sendMessage(viewer: AuthenticatedUser, conversationId: string, body: string) {
    await this.requireMembership(conversationId, viewer.id);

    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: { conversationId, senderId: viewer.id, body },
        select: {
          id: true,
          body: true,
          senderId: true,
          createdAt: true,
          sender: { select: { displayName: true } },
        },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
      await tx.conversationParticipant.updateMany({
        where: { conversationId, userId: viewer.id },
        data: { lastReadAt: new Date() },
      });
      return created;
    });

    return this.messageDto(message);
  }

  async messages(viewer: AuthenticatedUser, conversationId: string, query: ConversationMessagesQueryDto) {
    await this.requireMembership(conversationId, viewer.id);

    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      ...(query.before ? { cursor: { id: query.before }, skip: 1 } : {}),
      select: {
        id: true,
        body: true,
        senderId: true,
        createdAt: true,
        sender: { select: { displayName: true } },
      },
    });

    await this.prisma.conversationParticipant.updateMany({
      where: { conversationId, userId: viewer.id },
      data: { lastReadAt: new Date() },
    });

    return rows.reverse().map((message) => this.messageDto(message));
  }


  async notifications(viewer: AuthenticatedUser, limit: number) {
    const rows = await this.prisma.notification.findMany({
      where: { userId: viewer.id },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        kind: true,
        title: true,
        body: true,
        href: true,
        read: true,
        createdAt: true,
      },
    });

    return rows.map((notification) => ({
      ...notification,
      createdAt: toIso(notification.createdAt),
    }));
  }

  async markNotificationRead(viewer: AuthenticatedUser, notificationId: string) {
    const updated = await this.prisma.notification.updateMany({
      where: { id: notificationId, userId: viewer.id },
      data: { read: true },
    });
    if (updated.count === 0) throw new NotFoundException('Notification not found.');
    return { ok: true };
  }

  async opportunities(query: OpportunityQueryDto) {
    const rows = await this.prisma.opportunity.findMany({
      where: {
        ...(query.type ? { type: query.type } : {}),
        ...(query.q
          ? {
              OR: [
                { title: { contains: query.q, mode: 'insensitive' as const } },
                { organization: { contains: query.q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
    });

    return rows.map((opportunity) => ({
      ...opportunity,
      deadline: toIso(opportunity.deadline),
      createdAt: toIso(opportunity.createdAt),
    }));
  }

  async resources(query: ResourceQueryDto) {
    const rows = await this.prisma.courseResource.findMany({
      where: {
        ...(query.courseCode ? { courseCode: query.courseCode } : {}),
        ...(query.q
          ? {
              OR: [
                { title: { contains: query.q, mode: 'insensitive' as const } },
                { courseCode: { contains: query.q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: { courseCode: 'asc' },
      take: query.limit,
      select: { id: true, title: true, courseCode: true, type: true, sizeLabel: true },
    });
    return rows;
  }

  async search(viewer: AuthenticatedUser | undefined, query: SearchDto) {
    const [users, posts, opportunities, resources] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          isActive: true,
          AND: [
            this.visibilityFilter(viewer),
            {
              OR: [
                { displayName: { contains: query.q, mode: 'insensitive' } },
                { handle: { contains: query.q.replace(/^@/, '').toLowerCase() } },
              ],
            },
          ],
        },
        take: query.limit,
        select: this.publicUserSelect(viewer?.id),
      }),
      this.prisma.post.findMany({
        where: { body: { contains: query.q, mode: 'insensitive' } },
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        select: {
          id: true,
          body: true,
          createdAt: true,
          author: { select: { displayName: true, handle: true, email: true } },
        },
      }),
      this.prisma.opportunity.findMany({
        where: {
          OR: [
            { title: { contains: query.q, mode: 'insensitive' } },
            { organization: { contains: query.q, mode: 'insensitive' } },
          ],
        },
        take: query.limit,
        select: { id: true, title: true, organization: true, type: true },
      }),
      this.prisma.courseResource.findMany({
        where: {
          OR: [
            { title: { contains: query.q, mode: 'insensitive' } },
            { courseCode: { contains: query.q, mode: 'insensitive' } },
          ],
        },
        take: query.limit,
        select: { id: true, title: true, courseCode: true, type: true },
      }),
    ]);

    return {
      people: users.map((user) => this.publicProfile(user as PublicUser, viewer)),
      posts: posts.map((post) => ({
        id: post.id,
        body: post.body,
        createdAt: toIso(post.createdAt),
        authorName: post.author.displayName,
        authorHandle: `@${handleFor(post.author)}`,
      })),
      opportunities,
      resources,
    };
  }
}

