import {
  notifyManager,
  QueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type QueryKey,
} from '@tanstack/react-query';

/**
 * A client whose reload after a change always asks again. The library replaces a request under way only when the query
 * already has data. One still on its first load is left to finish, so a list asked for just before a change would keep
 * the answer from before it.
 */
export class AppQueryClient extends QueryClient {
  override invalidateQueries<TKey extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<TKey>,
    options?: InvalidateOptions,
  ): Promise<void> {
    return notifyManager.batch(() => {
      if (filters?.refetchType !== 'none') {
        for (const query of this.getQueryCache().findAll(filters)) {
          const firstLoad = query.state.data === undefined && query.state.fetchStatus !== 'idle';
          // Silent: whoever waits for the first answer gets the new one. One nobody shows is asked for again when shown.
          if (firstLoad && query.isActive()) void query.cancel({ revert: true, silent: true });
        }
      }
      return super.invalidateQueries(filters, options);
    });
  }
}
