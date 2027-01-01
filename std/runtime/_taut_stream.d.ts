// Declarations for `_taut_stream.mjs`, the runtime of `Std.Channel`, `Std.Stream`, `Std.PubSub` and `Std.KeyedFeed`.

export declare const POLICY_SUSPEND: 0;
export declare const POLICY_DROP_OLDEST: 1;
export declare const POLICY_FAIL: 3;
/** `Std.Channel.OverflowPolicy`: suspend, drop oldest, drop newest, fail. */
export type OverflowPolicyCode = 0 | 1 | 2 | 3;

export declare const CHAN_OK: 0;
export declare const CHAN_ERR_FULL: 2;
/** Ok, invalid capacity, full, closed. */
export type ChanCode = 0 | 1 | 2 | 3;
/** Ok, invalid argument, closed. */
export type HubCode = 0 | 1 | 2;

/** The part of a fiber context that a handle uses; `S` is the simulator. */
export interface StreamScope {
  readonly signal: AbortSignal;
  readonly now: number;
  readonly S?: object;
  onExit(cleanup: () => void): void;
  spawn(body: (fiber: unknown) => unknown): StreamTask;
}
export interface StreamTask {
  cancel(reason?: unknown): void;
}
type Signal = AbortSignal | null | undefined;

export type StreamItem<T> =
  | { readonly has_value: true; readonly value: T }
  | { readonly has_value: false; readonly value: undefined };
export interface StreamHandle {
  readonly id: number;
  /** The conflict key of the handle in simulations. */
  readonly dpor_key: string;
}
export interface HubSubscription {
  readonly err_code: HubCode;
  readonly stream_id: number;
  readonly sub_id: number;
}

export declare function chan_bounded_raw(
  scope: StreamScope,
  capacity: number,
  policy: OverflowPolicyCode,
): StreamHandle & { readonly err_code: ChanCode };
export declare function chan_try_send_raw(id: number, item: unknown): ChanCode;
export declare function chan_send_wait_raw(signal: Signal, id: number, item: unknown): Promise<ChanCode>;
/** `ready` is false when the channel is open but empty. */
export declare function chan_try_recv_raw<T = unknown>(id: number): StreamItem<T> & { readonly ready: boolean };
export declare function chan_recv_wait_raw<T = unknown>(signal: Signal, id: number): Promise<StreamItem<T>>;
export declare function chan_close_raw(id: number): void;
export declare function chan_is_closed_raw(id: number): boolean;
export declare function chan_len_raw(id: number): number;
export declare function chan_capacity_raw(id: number): number;

export declare function stream_from_channel_raw(scope: StreamScope, chanId: number): StreamHandle;
export declare function stream_from_array_raw(scope: StreamScope, items: readonly unknown[]): StreamHandle;
export declare function stream_empty_raw(scope: StreamScope): StreamHandle;
export declare function stream_map_raw<A>(scope: StreamScope, upstreamId: number, f: (item: A) => unknown): StreamHandle;
export declare function stream_filter_raw<A>(scope: StreamScope, upstreamId: number, pred: (item: A) => boolean): StreamHandle;
export declare function stream_take_raw(scope: StreamScope, upstreamId: number, n: number): StreamHandle;
export declare function stream_take_until_raw<A>(scope: StreamScope, upstreamId: number, pred: (item: A) => boolean): StreamHandle;
export declare function stream_prepend_one_raw(scope: StreamScope, firstItem: unknown, restId: number): StreamHandle;
export declare function stream_merge_attach_raw(
  scope: StreamScope,
  outChanId: number,
  taskLeft: StreamTask,
  taskRight: StreamTask,
): StreamHandle;
export declare function stream_batch_window_raw(
  scope: StreamScope,
  upstreamId: number,
  ms: number,
  max: number,
): StreamHandle & { readonly err_code: 0 | 1 };
export declare function stream_next_raw<T = unknown>(signal: Signal, id: number): Promise<StreamItem<T>>;
export declare function stream_collect_raw<T = unknown>(signal: Signal, id: number): Promise<T[]>;
export declare function stream_close_raw(id: number): void;

export declare function pubsub_create_raw(scope: StreamScope): StreamHandle;
export declare function pubsub_subscribe_raw(
  pubsubId: number,
  subScope: StreamScope,
  capacity: number,
  policy: OverflowPolicyCode,
): HubSubscription;
export declare function pubsub_unsubscribe_raw(pubsubId: number, subId: number): void;
/** Returns how many subscribers took the item. */
export declare function pubsub_publish_raw(signal: Signal, pubsubId: number, item: unknown): Promise<number>;
export declare function pubsub_subscriber_count_raw(pubsubId: number): number;
export declare function pubsub_close_raw(pubsubId: number): void;

export declare function feed_create_raw<K>(
  scope: StreamScope,
  capacity: number,
  policy: OverflowPolicyCode,
  onStart?: ((key: K) => void) | null,
  onStop?: ((key: K) => void) | null,
): { readonly err_code: HubCode; readonly id: number; readonly dpor_prefix: string };
export declare function feed_key_dpor_raw(feedId: number, key: unknown): string;
/** A `capacityOverride` of 0 and a `policyOverride` of -1 mean the settings of the feed. */
export declare function feed_subscribe_raw(
  feedId: number,
  subScope: StreamScope,
  key: unknown,
  capacityOverride: number,
  policyOverride: OverflowPolicyCode | -1,
): HubSubscription & { readonly started_producer: boolean };
export declare function feed_spawn_managed_producer_raw<K>(
  feedId: number,
  key: K,
  runProducer: (fiber: unknown, key: K) => unknown,
): void;
/** Returns whether that was the last subscriber of the key. */
export declare function feed_unsubscribe_raw(feedId: number, key: unknown, subId: number): boolean;
export declare function feed_publish_raw(signal: Signal, feedId: number, key: unknown, item: unknown): Promise<number>;
export declare function feed_end_raw(feedId: number, key: unknown): void;
export declare function feed_subscriber_count_raw(feedId: number, key: unknown): number;
export declare function feed_active_key_count_raw(feedId: number): number;
export declare function feed_producer_start_count_raw(feedId: number, key: unknown): number;
export declare function feed_producer_stop_count_raw(feedId: number, key: unknown): number;
export declare function feed_close_raw(feedId: number): void;

/** What is still alive, for leak checks. */
export declare function getStreamRuntimeStats(): {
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
};
