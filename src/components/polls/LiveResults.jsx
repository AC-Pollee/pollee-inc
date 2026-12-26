import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BarChart3 } from 'lucide-react';
import ResultsChart from './ResultsChart';
import PollVerification from './PollVerification';
import { useTallies } from '@/hooks/useTallies';
import { useTranslation } from 'react-i18next';

export default function LiveResults({ pollId, poll, isPollClosed }) {
  const { t } = useTranslation();
  const { tallies } = useTallies(pollId, { enabled: !!pollId, refetchInterval: isPollClosed ? false : 5000 });

  return (
    <Card className="border-0 shadow-lg">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-indigo-600" />
          {isPollClosed ? t('liveResults.finalResults') : t('liveResults.liveResults')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ResultsChart poll={poll} tally={tallies[pollId]} />
        <PollVerification poll={poll} />
      </CardContent>
    </Card>
  );
}