import type { DependencyContainer } from 'tsyringe';
import { container } from 'tsyringe';

import { loadOtpConfig } from '../config/config';
import { StoreService } from '../infrastructure/cache/redis';
import { OtpService } from '../service/otp.service';
import { OTP_TOKENS } from '../tokens/token';
import type { OtpConfig } from '../types/type';

export function registerOtp(
   targetContainer: DependencyContainer = container,
   otpConfig: Partial<OtpConfig>,
) {
   const cfg = loadOtpConfig(otpConfig);

   targetContainer.registerInstance(OTP_TOKENS.OptConfig, cfg);

   container.register(OTP_TOKENS.StoreService, { useClass: StoreService });

   targetContainer.registerInstance(OTP_TOKENS.OtpService, OtpService);
}
