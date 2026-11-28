import type { DependencyContainer } from 'tsyringe';
import { container } from 'tsyringe';

import { loadMqConfig } from '../config/config';
import { ChannelRecoveryModule } from '../services/mq.channelModule';
import { RabbitMqConnection } from '../services/mq.connection';
import { MQ_TOKENS } from '../tokens/tokens';
import type { ConnectionOptions, RabbitmqConfig } from '../types/mq.types';

export function registerMq(
   targetContainer: DependencyContainer = container,
   mqConfig: RabbitmqConfig,
   mqConnOptions?: Partial<ConnectionOptions>,
) {
   const { config, mqConnOpts } = loadMqConfig(mqConfig, mqConnOptions);

   targetContainer.registerInstance<RabbitmqConfig>(MQ_TOKENS.MqConfig, config);
   targetContainer.registerInstance(MQ_TOKENS.ConnectionOptions, mqConnOpts);

   targetContainer.register(MQ_TOKENS.RabbitMqConnection, RabbitMqConnection);
   targetContainer.register(MQ_TOKENS.ChannelModel, ChannelRecoveryModule);
}
