import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { pollee } from '@/api/client';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DollarSign, Calendar } from 'lucide-react';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

export default function EarningsTracker({ infomarian }) {
  const { t } = useTranslation();
  // Counts per poll and month. Who voted, and how, is never shown.
  const { data: supported = [], isLoading } = useQuery({
    queryKey: ['infomarianVotes', infomarian.infomarian_id],
    queryFn: () => pollee.votes.supported()
  });

  const { data: polls = [] } = useQuery({
    queryKey: ['polls'],
    queryFn: () => pollee.entities.Poll.list()
  });

  const PER_VOTE = 0.30;
  const count = (rows) => rows.reduce((sum, r) => sum + r.votes, 0);
  const totalVotes = count(supported);
  const thisMonthVotes = count(supported.filter(r => r.month === new Date().toISOString().slice(0, 7)));

  const getPollTitle = (pollId) => {
    const poll = polls.find(p => p.id === pollId);
    return poll?.title || 'Unknown Poll';
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid md:grid-cols-2 gap-4">
          {[1, 2, 3].map(i => (
            <Skeleton key={i} className="h-32 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Earnings Summary */}
      <div className="grid md:grid-cols-2 gap-4">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <Card className="border-0 shadow-lg bg-gradient-to-br from-emerald-50 to-green-50">
            <CardContent className="p-6">
              <div className="flex items-center justify-between mb-2">
                <p className="text-sm text-slate-600">{t('earnings.totalEarnings')}</p>
                <DollarSign className="w-5 h-5 text-emerald-600" />
              </div>
              <p className="text-3xl font-bold text-emerald-700">
                ${(totalVotes * PER_VOTE).toFixed(2)}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                From {totalVotes} votes supported
              </p>
            </CardContent>
          </Card>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
        >
          <Card className="border-0 shadow-lg bg-gradient-to-br from-blue-50 to-indigo-50">
            <CardContent className="p-6">
              <div className="flex items-center justify-between mb-2">
                <p className="text-sm text-slate-600">{t('earnings.thisMonth')}</p>
                <Calendar className="w-5 h-5 text-blue-600" />
              </div>
              <p className="text-3xl font-bold text-blue-700">
                ${(thisMonthVotes * PER_VOTE).toFixed(2)}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {thisMonthVotes} votes
              </p>
            </CardContent>
          </Card>
        </motion.div>

      </div>

      {/* Transaction History */}
      <Card className="border-0 shadow-xl">
        <CardHeader>
          <CardTitle>{t('earnings.transactionHistory')}</CardTitle>
        </CardHeader>
        <CardContent>
          {supported.length === 0 ? (
            <div className="text-center py-12">
              <DollarSign className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-500">{t('earnings.noTransactions')}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {supported.map((row) => (
                <div key={`${row.poll_id}-${row.month}`} className="flex items-center justify-between p-4 bg-slate-50 rounded-lg">
                  <div>
                    <p className="font-medium text-slate-900 mb-1">{getPollTitle(row.poll_id)}</p>
                    <p className="text-sm text-slate-500">{row.month} • {row.votes} votes</p>
                  </div>
                  <p className="text-lg font-bold text-emerald-600">+${(row.votes * PER_VOTE).toFixed(2)}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}