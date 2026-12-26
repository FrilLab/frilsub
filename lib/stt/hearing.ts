import type { LocalSttHearing } from "../../types/stt";

/** Speech reaches 0.9 and more even under loud music; music itself stays below 0.7. */
export const CLEAR_LANGUAGE_PROBABILITY = 0.8;
/** The model says so itself, and rightly only together with unsure words. */
const NO_SPEECH_PROBABILITY = 0.6;
/** Music alone was never rated below 0.17. */
const CERTAIN_SPEECH_PROBABILITY = 0.1;
/** Sound that is not speech resembles no language, least of all the chosen one. */
const UNLIKELY_LANGUAGE_PROBABILITY = 0.3;
const UNSURE_CONFIDENCE = -1;
/** Words this unsure are invented, even when somebody does speak. */
const INVENTED_CONFIDENCE = -1.8;

const probabilityOf = (heard: LocalSttHearing, language: string): number =>
  heard.language.candidates.find((it) => it.language === language)
    ?.probability ?? 0;

/**
 * Whether the recognized words were really said. On music, applause and noise
 * the model writes what often ends a video, such as a request to subscribe.
 * A language that is itself only a guess, maybe from music, has to be clear,
 * unless somebody certainly speaks.
 */
export function isBelievable(
  heard: LocalSttHearing | undefined,
  language: string,
  languageKnown = true,
): boolean {
  if (!heard) return true;
  const { confidence, looped, noSpeech } = heard;
  const probability = probabilityOf(heard, language);
  if (confidence < INVENTED_CONFIDENCE) return false;
  if (looped && probability < CLEAR_LANGUAGE_PROBABILITY) return false;
  // Neither the model nor the language says that this is speech; music can
  // still bring out words that sound sure.
  if (
    noSpeech > NO_SPEECH_PROBABILITY &&
    probability < CLEAR_LANGUAGE_PROBABILITY
  ) {
    return false;
  }
  return (
    confidence >= UNSURE_CONFIDENCE ||
    (noSpeech <= NO_SPEECH_PROBABILITY &&
      probability >=
        (languageKnown || noSpeech < CERTAIN_SPEECH_PROBABILITY
          ? UNLIKELY_LANGUAGE_PROBABILITY
          : CLEAR_LANGUAGE_PROBABILITY))
  );
}

/**
 * Somebody clearly speaks, yet the model did not find the words. It often does
 * when it hears the same once more, moved a little.
 */
export function deservesSecondTry(
  heard: LocalSttHearing | undefined,
  language: string,
): boolean {
  return (
    heard !== undefined &&
    (heard.looped || heard.confidence < INVENTED_CONFIDENCE) &&
    (heard.noSpeech < CERTAIN_SPEECH_PROBABILITY ||
      (heard.noSpeech <= NO_SPEECH_PROBABILITY &&
        probabilityOf(heard, language) >= CLEAR_LANGUAGE_PROBABILITY))
  );
}

/** The language that is clearly spoken instead of `language`, if any. */
export function otherLanguageHeard(
  heard: LocalSttHearing | undefined,
  language: string,
): string | null {
  const top = heard?.language.candidates[0];
  return heard &&
    top &&
    top.language !== language &&
    top.probability >= CLEAR_LANGUAGE_PROBABILITY &&
    heard.noSpeech <= NO_SPEECH_PROBABILITY
    ? top.language
    : null;
}
