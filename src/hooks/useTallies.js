import { useQuery } from '@tanstack/react-query';
import { pollee } from '@/api/client';

// Vote totals. The server only ever sends counts, never who voted for what.
export function useTallies(pollId, options = {}) {
  const { data: tallies = {}, isLoading } = useQuery({
    queryKey: pollId ? ['votes', pollId] : ['votes'],
    queryFn: () => pollee.votes.tallies(pollId),
    ...options,
  });
  return { tallies, isLoading, totalFor: (id) => tallies[id]?.total || 0 };
}
