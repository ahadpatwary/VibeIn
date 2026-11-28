import { REDIS_TOKENS, RedisService } from '@app/redis-client';
import { Inject, Injectable } from '@nestjs/common';
import { RevokeReasonType } from '../schemas/schema';

@Injectable()
export class StoreService {
   constructor(
      @Inject(REDIS_TOKENS.RedisService)
      private readonly redisService: RedisService,
   ) {}

   async createSession(
      hashKey: string,
      data: string,
      setKey: string,
      sessionId: string,
      ttlSession: number,
   ): Promise<void> {
      const { errors } = await this.redisService.transaction((pipe) => {
         pipe.hset(hashKey, data);
         pipe.sadd(setKey, sessionId);
         pipe.expire(hashKey, ttlSession);
         pipe.expire(setKey, ttlSession);
      });

      if (errors.length > 0) throw new Error('session creation fail. Try Again!');
   }

   async revokeSingleSession(
      hashKey: string,
      setKey: string,
      sessionId: string,
      reason: RevokeReasonType,
   ): Promise<void> {
      const { errors } = await this.redisService.transaction((pipe) => {
         pipe.srem(setKey, sessionId);
         pipe.hset(hashKey, { status: 'REVOKED', reason });
      });

      if (errors.length > 0)
         throw new Error(`revoke session can't be completed. Please try again!`);
   }

   async revokeAllSessions(setKey: string, reason: string, userId: string): Promise<number> {
      const LUA_REVOKE_ALL_SESSIONS = ``;
      const revokedCount = await this.redisService.commandWraper<number>(
         'EVAL',
         async (client): Promise<number> => {
            return (await client.eval(
               LUA_REVOKE_ALL_SESSIONS,
               1,
               setKey,
               reason,
               userId,
            )) as number;
         },
      );

      return revokedCount;
   }

   async revokeAllSessionsExceptMe(
      userId: string,
      setKey: string, // e.g., 'user:123:sessions'
      currentUserSessionId: string,
      reason: RevokeReasonType,
   ): Promise<void> {
      /** hashKey = `session:{${userId}}:${sessionId}` */
      const luaScript = `
         local setKey = KEYS[1]
         local userId = ARGV[1]
         local currentSessionId = ARGV[2]
         local reason = ARGV[3]

         local allSessions = redis.call('SMEMBERS', setKey)

         for _, sessionId in ipairs(allSessions) do
            if sessionId ~= currentSessionId then
               redis.call('SREM', setKey, sessionId)
               local hashKey = 'session:' .. userId .. ':' .. sessionId
               redis.call('HSET', hashKey, 'status', 'REVOKED', 'reason', reason)
            end
         end
      `;

      await this.redisService.commandWraper('EVAL', async (client) => {
         client.eval(
            luaScript,
            1,
            setKey,               // KEYS[1]
            userId,               // ARGV[1]
            currentUserSessionId, // ARGV[2]
            reason,               // ARGV[3]
         );
      });
   }
}
