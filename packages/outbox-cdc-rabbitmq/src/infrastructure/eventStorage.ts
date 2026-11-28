export abstract class EventStorage {
   protected abstract publish(msg: unknown): Promise<void>;
}
