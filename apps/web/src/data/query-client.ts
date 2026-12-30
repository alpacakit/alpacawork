import { bindWriteAccess, waitToSend, type WriteBasis } from './connection';
import { MutationCache, notifyManager, QueryCache, QueryClient } from "@tanstack/react-query";
import { observeReadProofs } from './read-model';
import { READ_RETRIES, readDeadlinePassed, readRetryDelay, requireWriteAccess } from './client';
import { notify, recordFailure } from "@/lib/notify";
import { later, whenFingerStill } from "@/lib/later";

// A read's readers draw in a task of their own already (the default is a timer); this lets a waiting key go first, and
// a finger carrying a card.
notifyManager.setScheduler(work => later(() => whenFingerStill(work)));


declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /**
       * `false` when the screen shows this mutation's failure itself (inside a
       * form); the shared toast then stays silent. Omitted means toast.
       */
      errorToast?: false;
      /** Asked for while the connection is being opened, it is sent once that is there (waitToSend) rather than refused. */
      waitsToSend?: true;
    };
  }
}
export const queryClient = new QueryClient({
  // A read that fails is said where it is read (a list's line, the reader); its cause is kept here, once a fetch.
  queryCache: new QueryCache({ onError: (error, query) => recordFailure(error, `read ${JSON.stringify(query.queryKey)}`) }),
  // Every failed mutation is toasted, unless it opts out with `meta.errorToast`.
  mutationCache: new MutationCache({
    onMutate: (variables, mutation) => {
      const guard = () => requireWriteAccess(variables && typeof variables === 'object' && 'basis' in variables ? variables.basis as WriteBasis : undefined);
      return mutation.meta?.waitsToSend ? waitToSend().then(guard) : guard();
    },
    // Recorded always; a screen that says the failure itself (a form) opts out of the toast only.
    onError: (error, _variables, _result, mutation) => {
      const about = `mutation ${JSON.stringify(mutation.options.mutationKey ?? "")}`;
      if (mutation.meta?.errorToast === false) recordFailure(error, about);
      else notify.failure(error, { about });
    },
  }),
  defaultOptions: {
    queries: {
      networkMode: "always",
      retry: (count, error) => count < READ_RETRIES && readDeadlinePassed(error),
      retryDelay: readRetryDelay,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    },
    mutations: { networkMode: "always", retry: false },
  },
});

observeReadProofs(queryClient);

bindWriteAccess(queryClient);
