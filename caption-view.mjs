export const EMPTY_CAPTION_STATE = Object.freeze({
  phase: "idle",
  message: "等待开始",
  lines: [],
  stableLines: [],
  bufferTranscription: "",
  bufferTranslation: "",
  audioLevelDb: null,
  startedAt: null,
  updatedAt: null
});

export function plainText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (typeof value.text === "string") {
    return value.text.replace(/\s+/g, " ").trim();
  }
  return String(value).replace(/\s+/g, " ").trim();
}

const INVALID_TRANSLATION_PATTERNS = [
  /仅输出译文/i,
  /只输出译文/i,
  /不要解释/i,
  /不要添加原文/i,
  /使用中国大陆英雄联盟/i,
  /英雄、装备、符文/i,
  /BP、兵线、视野/i,
  /选手及战队ID/i,
  /根据BP或局内语境/i,
  /忠实保留比分/i,
  /如果您能提供(?:更)?清晰/i,
  /我将很乐意/i,
  /进一步的整理和解释/i,
  /请(?:您)?提供(?:更)?清晰/i,
  /好了[，,]\s*开始聊天吧/i
];

const COMMON_SHORT_ASR_HALLUCINATIONS = new Set([
  "i dont know",
  "thank you",
  "thank you so much",
  "thank you for watching",
  "thanks",
  "thanks for watching",
  "please subscribe",
  "subscribe"
]);

export function normalizeHallucinationPhrase(value) {
  return plainText(value)
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isCommonShortHallucination(value) {
  return COMMON_SHORT_ASR_HALLUCINATIONS.has(
    normalizeHallucinationPhrase(value)
  );
}

export function usableTranslation(value) {
  const text = plainText(value)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\/?target>/gi, "")
    .trim();
  if (!text || text.length > 1200) return "";
  if (INVALID_TRANSLATION_PATTERNS.some((pattern) => pattern.test(text))) return "";
  return text;
}

function timestampSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const normalized = String(value ?? "").trim();
  if (!normalized) return null;
  const parts = normalized
    .split(":")
    .map((part) => Number(part));
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function timestampLabel(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const rounded = Math.max(0, Math.round(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const remainder = String(rounded % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}`
    : `${String(minutes).padStart(2, "0")}:${remainder}`;
}

function splitLongSentence(sentence, maximumCharacters) {
  if (sentence.length <= maximumCharacters) return [sentence];

  const clauses = sentence
    .split(/(?<=[,;:，；：])\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (clauses.length <= 1) return [sentence];

  const result = [];
  let buffer = "";
  for (const clause of clauses) {
    const candidate = [buffer, clause].filter(Boolean).join(" ");
    if (buffer && candidate.length > maximumCharacters) {
      result.push(buffer);
      buffer = clause;
    } else {
      buffer = candidate;
    }
  }
  if (buffer) result.push(buffer);
  return result;
}

export function sentenceSegments(text, language = "en", maximumCharacters = 320) {
  const normalized = plainText(text);
  if (!normalized) return [];

  let sentences = [];
  if (typeof Intl?.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(language, { granularity: "sentence" });
    sentences = [...segmenter.segment(normalized)]
      .map((entry) => entry.segment.trim())
      .filter(Boolean);
  } else {
    sentences = normalized
      .match(/[^.!?。！？]+(?:[.!?。！？]+["'”’）)]*)?|.+$/g)
      ?.map((part) => part.trim())
      .filter(Boolean) ?? [normalized];
  }

  return sentences.flatMap((sentence) =>
    splitLongSentence(sentence, maximumCharacters)
  );
}

const wordSegmenters = new Map();

export function readableWordCount(value, language = "en") {
  const text = plainText(value);
  if (!text) return 0;

  if (typeof Intl?.Segmenter === "function") {
    const locale = plainText(language).toLowerCase() || "und";
    try {
      if (!wordSegmenters.has(locale)) {
        wordSegmenters.set(
          locale,
          new Intl.Segmenter(locale, { granularity: "word" })
        );
      }
      return [...wordSegmenters.get(locale).segment(text)]
        .filter((entry) => entry.isWordLike)
        .length;
    } catch {
      // Fall through to the Unicode-aware approximation below.
    }
  }

  const latinWords = text.match(
    /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu
  ) ?? [];
  return latinWords.length;
}

function readableSentenceCount(value, language = "en") {
  const text = plainText(value);
  if (!text) return 0;
  return Math.max(
    1,
    sentenceSegments(text, language, Number.MAX_SAFE_INTEGER).length
  );
}

function groupParts(parts, targetCount, separator = " ") {
  if (parts.length === targetCount) return parts;
  const result = [];
  for (let index = 0; index < targetCount; index += 1) {
    const start = Math.floor((index * parts.length) / targetCount);
    const end = Math.floor(((index + 1) * parts.length) / targetCount);
    result.push(parts.slice(start, Math.max(start + 1, end)).join(separator).trim());
  }
  return result;
}

function splitAlignedLine(line, maximumCharacters) {
  const sourceLanguage = plainText(line.language).toLowerCase() || "en";
  const sourceParts = sentenceSegments(
    line.text,
    sourceLanguage,
    maximumCharacters
  );
  if (sourceParts.length <= 1) return [line];

  const translationParts = sentenceSegments(
    line.translation,
    "zh",
    maximumCharacters
  );
  if (!translationParts.length) {
    // Keep an untranslated source line atomic. It must occupy a durable row
    // immediately; when translation arrives, the current full server
    // snapshot will replace it with aligned bilingual sentence rows.
    return [line];
  }
  let pairedSource = sourceParts;
  let pairedTranslation = translationParts;

  // Never guess sentence alignment against one undivided translation.
  if (translationParts.length === 1) return [line];
  const pairCount = Math.min(sourceParts.length, translationParts.length);
  pairedSource = groupParts(sourceParts, pairCount, " ");
  pairedTranslation = groupParts(translationParts, pairCount, "");

  const startSeconds = timestampSeconds(line.start);
  const endSeconds = timestampSeconds(line.end);
  const duration = Number.isFinite(startSeconds) && Number.isFinite(endSeconds)
    ? Math.max(0, endSeconds - startSeconds)
    : null;
  const weights = pairedSource.map((text) => Math.max(1, text.length));
  const totalWeight = weights.reduce((total, weight) => total + weight, 0);
  let consumedWeight = 0;

  return pairedSource.map((text, index) => {
    const partStart = duration == null
      ? line.start
      : timestampLabel(startSeconds + duration * (consumedWeight / totalWeight));
    consumedWeight += weights[index];
    const partEnd = duration == null
      ? line.end
      : timestampLabel(startSeconds + duration * (consumedWeight / totalWeight));
    return {
      ...line,
      id: `${line.id}:sentence-${index}`,
      start: partStart,
      end: partEnd,
      text,
      translation: pairedTranslation[index] ?? ""
    };
  });
}

function hardSentenceEnd(text) {
  return /[.!?。！？]["'”’）)]*$/.test(text);
}

function joinTranslation(left, right) {
  if (!left) return right;
  if (!right) return left;
  return /[。！？，；：]$/.test(left) ? `${left}${right}` : `${left} ${right}`;
}

export function segmentCaptionLines(lines, options = {}) {
  const softPauseSeconds = options.softPauseSeconds ?? 1.4;
  const hardPauseSeconds = options.hardPauseSeconds ?? 2.4;
  const minimumWords = options.minimumWords ?? 18;
  const targetWords = options.targetWords ?? 34;
  const maximumWords = options.maximumWords ?? 52;
  const maximumSentences = options.maximumSentences ?? 3;
  const maximumDurationSeconds = options.maximumDurationSeconds ?? 20;
  const maximumCharacters = options.maximumCharacters ?? 320;
  const expanded = lines.flatMap((line) =>
    splitAlignedLine(line, maximumCharacters)
  );
  const result = [];

  for (const line of expanded) {
    const previous = result.at(-1);
    if (!previous) {
      result.push(line);
      continue;
    }

    const previousEnd = timestampSeconds(previous.end);
    const currentStart = timestampSeconds(line.start);
    const gap = Number.isFinite(previousEnd) && Number.isFinite(currentStart)
      ? Math.max(0, currentStart - previousEnd)
      : Number.POSITIVE_INFINITY;
    const language = previous.language || line.language || "en";
    const previousWords = readableWordCount(previous.text, language);
    const combinedText = `${previous.text} ${line.text}`
      .replace(/\s+/g, " ")
      .trim();
    const combinedWords = readableWordCount(combinedText, language);
    const combinedSentences = readableSentenceCount(combinedText, language);
    const paragraphStart = timestampSeconds(previous.start);
    const paragraphEnd = timestampSeconds(line.end);
    const paragraphDuration =
      Number.isFinite(paragraphStart) && Number.isFinite(paragraphEnd)
        ? Math.max(0, paragraphEnd - paragraphStart)
        : 0;
    const previousIsFragment = !hardSentenceEnd(previous.text);
    const allowedPause =
      previousIsFragment || previousWords < minimumWords
        ? hardPauseSeconds
        : softPauseSeconds;
    const translationStateMatches =
      Boolean(previous.translation) === Boolean(line.translation);
    const shouldMerge =
      previous.speaker === line.speaker &&
      translationStateMatches &&
      gap <= allowedPause &&
      combinedWords <= maximumWords &&
      combinedSentences <= maximumSentences &&
      paragraphDuration <= maximumDurationSeconds &&
      (previousIsFragment || previousWords < targetWords);

    if (!shouldMerge) {
      result.push(line);
      continue;
    }

    result[result.length - 1] = {
      ...previous,
      id: `${previous.id}+${line.id}`,
      end: line.end,
      text: combinedText,
      translation: joinTranslation(previous.translation, line.translation)
    };
  }
  return result;
}

function normalizeTime(value) {
  if (value == null || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) {
    const totalSeconds = Math.max(0, Math.floor(value));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = String(totalSeconds % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }
  return String(value).replace(/^0:/, "");
}

export function filterLikelyHallucinatedLines(lines) {
  if (!Array.isArray(lines) || lines.length < 2) return lines ?? [];

  const suspicious = lines.filter((line) =>
    isCommonShortHallucination(line.text)
  );
  if (suspicious.length < 2) return lines;

  const phraseCounts = new Map();
  for (const line of suspicious) {
    const phrase = normalizeHallucinationPhrase(line.text);
    phraseCounts.set(phrase, (phraseCounts.get(phrase) ?? 0) + 1);
  }
  const hasRepeatedPhrase = [...phraseCounts.values()]
    .some((count) => count >= 2);
  const suspiciousRatio = suspicious.length / lines.length;
  const firstStart = timestampSeconds(suspicious[0]?.start);
  const lastStart = timestampSeconds(suspicious.at(-1)?.start);
  const suspiciousSpan = Number.isFinite(firstStart) && Number.isFinite(lastStart)
    ? Math.max(0, lastStart - firstStart)
    : 0;
  const looksLikeHallucinationRun =
    suspiciousRatio >= 0.6 &&
    (hasRepeatedPhrase || suspiciousSpan >= 12);

  if (!looksLikeHallucinationRun) return lines;
  return lines.filter((line) => !isCommonShortHallucination(line.text));
}

export function normalizeServerMessage(payload, previousState = EMPTY_CAPTION_STATE) {
  if (!payload || typeof payload !== "object") return previousState;

  if (payload.type === "ready_to_stop") {
    return {
      ...previousState,
      phase: "finished",
      message: "本段音频处理完成",
      updatedAt: Date.now()
    };
  }

  const sourceLines = Array.isArray(payload.lines) ? payload.lines : [];
  const normalizedLines = filterLikelyHallucinatedLines(sourceLines
    .filter((line) => line && line.speaker !== -2 && plainText(line.text))
    .slice(-120)
    .map((line, index) => ({
      id: [
        "server-line",
        line.speaker ?? 1,
        index,
        normalizeTime(line.start),
      ].join("|"),
      speaker: line.speaker ?? 1,
      start: normalizeTime(line.start),
      end: normalizeTime(line.end),
      language: plainText(line.detected_language).toUpperCase(),
      text: plainText(line.text),
      translation: usableTranslation(line.translation)
    })));
  const lines = segmentCaptionLines(normalizedLines);
  const previousStable = Array.isArray(previousState.stableLines)
    ? previousState.stableLines
    : [];
  const previousStableById = new Map(
    previousStable.map((line) => [line.id, line])
  );
  const stableLines = lines
    .filter((line) => Boolean(line.text))
    .map((line) => {
      const previous = previousStableById.get(line.id);
      return {
        ...previous,
        ...line,
        translation: line.translation || previous?.translation || ""
      };
    })
    .sort((left, right) => {
      const leftStart = timestampSeconds(left.start);
      const rightStart = timestampSeconds(right.start);
      if (Number.isFinite(leftStart) && Number.isFinite(rightStart)) {
        return leftStart - rightStart;
      }
      return 0;
    })
    .slice(-120);

  return {
    ...previousState,
    phase: payload.error ? "error" : "capturing",
    message: payload.error ? plainText(payload.error) : "正在识别与翻译",
    lines,
    stableLines,
    bufferTranscription: (() => {
      const text = plainText([
      payload.buffer_diarization,
      payload.buffer_transcription
      ].filter(Boolean).join(" "));
      return isCommonShortHallucination(text) ? "" : text;
    })(),
    bufferTranslation: plainText(payload.buffer_translation),
    updatedAt: Date.now()
  };
}

export function displaySegments(state, maximum = 3, options = {}) {
  const maximumSegments = Math.max(1, maximum);
  const finalized = options.stableOnly
    ? (Array.isArray(state?.stableLines) ? state.stableLines : [])
    : (Array.isArray(state?.lines) ? state.lines : []);
  const filtered = options.requireTranslation
    ? finalized.filter((line) => Boolean(usableTranslation(line.translation)))
    : finalized;
  if (options.includeLive === false) {
    return filtered.slice(-maximumSegments);
  }
  const hasLiveText = Boolean(state?.bufferTranscription || state?.bufferTranslation);
  if (!hasLiveText) return filtered.slice(-maximumSegments);

  const liveLine = {
    id: "live-buffer",
    speaker: filtered.at(-1)?.speaker ?? 1,
    start: "",
    end: "",
    language: filtered.at(-1)?.language ?? "EN",
    text: plainText(state.bufferTranscription),
    translation: usableTranslation(state.bufferTranslation)
  };
  const liveSegments = segmentCaptionLines([liveLine])
    .map((segment) => ({ ...segment, live: true }))
    .slice(-maximumSegments);
  const finalSlots = Math.max(0, maximumSegments - liveSegments.length);

  return [
    ...(finalSlots ? filtered.slice(-finalSlots) : []),
    ...liveSegments
  ];
}

function appendText(parent, className, value) {
  const element = document.createElement("div");
  element.className = className;
  element.textContent = value;
  parent.append(element);
  return element;
}

export class CaptionRenderer {
  constructor(root, options = {}) {
    this.root = root;
    this.maximum = options.maximum ?? 3;
    this.emptyText = options.emptyText ?? "播放音频后，字幕会显示在这里";
    this.stableOnly = options.stableOnly === true;
    this.requireTranslation = options.requireTranslation === true;
    this.includeLive = options.includeLive !== false;
    this.showPending = options.showPending !== false;
  }

  render(state, settings = {}) {
    const showOriginal = settings.showOriginal !== false;
    const showTranslation = settings.showTranslation !== false;
    const segments = displaySegments(state, this.maximum, {
      stableOnly: this.stableOnly,
      requireTranslation: this.requireTranslation,
      includeLive: this.includeLive
    });
    this.root.replaceChildren();
    this.root.style.setProperty("--caption-font-size", `${settings.fontSize ?? 24}px`);

    if (!segments.length) {
      const empty = document.createElement("div");
      empty.className = "caption-empty";
      empty.textContent = state?.phase === "error"
        ? state.message
        : this.emptyText;
      this.root.append(empty);
      return;
    }

    for (const segment of segments) {
      const article = document.createElement("article");
      article.className = `caption-segment${segment.live ? " is-live" : ""}`;
      article.dataset.captionId = segment.id || "";
      article.dataset.captionStart = segment.start || "";

      const meta = document.createElement("div");
      meta.className = "caption-meta";

      const dot = document.createElement("span");
      dot.className = "speaker-dot";
      meta.append(dot);

      const speaker = document.createElement("span");
      speaker.textContent = `说话人 ${segment.speaker || 1}`;
      meta.append(speaker);

      const time = document.createElement("span");
      time.textContent = segment.start || (segment.live ? "实时" : "");
      meta.append(time);

      if (segment.language) {
        const language = document.createElement("span");
        language.className = "language-tag";
        language.textContent = segment.language;
        meta.append(language);
      }

      article.append(meta);
      if (showOriginal && segment.text) {
        appendText(article, "caption-original", segment.text);
      }
      if (showTranslation && segment.translation) {
        appendText(article, "caption-translation", segment.translation);
      }

      if (this.showPending && (
        (showOriginal && !segment.text) ||
        (showTranslation && segment.text && !segment.translation)
      )) {
        appendText(article, "caption-pending", "翻译中…");
      }
      this.root.append(article);
    }
  }
}
