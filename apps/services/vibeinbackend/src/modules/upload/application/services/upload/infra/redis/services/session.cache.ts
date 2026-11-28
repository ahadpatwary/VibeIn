import { REDIS_TOKENS, RedisService } from "@app/redis-client";
import { Injectable, Inject } from "@nestjs/common";




@Injectable()
export class RedisUploadSession {

   constructor(
      @Inject(REDIS_TOKENS.RedisService)
      private readonly cache: RedisService,
   ){}

   /**
    * IF lock exist then return lock
    * IF lock never exist then create a lock with 1 munute TTL
    */
   async lock(userId: string, objectKey: string): Promise<void> {
      this.cache.commandWraper('LOCK', async(client) => {
         
      })
   }
}