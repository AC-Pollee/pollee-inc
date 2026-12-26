import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { pollee } from '@/api/client';
import { ShieldCheck, ShieldAlert, Shield } from 'lucide-react';
import { useTranslation } from 'react-i18next';

// Shows, on a closed poll, how far its result has been independently verified by other nodes.
// This is the distributed guarantee made visible: anyone can recount the signed record, and
// when separate nodes agree, that agreement is shown here.
export default function PollVerification({ poll }) {
  const { t } = useTranslation();
  const isClosed = poll?.status === 'closed' || (poll?.end_date && new Date(poll.end_date) <= new Date());
  const { data } = useQuery({
    queryKey: ['agreement', poll?.id],
    queryFn: () => pollee.agreement(poll.id),
    enabled: !!poll?.id && isClosed,
    refetchInterval: 60000,
  });
  if (!isClosed || !data) return null;

  const head = data.claims?.[0]?.head?.slice(0, 12);
  let tone = 'bg-slate-50 border-slate-200 text-slate-600';
  let Icon = Shield;
  let line = t('verification.sealed', { defaultValue: 'Result signed and sealed. Awaiting independent checks.' });

  if (!data.agreed) {
    tone = 'bg-red-50 border-red-200 text-red-800';
    Icon = ShieldAlert;
    line = t('verification.disagree', { defaultValue: 'Nodes disagree on this result. Treat it with caution until resolved.' });
  } else if (data.independent >= 1) {
    tone = 'bg-emerald-50 border-emerald-200 text-emerald-800';
    Icon = ShieldCheck;
    line = t('verification.verified', { count: data.independent, defaultValue: 'Result verified by {{count}} independent node(s).' });
  }

  return (
    <div className={`mt-4 rounded-lg border p-3 flex items-start gap-2 ${tone}`}>
      <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" />
      <div className="text-sm">
        <p className="font-medium">{line}</p>
        {head && (
          <p className="text-xs opacity-70 mt-0.5 font-mono">
            {t('verification.record', { defaultValue: 'Record' })} {head}… · {t('verification.nodes', { count: data.nodes, defaultValue: '{{count}} node(s) checked' })}
          </p>
        )}
      </div>
    </div>
  );
}
