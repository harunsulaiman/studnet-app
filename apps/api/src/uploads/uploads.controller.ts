import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { RequiredAuthRequest } from '../auth/auth.types';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { signUploadSchema, type SignUploadDto } from './uploads.schemas';
import { UploadsService } from './uploads.service';

@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('sign')
  @UseGuards(JwtAuthGuard)
  sign(
    @Req() request: RequiredAuthRequest,
    @Body(new ZodValidationPipe(signUploadSchema)) body: SignUploadDto,
  ) {
    return this.uploads.sign(request.user.id, body);
  }
}