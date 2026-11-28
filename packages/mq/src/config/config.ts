import { z } from 'zod';

import type { ConnectionOptions, RabbitmqConfig } from '../types/mq.types';

export interface LoadMqConfigReturnType {
   config: RabbitmqConfig;
   mqConnOpts: ConnectionOptions;
}

export const connConfigSchema = z
   .object({
      protocol: z.string().trim().min(2, 'protocol must be required'),
      hostname: z.string().trim().min(2, 'hostname must be required'),
      port: z.number().positive(),
      username: z.string().trim().min(2, 'username must be required'),
      password: z.string().trim().min(2, 'password must be required'),
   })
   .passthrough();

export const mqConnOptionsSchema = z
   .object({
      noDelay: z.boolean().default(true),
      keepAlive: z.boolean().default(true),
      keepAliveDelay: z
         .number()
         .positive()
         .default(60 * 1000),
      recovery: z.any().default(true),
   })
   .passthrough();

let cachedConfig: LoadMqConfigReturnType | null = null;

export function loadMqConfig(
   config: RabbitmqConfig,
   mqConnOptions?: Partial<ConnectionOptions>,
): LoadMqConfigReturnType {
   if (cachedConfig) return cachedConfig;

   const parsedConfigData = connConfigSchema.safeParse(config);
   const parsedConnOptData = mqConnOptionsSchema.safeParse(mqConnOptions);

   if (!parsedConfigData.success) {
      throw new Error(`Invalid Redis configuration: ${parsedConfigData.error.toString()}`);
   }

   if (!parsedConnOptData.success) {
      throw new Error(`Invalid Redis configuration: ${parsedConnOptData.error.toString()}`);
   }

   cachedConfig = {
      config: {
         ...parsedConfigData.data,
      },
      mqConnOpts: {
         ...parsedConnOptData.data,
      },
   };

   return cachedConfig;
}
