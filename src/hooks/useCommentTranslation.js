import { useQuery } from '@tanstack/react-query';
import { pollee } from '@/api/client';
import i18n from '@/i18n';
import { useSettings } from '@/hooks/useSettings';

const LANGUAGE_NAMES = { en: 'English', fr: 'French', de: 'German', es: 'Spanish', nl: 'Dutch' };

export function useCommentTranslation(comment) {
  const settings = useSettings(); // without an AI service, the original text is shown
  const lang = (i18n.language || 'en').split('-')[0];
  const content = comment?.content || '';
  const targetLang = LANGUAGE_NAMES[lang];
  const needsTranslation = lang !== 'en' && !!targetLang && !!content && !!settings.ai;
  const query = useQuery({
    queryKey: ['comment-translation', comment?.id, lang, content],
    enabled: needsTranslation,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    queryFn: async () => {
      const result = await pollee.translate('comment', comment.id, lang);
      return result.content;
    },
  });
  return { translation: needsTranslation ? query.data : null, needsTranslation, targetLang,
    loading: needsTranslation && query.isFetching, error: needsTranslation ? query.error : null,
    retryTranslation: query.refetch, translationKey: JSON.stringify([comment?.id, lang, content]) };
}