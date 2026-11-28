import { OTP_TOKENS, OtpSendResult, OtpService } from '@app/otp';
import {
   BadRequestException,
   Body,
   Controller,
   Get,
   Inject,
   Param,
   Post,
   Query,
   Res,
} from '@nestjs/common';

import type { Response } from 'express';

import {
   type CooldownQuery,
   cooldownQuerySchema,
   PasswordResetInput,
   passwordResetSchema,
   // type PasswordResetInput,
   // passwordResetSchema,
   type SendOtpInput,
   sendOtpSchema,
   type VerifyOtpInput,
   verifyOtpSchema,
} from '../schema';
import { OtpPurpose } from '../constants/constant';
import { ZodValidationPipe } from '../../../user/application/pipes/zodValidation.pipe';
import { COOKIE_TOKEN } from '../../application/services/cookie/tokens/token';
import { type CookieService } from '../../application/services/cookie/services/cookie.service';
import { AUTH_TOKENS } from '../../application/services/auth/tokens/token';
import { ResponseSchema } from '../../../../shared/decorators/response-schema.decorator';
import {
   loginWithCredentialReturnSchema,
   LoginWithCredentialReturnType,
   loginWithCredentialSchema,
   type LoginWithCredentialType,
   RegisterWithCredentialReturnType,
   registerWithCredentialSchema,
   sendOtpReturnSchema,
   verifyOtpReturnSchema,
   VerifyOtpReturnType,
   type RegsiterWithCredentialType,
} from '@app/contracts';
import { AuthService } from '../../application/services/auth/service/auth.service';
import { REQUEST_CONTEXT } from '../../../../shared/request-context/request-context.token';
import { RequestContextService } from '../../../../shared/request-context/request-context.service';

@Controller('auth')
export class AuthController {
   constructor(
      @Inject(AUTH_TOKENS.AuthService)
      private readonly authService: AuthService,

      @Inject(OTP_TOKENS.OtpService)
      private readonly otpService: OtpService,

      @Inject(COOKIE_TOKEN.CookieService)
      private readonly cookieService: CookieService,

      @Inject(REQUEST_CONTEXT)
      private readonly contextService: RequestContextService,
   ) {}

   @Post('otp/send')
   @ResponseSchema(sendOtpReturnSchema)
   async sendOtp(
      @Body(new ZodValidationPipe(sendOtpSchema)) dto: SendOtpInput,
   ): Promise<OtpSendResult> {
      return await this.otpService.sendOtp(
         dto.otpPurpose,
         this.contextService.get().deviceId,
         dto.email,
      );
   }

   @Post('otp/verify')
   @ResponseSchema(verifyOtpReturnSchema)
   async verifyOtp(
      @Body(new ZodValidationPipe(verifyOtpSchema)) dto: VerifyOtpInput,
   ): Promise<VerifyOtpReturnType> {
      const result =  await this.otpService.verifyOtp(
         dto.otpPurpose,
         this.contextService.get().deviceId,
         dto.email,
         dto.otp,
         true,
      );
      console.log("result", result);
      return result;
   }

   @Post('register/complete/:verifyToken')
   @ResponseSchema(registerWithCredentialSchema)
   async registerWithCredentials(
      @Body(new ZodValidationPipe(registerWithCredentialSchema)) dto: RegsiterWithCredentialType,
      @Param('verifyToken') verifyToken: string,
      @Res({ passthrough: true }) response: Response,
   ): Promise<RegisterWithCredentialReturnType> {
      console.log("verifyTOken", verifyToken);

      const result = await this.authService.registerWithCredentials({
         email: dto.email,
         password: dto.password,
         verifyToken: verifyToken,
      });

      this.cookieService.setRefreshToken(response, result.tokens.refreshToken);
      return {
         user: result.user,
         accessToken: result.tokens.accessToken,
      };
   }

   @Post('login')
   @ResponseSchema(loginWithCredentialReturnSchema)
   async loginWithCredentials(
      @Body(new ZodValidationPipe(loginWithCredentialSchema)) dto: LoginWithCredentialType,
      @Res({ passthrough: true }) response: Response,
   ): Promise<LoginWithCredentialReturnType> {
      const result = await this.authService.loginWithCredentials({
         email: dto.email,
         password: dto.password,
      });

      if (result.status !== 'authenticated') {
         throw new BadRequestException('Invalid credentials');
      }

      this.cookieService.setRefreshToken(response, result.tokens.refreshToken);
      return {
         user: result.user,
         accessToken: result.tokens.accessToken,
      };
   }


   @Post('password/reset/:verifyToken')
   async resetPassword(
      @Body(new ZodValidationPipe(passwordResetSchema)) dto: PasswordResetInput,
      @Param('verifyToken') verifyToken: string,
   ): Promise<void> {
      const valid = await this.otpService.consumeVerifyToken(
         OtpPurpose.PASSWORD,
         dto.email,
         verifyToken,
      );
      if (!valid) throw new BadRequestException('Invalid or expired token');

      await this.authService.restartPassword(dto.email, dto.password);
      // sob active session/refresh token revoke koro
   }

   // ---------- Utils ----------

   @Get('otp/cooldown')
   async getcCooldownTime(
      @Query(new ZodValidationPipe(cooldownQuerySchema)) query: CooldownQuery,
   ): Promise<{ seconds: number }> {
      const seconds = await this.otpService.cooldownSeconds(
         query.purpose,
         query.deviceId,
         query.email,
      );
      return { seconds };
   }
}
