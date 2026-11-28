export const OTP_TOKENS = {
   OptConfig: Symbol.for('OtpConfig'),
   OtpService: Symbol.for('OtpService'),
   StoreService: Symbol.for('StoreService'),
};

export interface OtpData {
   hashedOtp: string;
   expiresAt: number; // Unix ms
   attempts: number;
}
