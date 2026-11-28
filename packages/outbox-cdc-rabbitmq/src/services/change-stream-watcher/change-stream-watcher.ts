import { inject, injectable, singleton } from 'tsyringe';
// import {} from 'mongoose';
import { ChangeStreamOptions } from 'mongodb'
import { CheckpointRepository } from '../../infrastructure/checkpoint.repository';
import { LOGGER_TOKENS, LoggerFactory } from '@app/logger';
import { OutboxEventModel } from '../../models/outbox-event.model';
import { mapChangeStreamError } from '../../errors/change-stream.errors';

@injectable()
@singleton()
export class OutboxChangeStreamWatcher {
   private stream: ReturnType<typeof OutboxEventModel.watch> | null = null;
   private stopping = false;

   constructor(
      @inject('cll')
      private readonly checkpointRepository: CheckpointRepository,

      @inject(LOGGER_TOKENS.LoggerFactory) factory: LoggerFactory,
   ) {}

   async cdcStart(): Promise<void> {
      this.stopping = false;

      const resumeToken = await this.checkpointRepository.getResumeToken('watcherID');

      const pipeline = [
         {
            $match: {
               operationType: 'insert',
            },
         },
      ];

      const options: ChangeStreamOptions = {
         fullDocument: '',
         
      };

      if (resumeToken) {
         options.resumeToken = resumeToken;
      }

      try {
         this.stream = OutboxEventModel.watch(pipeline, options);
      } catch (error) {
         throw mapChangeStreamError(error);
      }

      this.stream.on('change', async (change: any) => {
         try {
            //insert on Rabbitmq

            await this.checkpointRepository.saveResumeToken('watcheID', change._id);
         } catch (error) {
            this.logger.error?.('[OutboxChangeStreamWatcher] handler failed for change event', err);
            // Do NOT advance the checkpoint on handler failure — the relay
            // processor is responsible for its own retry/DLQ logic per event;
            // we only skip checkpointing if forwarding to the handler itself threw
            // before the processor could take over the event.
         }
      });
   }
}
