import assert from "node:assert/strict";
import {
  EMPTY_CAPTION_STATE,
  displaySegments,
  filterLikelyHallucinatedLines,
  isCommonShortHallucination,
  normalizeServerMessage,
  plainText,
  readableWordCount,
  segmentCaptionLines,
  sentenceSegments,
  usableTranslation
} from "../caption-view.mjs";

assert.equal(plainText({ text: "  中文   翻译 " }), "中文 翻译");
assert.equal(isCommonShortHallucination(" I don’t know. "), true);
assert.equal(
  readableWordCount("Faker has no flash, and T1 can force Baron.", "en"),
  9
);

const normalized = normalizeServerMessage({
  status: "active_transcription",
  lines: [
    {
      speaker: 1,
      start: "0:00:04",
      end: "0:00:08",
      detected_language: "en",
      text: "  The play starts now. ",
      translation: { text: " 这波操作现在开始。 " }
    },
    {
      speaker: -2,
      start: "0:00:08",
      end: "0:00:09",
      text: ""
    }
  ],
  buffer_transcription: " They are moving ",
  buffer_translation: " 他们正在移动 "
}, EMPTY_CAPTION_STATE);

assert.equal(normalized.lines.length, 1);
assert.equal(normalized.lines[0].start, "00:04");
assert.equal(normalized.lines[0].translation, "这波操作现在开始。");
assert.equal(normalized.stableLines.length, 1);
assert.equal(normalized.bufferTranscription, "They are moving");

const hallucinationOnly = normalizeServerMessage({
  lines: [
    { speaker: 1, start: "0:00:00", end: "0:00:02", text: "I don't know." },
    { speaker: 1, start: "0:01:02", end: "0:01:04", text: "Thank you." },
    { speaker: 1, start: "0:03:04", end: "0:03:06", text: "I don't know." }
  ],
  buffer_transcription: "Thank you."
}, EMPTY_CAPTION_STATE);
assert.equal(hallucinationOnly.lines.length, 0);
assert.equal(hallucinationOnly.stableLines.length, 0);
assert.equal(hallucinationOnly.bufferTranscription, "");

const legitimateShortPhrase = filterLikelyHallucinatedLines([
  { start: "00:01", text: "Thank you." },
  { start: "00:02", text: "Now Faker is moving toward the drake." }
]);
assert.equal(legitimateShortPhrase.length, 2);

const visible = displaySegments(normalized, 3);
assert.equal(visible.length, 2);
assert.equal(visible[1].live, true);
assert.equal(visible[1].translation, "他们正在移动");

const rollingVisible = displaySegments({
  lines: normalized.lines,
  bufferTranscription: "First live sentence. Second live sentence.",
  bufferTranslation: "第一句实时字幕。第二句实时字幕。"
}, 2);
assert.equal(rollingVisible.length, 2);
assert.equal(rollingVisible[0].text, "First live sentence.");
assert.equal(rollingVisible[0].translation, "第一句实时字幕。");
assert.equal(rollingVisible[1].text, "Second live sentence.");
assert.equal(rollingVisible[1].translation, "第二句实时字幕。");
assert.ok(rollingVisible.every((line) => line.live));

const committedOnly = displaySegments(normalized, 3, {
  stableOnly: true,
  requireTranslation: true,
  includeLive: false
});
assert.equal(committedOnly.length, 1);
assert.equal(committedOnly[0].text, "The play starts now.");

assert.equal(
  usableTranslation("如果您能提供更清晰、准确的翻译，我将很乐意进一步解释。"),
  ""
);
const rejectedJunk = normalizeServerMessage({
  lines: [
    {
      speaker: 1,
      start: "0:00:04",
      end: "0:00:08",
      detected_language: "en",
      text: "The play starts now.",
      translation: "这波操作现在开始。"
    },
    {
      speaker: 1,
      start: "0:00:09",
      end: "0:00:10",
      detected_language: "en",
      text: "Quick thing, we did it.",
      translation: "只输出译文，不要解释，不要添加原文没有的信息。"
    }
  ]
}, normalized);
assert.equal(rejectedJunk.stableLines.length, 2);
assert.equal(rejectedJunk.stableLines[0].text, "The play starts now.");
assert.equal(rejectedJunk.stableLines[1].text, "Quick thing, we did it.");
assert.equal(rejectedJunk.stableLines[1].translation, "");

const pendingOriginal = normalizeServerMessage({
  lines: [{
    speaker: 1,
    start: "0:00:11",
    end: "0:00:12",
    detected_language: "en",
    text: "The pending source stays visible."
  }]
}, EMPTY_CAPTION_STATE);
assert.equal(pendingOriginal.stableLines.length, 1);
assert.equal(pendingOriginal.stableLines[0].translation, "");

const completedOriginal = normalizeServerMessage({
  lines: [{
    speaker: 1,
    start: "0:00:11",
    end: "0:00:12",
    detected_language: "en",
    text: "The pending source stays visible.",
    translation: "等待中的原文会一直显示。"
  }]
}, pendingOriginal);
assert.equal(completedOriginal.stableLines.length, 1);
assert.equal(completedOriginal.stableLines[0].id, pendingOriginal.stableLines[0].id);
assert.equal(completedOriginal.stableLines[0].translation, "等待中的原文会一直显示。");

const finished = normalizeServerMessage({ type: "ready_to_stop" }, normalized);
assert.equal(finished.phase, "finished");
assert.equal(finished.lines.length, 1);

assert.deepEqual(
  sentenceSegments("First sentence. Second sentence?", "en"),
  ["First sentence.", "Second sentence?"]
);

const splitBilingual = segmentCaptionLines([
  {
    id: "bilingual",
    speaker: 1,
    start: "00:10",
    end: "00:18",
    language: "EN",
    text: "Faker has no flash. T1 can force the fight now.",
    translation: "Faker 没有闪现。T1 现在可以强行开团。",
  }
]);
assert.equal(splitBilingual.length, 1);
assert.equal(
  splitBilingual[0].text,
  "Faker has no flash. T1 can force the fight now."
);
assert.equal(
  splitBilingual[0].translation,
  "Faker 没有闪现。T1 现在可以强行开团。"
);

const mergedPauseFragments = segmentCaptionLines([
  {
    id: "fragment-1",
    speaker: 1,
    start: "00:20",
    end: "00:21",
    language: "EN",
    text: "Caps is moving",
    translation: "Caps 正在移动"
  },
  {
    id: "fragment-2",
    speaker: 1,
    start: "00:21.5",
    end: "00:23",
    language: "EN",
    text: "toward the top side.",
    translation: "前往上半区。"
  }
]);
assert.equal(mergedPauseFragments.length, 1);
assert.equal(mergedPauseFragments[0].text, "Caps is moving toward the top side.");
assert.equal(mergedPauseFragments[0].translation, "Caps 正在移动 前往上半区。");

const separatedByPause = segmentCaptionLines([
  {
    id: "pause-1",
    speaker: 1,
    start: "00:30",
    end: "00:31",
    language: "EN",
    text: "He waits",
    translation: "他在等待"
  },
  {
    id: "pause-2",
    speaker: 1,
    start: "00:34",
    end: "00:35",
    language: "EN",
    text: "then starts the fight.",
    translation: "然后发起团战。"
  }
]);
assert.equal(separatedByPause.length, 2);

const groupedReadingParagraphs = segmentCaptionLines([
  {
    id: "reading-1",
    speaker: 1,
    start: "01:00",
    end: "01:04",
    language: "EN",
    text: "T1 controls the river and keeps vision around Baron.",
    translation: "T1 控制着河道，并保持着大龙附近的视野。"
  },
  {
    id: "reading-2",
    speaker: 1,
    start: "01:04.7",
    end: "01:09",
    language: "EN",
    text: "Gen.G cannot walk into the pit without checking every brush.",
    translation: "GEN 无法在不检查每个草丛的情况下走进龙坑。"
  },
  {
    id: "reading-3",
    speaker: 1,
    start: "01:09.6",
    end: "01:14",
    language: "EN",
    text: "That gives Faker enough time to threaten the flank.",
    translation: "这给了 Faker 足够的时间从侧翼施压。"
  },
  {
    id: "reading-4",
    speaker: 1,
    start: "01:14.5",
    end: "01:18",
    language: "EN",
    text: "The fight starts now.",
    translation: "团战现在开始。"
  }
]);
assert.equal(groupedReadingParagraphs.length, 2);
assert.match(groupedReadingParagraphs[0].text, /^T1 controls/);
assert.match(groupedReadingParagraphs[0].text, /threaten the flank\.$/);
assert.equal(groupedReadingParagraphs[1].text, "The fight starts now.");

const translationPendingStaysSeparate = segmentCaptionLines([
  {
    id: "translated",
    speaker: 1,
    start: "02:00",
    end: "02:03",
    language: "EN",
    text: "The first sentence is ready.",
    translation: "第一句已经完成。"
  },
  {
    id: "pending",
    speaker: 1,
    start: "02:03.4",
    end: "02:06",
    language: "EN",
    text: "The next sentence is still translating.",
    translation: ""
  }
]);
assert.equal(translationPendingStaysSeparate.length, 2);

const unsplittableTranslation = segmentCaptionLines([
  {
    id: "single-translation",
    speaker: 1,
    start: "00:40",
    end: "00:46",
    language: "EN",
    text: "The drake is spawning. Both teams are moving.",
    translation: "双方正在围绕即将刷新的小龙进行布局"
  }
]);
assert.equal(unsplittableTranslation.length, 1);

console.log("caption-view tests passed");
