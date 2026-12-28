import {
  notifyManager,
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
 */
export class AppQueryClient extends QueryClient {
  /**
   * A change is always attempted when it is asked for. By default the library holds one made while the browser is
   * offline and sends it when the connection returns, with nothing said to the person, who may by then have done the
   * same thing again. Sent at once it fails, and the screen says so.
   */
  constructor(config: QueryClientConfig = {}) {
    const { mutations, ...others } = config.defaultOptions ?? {};
    super({ ...config, defaultOptions: { ...others, mutations: { networkMode: 'always', ...mutations } } });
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

  // A refusal also forgets what was read before it. Screens keep what they have through a reload that merely got no
  // answer; after being told no, there is nothing left to keep, then or at a later failure.
  private readonly forgetRefused = this.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'error' && !passing(event.action.error))
      event.query.setState({ data: undefined });
  });
}
