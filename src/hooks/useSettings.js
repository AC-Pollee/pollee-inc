import { useQuery } from '@tanstack/react-query';
import { pollee } from '@/api/client';

// Which optional services this node has set up.
export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => pollee.config(), staleTime: Infinity }).data || {};
}
