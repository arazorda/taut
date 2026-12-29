// Strict TypeScript declarations for `_taut_stream.mjs` (Channels, Streams, PubSub & KeyedFeed Runtime).

export declare const POLICY_SUSPEND: 0;
export declare const POLICY_DROP_OLDEST: 1;
export declare const POLICY_DROP_NEWEST: 2;
export declare const POLICY_FAIL: 3;

export declare const CHAN_OK: 0;
export declare const CHAN_ERR_INVALID_CAPACITY: 1;
export declare const CHAN_ERR_FULL: 2;
export declare const CHAN_ERR_CLOSED: 3;

export declare const STREAM_OK: 0;
export declare const STREAM_ERR_INVALID_ARGUMENT: 1;
export declare const STREAM_ERR_CLOSED: 2;

export declare const HUB_OK: 0;
export declare const HUB_ERR_INVALID_CAPACITY: 1;
export declare const HUB_ERR_CLOSED: 2;

export type BackpressurePolicy = 0 | 1 | 2 | 3;

export interface ChanCreateResult {
  readonly status: number;
  readonly id: number;
}

export interface ChanSendResult {
  readonly status: number;
  readonly dropped?: number;
}

export interface ChanRecvResult<T = unknown> {
  readonly status: number;
  readonly has_value: boolean;
  readonly value: T | undefined;
}

export interface StreamCreateResult {
  readonly status: number;
  readonly id: number;
}

export interface StreamNextResult<T = unknown> {
  readonly status: number;
  readonly done: boolean;
  readonly value: T | undefined;
}

export interface PubSubSubResult {
  readonly status: number;
  readonly sub_id: number;
  readonly stream_id: number;
}

export interface FeedSubResult {
  readonly status: number;
  readonly sub_id: number;
  readonly stream_id: number;
  readonly started_producer: boolean;
}

export interface StreamRuntimeStats {
  readonly activeChannels: number;
  readonly activeStreams: number;
  readonly activePubSubs: number;
  readonly activePubSubSubs: number;
  readonly activeKeyedFeeds: number;
  readonly activeFeedKeys: number;
  readonly activeFeedSubs: number;
  readonly blockedSenders: number;
  readonly blockedReceivers: number;
  readonly activeTimers: number;
  readonly activeAbortListeners: number;
}

export declare function chan_bounded_raw(scope: unknown, capacity: number, policy: BackpressurePolicy): ChanCreateResult;
export declare function chan_try_send_raw<T>(id: number, item: T): ChanSendResult;
export declare function chan_send_wait_raw<T>(signal: AbortSignal | null | undefined, id: number, item: T): Promise<ChanSendResult>;
export declare function chan_try_recv_raw<T = unknown>(id: number): ChanRecvResult<T>;
export declare function chan_recv_wait_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<ChanRecvResult<T>>;
export declare function chan_close_raw(id: number): void;
export declare function chan_is_closed_raw(id: number): boolean;
export declare function chan_len_raw(id: number): number;
export declare function chan_capacity_raw(id: number): number;
export declare function chan_dpor_key_raw(id: number): string;

export declare function stream_from_channel_raw(scope: unknown, chanId: number): StreamCreateResult;
export declare function stream_from_array_raw<T>(scope: unknown, items: readonly T[]): StreamCreateResult;
export declare function stream_empty_raw(scope: unknown): StreamCreateResult;
export declare function stream_map_raw<A, B>(scope: unknown, upstreamId: number, f: (item: A) => B): StreamCreateResult;
export declare function stream_filter_raw<A>(scope: unknown, upstreamId: number, pred: (item: A) => boolean): StreamCreateResult;
export declare function stream_take_raw(scope: unknown, upstreamId: number, n: number): StreamCreateResult;
export declare function stream_take_until_raw<A>(scope: unknown, upstreamId: number, pred: (item: A) => boolean): StreamCreateResult;
export declare function stream_prepend_one_raw<T>(scope: unknown, firstItem: T, restId: number): StreamCreateResult;
export declare function stream_merge_attach_raw(scope: unknown, outChanId: number, taskLeft: unknown, taskRight: unknown): StreamCreateResult;
export declare function stream_batch_window_raw(scope: unknown, upstreamId: number, ms: number, max: number): StreamCreateResult;
export declare function stream_next_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<StreamNextResult<T>>;
export declare function stream_collect_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<T[]>;
export declare function stream_close_raw(id: number): void;
export declare function stream_dpor_key_raw(id: number): string;

export declare function pubsub_create_raw(scope: unknown): ChanCreateResult;
export declare function pubsub_subscribe_raw(pubsubId: number, subScope: unknown, capacity: number, policy: BackpressurePolicy): PubSubSubResult;
export declare function pubsub_unsubscribe_raw(pubsubId: number, subId: number): void;
export declare function pubsub_publish_raw<T>(signal: AbortSignal | null | undefined, pubsubId: number, item: T): Promise<ChanSendResult>;
export declare function pubsub_subscriber_count_raw(pubsubId: number): number;
export declare function pubsub_close_raw(pubsubId: number): void;
export declare function pubsub_dpor_key_raw(pubsubId: number): string;

export declare function feed_create_raw(
  scope: unknown,
  capacity: number,
  policy: BackpressurePolicy,
  onStart?: ((key: string) => void) | null,
  onStop?: ((key: string) => void) | null,
): ChanCreateResult;
export declare function feed_key_dpor_raw(feedId: number, key: string): string;
export declare function feed_subscribe_raw(
  feedId: number,
  subScope: unknown,
  key: string,
  capacityOverride?: number,
  policyOverride?: BackpressurePolicy,
): FeedSubResult;
export declare function feed_spawn_managed_producer_raw(
  feedId: number,
  key: string,
  runProducer: (signal: AbortSignal) => void | Promise<void>,
): void;
export declare function feed_unsubscribe_raw(feedId: number, key: string, subId: number): void;
export declare function feed_publish_raw<T>(signal: AbortSignal | null | undefined, feedId: number, key: string, item: T): Promise<ChanSendResult>;
export declare function feed_end_raw(feedId: number, key: string): void;
export declare function feed_subscriber_count_raw(feedId: number, key: string): number;
export declare function feed_active_key_count_raw(feedId: number): number;
export declare function feed_producer_start_count_raw(feedId: number, key: string): number;
export declare function feed_producer_stop_count_raw(feedId: number, key: string): number;
export declare function feed_close_raw(feedId: number): void;

export declare function getStreamRuntimeStats(): StreamRuntimeStats;
