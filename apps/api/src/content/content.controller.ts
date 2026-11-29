import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OptionalAuthGuard } from '../auth/optional-auth.guard';
import type { AuthedRequest, RequiredAuthRequest } from '../auth/auth.types';
import { ContentService } from './content.service';
import {
  conversationMessagesQuerySchema,
  conversationSchema,
  createPostSchema,
  feedQuerySchema,
  handleParamSchema,
  idParamSchema,
  messageSchema,
  notificationQuerySchema,
  opportunityQuerySchema,
  paginationSchema,
  replySchema,
  resourceQuerySchema,
  searchSchema,
  type ConversationDto,
  type ConversationMessagesQueryDto,
  type CreatePostDto,
  type FeedQueryDto,
  type OpportunityQueryDto,
  type ResourceQueryDto,
  type SearchDto,
} from './content.schemas';

@Controller('content')
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Get('feed')
  @UseGuards(OptionalAuthGuard)
  feed(
    @Req() request: AuthedRequest,
    @Query(new ZodValidationPipe(feedQuerySchema)) query: FeedQueryDto,
  ) {
    return this.content.feed(request.user, query);
  }

  @Get('people')
  @UseGuards(OptionalAuthGuard)
  people(
    @Req() request: AuthedRequest,
    @Query(new ZodValidationPipe(feedQuerySchema)) query: FeedQueryDto,
  ) {
    return this.content.people(request.user, query);
  }

  @Get('people/:handle')
  @UseGuards(OptionalAuthGuard)
  person(
    @Req() request: AuthedRequest,
    @Param('handle', new ZodValidationPipe(handleParamSchema)) handle: string,
  ) {
    return this.content.person(handle, request.user);
  }

  @Post('people/:handle/follow')
  @UseGuards(JwtAuthGuard)
  follow(
    @Req() request: RequiredAuthRequest,
    @Param('handle', new ZodValidationPipe(handleParamSchema)) handle: string,
  ) {
    return this.content.follow(request.user, handle);
  }

  @Post('people/:handle/unfollow')
  @UseGuards(JwtAuthGuard)
  unfollow(
    @Req() request: RequiredAuthRequest,
    @Param('handle', new ZodValidationPipe(handleParamSchema)) handle: string,
  ) {
    return this.content.unfollow(request.user, handle);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: RequiredAuthRequest) {
    return this.content.me(request.user);
  }

  @Post('posts')
  @UseGuards(JwtAuthGuard)
  createPost(
    @Req() request: RequiredAuthRequest,
    @Body(new ZodValidationPipe(createPostSchema)) body: CreatePostDto,
  ) {
    return this.content.createPost(request.user, body);
  }

  @Post('posts/:id/like')
  @UseGuards(JwtAuthGuard)
  like(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.content.toggleLike(request.user, id);
  }

  @Post('posts/:id/save')
  @UseGuards(JwtAuthGuard)
  save(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.content.toggleSave(request.user, id);
  }

  @Get('posts/:id/replies')
  replies(@Param('id', new ZodValidationPipe(idParamSchema)) id: string) {
    return this.content.replies(id);
  }

  @Post('posts/:id/replies')
  @UseGuards(JwtAuthGuard)
  addReply(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(replySchema)) body: { body: string },
  ) {
    return this.content.addReply(request.user, id, body.body);
  }

  @Get('conversations')
  @UseGuards(JwtAuthGuard)
  conversations(
    @Req() request: RequiredAuthRequest,
    @Query(new ZodValidationPipe(paginationSchema)) query: { limit: number },
  ) {
    return this.content.listConversations(request.user, query.limit);
  }

  @Post('conversations')
  @UseGuards(JwtAuthGuard)
  createConversation(
    @Req() request: RequiredAuthRequest,
    @Body(new ZodValidationPipe(conversationSchema)) body: ConversationDto,
  ) {
    return this.content.createConversation(request.user, body);
  }

  @Get('conversations/:id/messages')
  @UseGuards(JwtAuthGuard)
  conversationMessages(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Query(new ZodValidationPipe(conversationMessagesQuerySchema)) query: ConversationMessagesQueryDto,
  ) {
    return this.content.messages(request.user, id, query);
  }

  @Post('conversations/:id/messages')
  @UseGuards(JwtAuthGuard)
  sendMessage(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @Body(new ZodValidationPipe(messageSchema)) body: { body: string },
  ) {
    return this.content.sendMessage(request.user, id, body.body);
  }

  @Get('notifications')
  @UseGuards(JwtAuthGuard)
  notifications(
    @Req() request: RequiredAuthRequest,
    @Query(new ZodValidationPipe(notificationQuerySchema)) query: { limit: number },
  ) {
    return this.content.notifications(request.user, query.limit);
  }

  @Post('notifications/:id/read')
  @UseGuards(JwtAuthGuard)
  markNotificationRead(
    @Req() request: RequiredAuthRequest,
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
  ) {
    return this.content.markNotificationRead(request.user, id);
  }

  @Get('opportunities')
  opportunities(
    @Query(new ZodValidationPipe(opportunityQuerySchema)) query: OpportunityQueryDto,
  ) {
    return this.content.opportunities(query);
  }

  @Get('resources')
  resources(@Query(new ZodValidationPipe(resourceQuerySchema)) query: ResourceQueryDto) {
    return this.content.resources(query);
  }

  @Get('search')
  @UseGuards(OptionalAuthGuard)
  search(
    @Req() request: AuthedRequest,
    @Query(new ZodValidationPipe(searchSchema)) query: SearchDto,
  ) {
    return this.content.search(request.user, query);
  }
}
