import React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { pollee } from '@/api/client';
import { motion } from 'framer-motion';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export default function ClapButton({ comment, currentUser, claps = [], disabled = false }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const count = claps.length;
  const hasClapped = !!currentUser && claps.some(c => c.clapper_user_id === currentUser.id);
  const isOwnComment = !!currentUser && comment.created_by_id === currentUser.id;
  const canClap = !!currentUser && !disabled && !isOwnComment && !hasClapped;

  const clap = useMutation({
    mutationFn: () => pollee.entities.Clap.create({ comment_id: comment.id }),
    onSuccess: () => {
      queryClient.invalidateQueries(['claps', comment.poll_id]);
      queryClient.invalidateQueries(['currentUser']);
    }
  });

  const handleClick = (e) => {
    e.stopPropagation();
    if (!canClap) return;
    clap.mutate();
  };

  return (
    <motion.button
      type="button"
      onClick={handleClick}
      disabled={!canClap}
      whileTap={canClap ? { scale: 0.85 } : undefined}
      className={`flex items-center gap-1.5 h-6 md:h-7 px-2 rounded-full text-xs font-medium transition-all ${
        hasClapped
          ? 'bg-amber-100 text-amber-700 border border-amber-300'
          : canClap
            ? 'text-slate-500 hover:text-amber-600 hover:bg-amber-50 border border-transparent'
            : 'text-slate-400 border border-transparent cursor-not-allowed'
      }`}
      title={
        isOwnComment
          ? t('clapButton.ownComment')
          : hasClapped
            ? t('clapButton.alreadyClapped')
            : canClap
              ? t('clapButton.canClap')
              : t('clapButton.loginToClap')
      }
    >
      <motion.span
        animate={hasClapped ? { scale: [1, 1.25, 1] } : { scale: 1 }}
        transition={{ duration: 0.3 }}
        className="flex items-center"
      >
        <Sparkles
          className={`w-3.5 h-3.5 md:w-4 md:h-4 ${hasClapped ? 'fill-amber-400 text-amber-600' : ''}`}
        />
      </motion.span>
      <span className="tabular-nums">{count}</span>
    </motion.button>
  );
}