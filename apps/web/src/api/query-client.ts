import {
  notifyManager,
  QueryCache,
  QueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type QueryClientConfig,
  type QueryKey,
} from '@tanstack/react-query';
import { passing } from './errors';

/**
 * A client whose reload after a change always asks again. The library replaces a request under way only when the query
 * already has data. One still on its first load is left to finish, so a list asked for just before a change would keep
 * the answer from before it.
 *
 * A refusal also forgets what was read before it. Screens keep what they have through a reload that merely got no
 * answer; after being told no, there is nothing left to keep, then or at a later failure.
 */
export class AppQueryClient extends QueryClient {
  constructor(config: QueryClientConfig = {}) {
    super({
      ...config,
      queryCache: new QueryCache({
        onError: (error, query) => {
          if (!passing(error)) query.setState({ data: undefined });
        },
      }),
    });
  }

  override invalidateQueries<TKey extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<TKey>,
    options?: InvalidateOptions,
  ): Promise<void> {
    return notifyManager.batch(() => {
      // A caller may ask to keep a request under way (cancelRefetch: false); that includes a first load.
      if (filters?.refetchType !== 'none' && options?.cancelRefetch !== false) {
        // Only what the library will ask for again below, chosen the way it chooses.
        const type = filters?.refetchType ?? filters?.type ?? 'active';
        for (const query of this.getQueryCache().findAll({ ...filters, type })) {
          const firstLoad = query.state.data === undefined && query.state.fetchStatus !== 'idle';
          // Silent: whoever waits for the first answer gets the new one.
          if (firstLoad && !query.isDisabled()) void query.cancel({ revert: true, silent: true });
        }
      }
      return super.invalidateQueries(filters, options);
    });
  }
}
